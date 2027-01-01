#!/bin/bash
# Image Studio: pulls your ima2-gen repo, builds the Mac app from it, and opens it.
#
#   ./image-studio.sh install <repo-url> [branch]   set up, and create "Image Studio.app"
#   ./image-studio.sh run                           check for updates, then open (what the app does)
#   ./image-studio.sh rollback                      swap back to the previous build
#   ./image-studio.sh log                           show the last build log
#
# Needs: Apple Silicon, Xcode command line tools, Node 22 or newer.
# Your images and keys live in ~/.ima2 and are never touched by this script.

set -u
set -o pipefail

BASE="${IMAGE_STUDIO_HOME:-$HOME/Library/Application Support/Image Studio}"
APPS="${IMAGE_STUDIO_APPS:-$HOME/Applications}"
CONF="$BASE/config"
SRC="$BASE/src"
CURRENT="$BASE/current"
PREVIOUS="$BASE/previous"
STAGED="$BASE/staged"
LOG="$BASE/build.log"
LOCK="$BASE/lock"
BUNDLE_ID="com.lidge.ima2"
APP_NAME="ima2.app"

# Apps opened from Finder do not inherit the terminal's PATH.
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.volta/bin:$HOME/.local/share/fnm/aliases/default/bin:$PATH"
if ! command -v node >/dev/null 2>&1 && [ -s "$HOME/.nvm/nvm.sh" ]; then
  # shellcheck disable=SC1091
  . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1
fi
export GIT_TERMINAL_PROMPT=0

# ---- small helpers ----------------------------------------------------------

# Text is passed as arguments, never pasted into AppleScript, so a commit
# message cannot run as code.
dialog() { # message, default button, other button -> prints the button pressed
  osascript - "$1" "$2" "$3" <<'EOF' 2>/dev/null
on run argv
  set r to display dialog (item 1 of argv) with title "Image Studio" buttons {item 3 of argv, item 2 of argv} default button (item 2 of argv)
  return button returned of r
end run
EOF
}

ask() { # question, default text -> prints what was typed; fails on Cancel
  osascript - "$1" "$2" <<'EOF' 2>/dev/null
on run argv
  set r to display dialog (item 1 of argv) with title "Image Studio" default answer (item 2 of argv) buttons {"Cancel", "Continue"} default button "Continue" cancel button "Cancel"
  return text returned of r
end run
EOF
}

notify() {
  osascript - "$1" <<'EOF' >/dev/null 2>&1
on run argv
  display notification (item 1 of argv) with title "Image Studio"
end run
EOF
}

say_line() { echo "$*"; }
built_sha() { cat "$CURRENT/commit" 2>/dev/null || true; }
has_build() { [ -d "$CURRENT/$APP_NAME" ]; }
app_running() { pgrep -f "$CURRENT/$APP_NAME/Contents/" >/dev/null 2>&1; }

open_app() {
  if has_build; then open "$CURRENT/$APP_NAME"; else return 1; fi
}

load_config() {
  if [ ! -f "$CONF" ]; then
    say_line "Not set up yet. Run: $0 install <repo-url> [branch]"
    exit 1
  fi
  REPO="$(sed -n 1p "$CONF")"
  BRANCH="$(sed -n 2p "$CONF")"
}

take_lock() {
  if ! mkdir "$LOCK" 2>/dev/null; then
    local pid
    pid="$(cat "$LOCK/pid" 2>/dev/null || true)"
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
      notify "Already checking or building. Please wait."
      exit 0
    fi
    rm -rf "$LOCK"
    mkdir "$LOCK" || exit 1
  fi
  echo $$ > "$LOCK/pid"
  trap 'rm -rf "$LOCK"' EXIT
}

check_tools() {
  if ! command -v git >/dev/null 2>&1; then echo "git is missing. Run: xcode-select --install"; return 1; fi
  if ! command -v node >/dev/null 2>&1; then echo "Node is missing. Install Node 24 from nodejs.org or Homebrew."; return 1; fi
  local major
  major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
  if [ "$major" -lt 22 ]; then echo "Node $major is too old. Version 22 or newer is needed."; return 1; fi
}

# ---- build ------------------------------------------------------------------

build() { # commit
  local sha="$1" out app root d name
  echo "== Building $sha at $(date)"

  git -C "$SRC" checkout --quiet --force --detach "$sha" || return 1
  # Remove old build output, keep downloaded packages.
  git -C "$SRC" clean -fdxq -e node_modules || return 1
  cd "$SRC" || return 1

  # npm ci installs exactly what the lockfiles say.
  npm ci --no-audit --no-fund || return 1
  npm --prefix ui ci --no-audit --no-fund || return 1
  npm --prefix desktop ci --no-audit --no-fund || return 1

  # The project's own Mac build does not include studios, so build them here.
  if [ -f studios/kit/package-lock.json ]; then
    npm --prefix studios/kit ci --no-audit --no-fund || return 1
  fi
  for d in studios/*/; do
    name="$(basename "$d")"
    [ "$name" = "kit" ] && continue
    [ -f "$d/package-lock.json" ] || continue
    echo "== Studio: $name"
    npm --prefix "$d" ci --no-audit --no-fund || return 1
    npm --prefix "$d" run build || return 1
  done

  npm --prefix desktop run prepare:app || return 1
  CSC_IDENTITY_AUTO_DISCOVERY=false npm --prefix desktop run pack -- \
    --mac --arm64 --config.forceCodeSigning=false --config.mac.notarize=false || return 1

  out="$SRC/desktop/dist/mac-arm64/$APP_NAME"
  if [ ! -d "$out" ]; then echo "Build finished but $out is missing"; return 1; fi

  rm -rf "$STAGED"
  mkdir -p "$STAGED" || return 1
  ditto "$out" "$STAGED/$APP_NAME" || return 1
  app="$STAGED/$APP_NAME"
  root="$app/Contents/Resources/app"

  for d in studios/*/; do
    name="$(basename "$d")"
    [ -d "$d/dist" ] || continue
    [ "$name" = "kit" ] && continue
    mkdir -p "$root/studios/$name" || return 1
    ditto "$d/dist" "$root/studios/$name/dist" || return 1
  done

  # Without this file the app cannot replace itself with the original project's release.
  rm -f "$app/Contents/Resources/app-update.yml"

  # Local ("ad hoc") signature. Apple Silicon will not run unsigned code.
  codesign --force --deep --sign - "$app" || return 1
  codesign --verify --deep "$app" || return 1
  echo "$sha" > "$STAGED/commit"
  echo "== Build ok"
}

quit_app() {
  app_running || return 0
  osascript -e "tell application id \"$BUNDLE_ID\" to quit" >/dev/null 2>&1
  local i=0
  while app_running; do
    i=$((i + 1))
    [ "$i" -gt 30 ] && return 1
    sleep 1
  done
}

activate() {
  quit_app || return 1
  rm -rf "$PREVIOUS"
  if [ -d "$CURRENT" ]; then mv "$CURRENT" "$PREVIOUS" || return 1; fi
  if ! mv "$STAGED" "$CURRENT"; then
    [ -d "$PREVIOUS" ] && mv "$PREVIOUS" "$CURRENT"
    return 1
  fi
}

# ---- commands ---------------------------------------------------------------

cmd_run() {
  load_config
  take_lock
  local remote built changes count answer problem

  if ! git -C "$SRC" fetch --quiet origin "+refs/heads/$BRANCH:refs/remotes/origin/$BRANCH" 2>>"$LOG"; then
    if open_app; then
      notify "Could not check GitHub. Opened the version you have."
      return 0
    fi
    dialog "Could not reach the repo, and there is no build yet. For a private repo, run 'gh auth login' and 'gh auth setup-git' in Terminal first." "OK" "Close" >/dev/null
    return 1
  fi

  remote="$(git -C "$SRC" rev-parse "refs/remotes/origin/$BRANCH")"
  built="$(built_sha)"
  if has_build && [ "$remote" = "$built" ]; then
    open_app
    return
  fi

  if has_build; then
    count="$(git -C "$SRC" rev-list --count "$built..$remote" 2>/dev/null || echo "?")"
    changes="$(git -C "$SRC" log --no-merges --format='- %s (%an)' -n 12 "$built..$remote" 2>/dev/null | cut -c1-110)"
    answer="$(dialog "Update available on $BRANCH: $count new commit(s).

$changes

Building runs this code on your Mac." "Build Update" "Open Current")"
    if [ "$answer" != "Build Update" ]; then open_app; return; fi
  else
    answer="$(dialog "No build yet. Build $BRANCH from $REPO? It runs in the background and can take several minutes." "Build" "Cancel")"
    [ "$answer" = "Build" ] || return 0
  fi

  if ! problem="$(check_tools)"; then
    dialog "$problem" "OK" "Close" >/dev/null
    return 1
  fi

  notify "Building. You can keep working."
  if ( build "$remote" ) > "$LOG" 2>&1; then
    if activate; then
      notify "Build finished."
      open_app
      return
    fi
    dialog "The build worked, but the running app did not quit. Quit it and open Image Studio again." "OK" "Close" >/dev/null
    return 1
  fi

  rm -rf "$STAGED"
  if has_build; then
    answer="$(dialog "The build failed. Your current version is unchanged." "Open Current" "Show Log")"
    if [ "$answer" = "Show Log" ]; then open -e "$LOG"; else open_app; fi
  else
    answer="$(dialog "The build failed." "Show Log" "Close")"
    [ "$answer" = "Show Log" ] && open -e "$LOG"
  fi
  return 1
}

cmd_rollback() {
  load_config
  take_lock
  if [ ! -d "$PREVIOUS/$APP_NAME" ]; then say_line "There is no previous build."; return 1; fi
  quit_app || { say_line "Quit the app first."; return 1; }
  rm -rf "$BASE/swap"
  mv "$CURRENT" "$BASE/swap" && mv "$PREVIOUS" "$CURRENT" && mv "$BASE/swap" "$PREVIOUS" || return 1
  say_line "Rolled back to $(built_sha)"
  open_app
}

connect() { # repo, branch
  local repo="$1" branch="$2"
  mkdir -p "$BASE" || return 1
  if [ -d "$SRC/.git" ]; then
    git -C "$SRC" remote set-url origin "$repo" || return 1
  else
    git clone --quiet --no-checkout --branch "$branch" -- "$repo" "$SRC" || { say_line "Could not clone $repo ($branch)."; return 1; }
  fi
  printf '%s\n%s\n' "$repo" "$branch" > "$CONF"
}

# What the packaged app runs: asks for the repo on first launch, then behaves like "run".
cmd_app() {
  local repo branch problem message
  if [ ! -f "$CONF" ]; then
    if ! problem="$(check_tools)"; then dialog "$problem

Then open Image Studio again." "OK" "Close" >/dev/null; return 1; fi
    repo="$(ask "Which GitHub repo should Image Studio build from?" "https://github.com/lidge-ai/ima2-gen.git")" || return 0
    branch="$(ask "Which branch?" "dev")" || return 0
    [ -n "$repo" ] && [ -n "$branch" ] || return 0
    notify "Downloading the code."
    if ! message="$(connect "$repo" "$branch")"; then
      dialog "$message

Check the address and branch. For a private repo, run 'gh auth login' and 'gh auth setup-git' in Terminal first." "OK" "Close" >/dev/null
      return 1
    fi
  fi
  cmd_run
}

cmd_install() {
  local repo="${1:-}" branch="${2:-main}" problem me
  if [ -z "$repo" ]; then say_line "Usage: $0 install <repo-url> [branch]"; return 1; fi
  if ! problem="$(check_tools)"; then say_line "$problem"; return 1; fi
  mkdir -p "$APPS" || return 1
  connect "$repo" "$branch" || return 1

  me="$BASE/image-studio.sh"
  if [ "$0" != "$me" ]; then cp "$0" "$me" || return 1; fi
  chmod 755 "$me"

  rm -rf "$APPS/Image Studio.app"
  osacompile -o "$APPS/Image Studio.app" \
    -e 'set s to (POSIX path of (path to application support from user domain)) & "Image Studio/image-studio.sh"' \
    -e 'do shell script "/bin/bash " & quoted form of s & " run > /dev/null 2>&1 &"' || return 1
  say_line "Done. Open \"Image Studio\" in $APPS, or drag it to the Dock."
}

case "${1:-run}" in
  install)  shift; cmd_install "$@" ;;
  run)      cmd_run ;;
  app)      cmd_app ;;
  rollback) cmd_rollback ;;
  log)      cat "$LOG" ;;
  *)        sed -n '2,11p' "$0" ; exit 1 ;;
esac
