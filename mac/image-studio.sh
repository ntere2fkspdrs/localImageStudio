#!/bin/bash
# Image Studio: shows what changed in your repo, builds the Mac app in a sandbox, and runs it in a sandbox.
#
#   ./image-studio.sh install <repo-url> [branch]   set up, and create "Image Studio.app" (branch: main)
#   ./image-studio.sh run                           check for updates, then open (what the app does)
#   ./image-studio.sh changes                       print what an update would change
#   ./image-studio.sh rollback                      swap back to the previous build
#   ./image-studio.sh log                           show the last build log
#
# Needs: Apple Silicon, Xcode command line tools, Node 22 or newer.
#
# What is trusted: this file, and nothing that comes from the repo. It never updates itself. Code from the repo only
# runs inside one of the two sandboxes below, which cannot write here, so it cannot change this file, the record of
# what was built, or the rules.

set -u
set -o pipefail
umask 077

: "${HOME:?}"
BASE="${IMAGE_STUDIO_HOME:-$HOME/Library/Application Support/Image Studio Launcher}"
APPS="${IMAGE_STUDIO_APPS:-$HOME/Applications}"
CONF="$BASE/config"
REPO_DIR="$BASE/repo.git"  # only the launcher touches it: a planted git hook or setting would run outside the sandbox
BOX="$BASE/box"            # the one place a build may write
CURRENT="$BASE/current"
PREVIOUS="$BASE/previous"
STAGED="$BASE/staged"
LOG="$BASE/build.log"
LOCK="$BASE/lock"
ASKS="$BASE/asks"          # a pipe: what the boxed app may ask the launcher to do
INBOX="$BASE/inbox"        # pictures you picked, for the boxed app to read
SAVE="$HOME/Pictures/Image Studio"
BUNDLE_ID="local.imagestudio.app"
APP_NAME="Image Studio.app"
BOXED="sandbox-1"          # builds without this mark were made before the sandbox and are not opened

# Apps opened from Finder do not inherit the terminal's PATH.
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.volta/bin:$HOME/.local/share/fnm/aliases/default/bin:$PATH"
if ! command -v node >/dev/null 2>&1 && [ -s "$HOME/.nvm/nvm.sh" ]; then
  # shellcheck disable=SC1091
  . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1
fi
export GIT_TERMINAL_PROMPT=0

# ---- the sandboxes ----------------------------------------------------------

# A build needs npm, GitHub (for Electron) and its own folder. Everything not listed is refused.
build_rules() {
  cat <<'EOF'
(version 1)
(deny default)
(import "system.sb")
(allow process-fork)
(allow process-exec)
(allow process-info* (target same-sandbox))
(allow signal (target same-sandbox))
(allow sysctl-read)
(allow ipc-posix-shm* ipc-posix-sem*)
(allow pseudo-tty)
(allow file-ioctl)
(allow mach-lookup
  (global-name "com.apple.system.opendirectoryd.libinfo")
  (global-name "com.apple.system.opendirectoryd.membership")
  (global-name "com.apple.SystemConfiguration.configd")
  (global-name "com.apple.SystemConfiguration.DNSConfiguration")
  (global-name "com.apple.dnssd.service")
  (global-name "com.apple.trustd.agent")
  (global-name "com.apple.FSEvents"))
(allow file-read*)
(deny file-read* (subpath "/Users") (subpath "/Volumes") (subpath "/private/tmp") (subpath "/private/var/folders") (subpath "/private/var/root"))
(allow file-read-metadata (subpath "/Users"))
(allow file-read* (subpath (param "NODE_DIR")))
(allow file-read* file-write* (subpath (param "BOX")))
(allow file-write-data (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (literal "/dev/dtracehelper"))
(allow system-socket)
(allow network-outbound (remote tcp "*:443") (literal "/private/var/run/mDNSResponder"))
EOF
}

# The app needs a window, so it starts from "allowed" and loses what it has no use for: your files, other programs,
# starting anything outside the sandbox, the keychain, and the network apart from https, Eagle and its own server.
app_rules() {
  cat <<'EOF'
(version 1)
(allow default)

(deny file-write*)
(deny file-read* (subpath "/Users") (subpath "/Volumes") (subpath "/private/tmp") (subpath "/private/var/folders") (subpath "/private/var/root"))
; The folders above its own, by name only: without them it cannot find its own parts.
(allow file-read-metadata
  (literal "/Users") (literal (param "HOME")) (literal (param "LIBRARY")) (literal (param "APP_SUPPORT")) (literal (param "BASE"))
  (literal (string-append (param "BASE") "/current"))
  (literal (param "PICTURES")) (literal (param "LOGS_PARENT"))
  (regex #"^/private/var/folders(/[^/]+(/[^/]+(/[TC])?)?)?$"))
(allow file-read* file-write*
  (subpath (param "DATA")) (subpath (param "SUPPORT")) (subpath (param "LOGS")) (subpath (param "SAVE"))
  (subpath (param "TMP"))
  (regex #"^/private/var/folders/[^/]+/[^/]+/(T|C)/\.?(local\.imagestudio\.app|org\.chromium\.Chromium|com\.github\.Electron|scoped_dir)[^/]*(/|$)"))
(allow file-read* (subpath (param "APP")) (subpath (param "INBOX"))
  (literal (string-append (param "HOME") "/.CFUserTextEncoding")) (subpath (string-append (param "LIBRARY") "/Fonts"))
  (subpath (string-append (param "LIBRARY") "/Keyboard Layouts")) (subpath (string-append (param "LIBRARY") "/Input Methods")))
(allow file-read-metadata file-write-data (literal (param "ASKS")))
(allow file-write-data (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (literal "/dev/dtracehelper"))

; Ways to get something started outside the sandbox.
(deny lsopen)
(deny appleevent-send)
(deny job-creation)
(deny mach-priv-task-port)
(deny signal)
(allow signal (target same-sandbox))
(deny process-info*)
(allow process-info* (target same-sandbox))

; Other apps' settings. Its own and the system-wide ones, such as dark mode, stay readable.
(deny user-preference-read)
(allow user-preference-read (preference-domain "kCFPreferencesAnyApplication" "kcfpreferencesanyapplication" "com.apple.universalaccess" "com.apple.accessibility" "com.apple.coregraphics" "com.apple.hitoolbox" "local.imagestudio.app"))
(deny user-preference-write)
(allow user-preference-write (preference-domain "local.imagestudio.app"))

; Passwords and keys.
(deny mach-lookup
  (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd.xpc") (global-name "com.apple.securityd.general")
  (global-name "com.apple.security.agent") (global-name "com.apple.ctkd.token-client") (global-name "com.apple.accountsd.accountmanager"))

; Https anywhere, Eagle, its own server and its own sockets. No other programs on this Mac.
(deny network-outbound)
(allow network-outbound
  (remote tcp "*:443") (remote tcp "localhost:3333") (remote tcp "localhost:41595")
  (literal "/private/var/run/mDNSResponder") (subpath (param "TMP"))
  (regex #"^/private/var/folders/[^/]+/[^/]+/(T|C)/\.?(local\.imagestudio\.app|org\.chromium\.Chromium|com\.github\.Electron|scoped_dir)[^/]*(/|$)"))
(deny network-inbound)
(allow network-inbound (local tcp "localhost:3333") (subpath (param "TMP"))
  (regex #"^/private/var/folders/[^/]+/[^/]+/(T|C)/\.?(local\.imagestudio\.app|org\.chromium\.Chromium|com\.github\.Electron|scoped_dir)[^/]*(/|$)"))
(deny network-bind)
(allow network-bind (local tcp "localhost:3333") (subpath (param "TMP"))
  (regex #"^/private/var/folders/[^/]+/[^/]+/(T|C)/\.?(local\.imagestudio\.app|org\.chromium\.Chromium|com\.github\.Electron|scoped_dir)[^/]*(/|$)"))
EOF
}

real() { (cd "$1" 2>/dev/null && pwd -P); }

# ---- small helpers ----------------------------------------------------------

# Text is passed as arguments, never pasted into AppleScript, so a commit message cannot run as code.
dialog() { # message, default button, other button... -> prints the button pressed
  osascript - "$@" <<'EOF' 2>/dev/null
on run argv
  set theButtons to {}
  repeat with i from (count of argv) to 2 by -1
    set end of theButtons to item i of argv
  end repeat
  set r to display dialog (item 1 of argv) with title "Image Studio" buttons theButtons default button (item 2 of argv)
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
repo_git() { git -c core.hooksPath=/dev/null -c core.fsmonitor=false --git-dir="$REPO_DIR" "$@"; }
has_build() { [ -d "$CURRENT/$APP_NAME" ] && [ "$(cat "$CURRENT/boxed" 2>/dev/null)" = "$BOXED" ]; }
built_sha() { if has_build; then cat "$CURRENT/commit" 2>/dev/null || true; fi; }
app_pid() { pgrep -f "$CURRENT/$APP_NAME/Contents/MacOS/Image Studio --" | head -1; }

open_app() { if has_build; then open "$CURRENT/$APP_NAME"; else return 1; fi; }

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
    rm -rf "${LOCK:?}"
    mkdir "$LOCK" || exit 1
  fi
  echo $$ > "$LOCK/pid"
  trap 'rm -rf "${LOCK:?}"' EXIT
}

check_tools() {
  if ! command -v git >/dev/null 2>&1; then echo "git is missing. Run: xcode-select --install"; return 1; fi
  if ! command -v node >/dev/null 2>&1; then echo "Node is missing. Install Node 24 from nodejs.org or Homebrew."; return 1; fi
  if [ ! -x /usr/bin/sandbox-exec ]; then echo "This version of macOS has no sandbox-exec, so code from the repo cannot be run safely. Nothing was built."; return 1; fi
  local major
  major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
  if [ "$major" -lt 22 ]; then echo "Node $major is too old. Version 22 or newer is needed."; return 1; fi
}

fetch() { # prints the problem when it fails
  repo_git fetch --quiet --no-tags "$REPO" "+refs/heads/$BRANCH:refs/remotes/origin/$BRANCH" 2>&1
}

# ---- what an update changes -------------------------------------------------

# "https://github.com/me/app.git" -> "https://github.com/me/app", or nothing for another kind of address.
web_address() { printf '%s\n' "$REPO" | sed -nE 's#^https://github\.com/([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)$#https://github.com/\1#p' | sed 's/\.git$//'; }

# The page that shows it: the pull request named by the newest merge, and a plain comparison of the two commits.
# GitHub works the comparison out from the code, so unlike a description it cannot be made up.
changes_page() { # old, new
  local web pr
  web="$(web_address)"
  [ -n "$web" ] || return 1
  if [ -z "$1" ]; then echo "$web/tree/$2"; return; fi
  echo "$web/compare/$1...$2"
  pr="$(repo_git log --format=%s "$1..$2" 2>/dev/null | sed -nE 's/^Merge pull request #([0-9]+) .*/\1/p; s/.*\(#([0-9]+)\)$/\1/p' | head -1)"
  [ -z "$pr" ] || echo "$web/pull/$pr"
}

count_line() { # number, one, many
  if [ "$1" -eq 1 ]; then echo "1 $2"; else echo "$1 $3"; fi
}

# npm packages that are new or have a new version, read from the lock files.
new_packages() { # old, new
  local file
  for file in package-lock.json ui/package-lock.json desktop/package-lock.json studios/kit/package-lock.json studios/mini/package-lock.json; do
    repo_git show "$1:$file" > "$BASE/packages.old" 2>/dev/null || echo '{}' > "$BASE/packages.old"
    repo_git show "$2:$file" > "$BASE/packages.new" 2>/dev/null || echo '{}' > "$BASE/packages.new"
    node -e '
      const short = (key) => key.replace(/^.*node_modules\//, "");
      const read = (file) => new Map(Object.entries(JSON.parse(require("fs").readFileSync(file, "utf8")).packages ?? {}).filter(([key]) => key)
        .map(([key, p]) => [[short(key), p.version, p.integrity, p.resolved].join(" "), short(key) + " " + (p.version ?? "")]));
      const before = read(process.argv[1]);
      for (const [id, name] of read(process.argv[2])) if (!before.has(id)) console.log(name.replace(/[^\w@.\/ +-]/g, "?").slice(0, 60));
    ' "$BASE/packages.old" "$BASE/packages.new" || echo "a list that could not be read"
  done | sort -u
  rm -f "${BASE:?}/packages.old" "${BASE:?}/packages.new"
}

# Worked out here from the code itself. Only the last part comes from whoever wrote the update.
describe() { # old, new
  local old="$1" new="$2" file screens=0 server=0 mac=0 packages=0 other=0 added count
  echo "Version $(echo "$new" | cut -c1-7), branch $BRANCH, $(repo_git log -1 --format=%cd --date=format:'%d %b %Y %H:%M' "$new")"
  if [ "$BRANCH" != main ]; then echo "⚠ This is a test branch: nobody has merged it."; fi
  echo
  if [ -z "$old" ]; then echo "First build in the sandbox, so there is nothing to compare with."; return; fi
  echo "WHAT CHANGED (checked on this Mac)"
  repo_git merge-base --is-ancestor "$old" "$new" 2>/dev/null || echo "⚠ The history was rewritten: your version is not part of this one."
  while IFS= read -r -d '' file; do
    case "$file" in
      package.json|package-lock.json|*/package.json|*/package-lock.json|.npmrc|*/.npmrc) packages=$((packages + 1)) ;;
      tests/*|docs/*|devlog/*|structure/*|*/e2e/*|*.test.ts|*.md|.github/*) other=$((other + 1)) ;;
      desktop/*|mac/*|scripts/*|*/scripts/*|*.config.ts|*.config.mjs|*.config.js|*/tsconfig*.json|tsconfig*.json) mac=$((mac + 1)) ;;
      studios/mini/*|studios/kit/*) screens=$((screens + 1)) ;;
      *) server=$((server + 1)) ;;
    esac
  done < <(repo_git diff --name-only -z --no-renames "$old" "$new")
  [ "$screens" -eq 0 ] || echo "•  Screens: $(count_line "$screens" file files)"
  [ "$server" -eq 0 ] || echo "⚠ Image server, which holds your fal key: $(count_line "$server" file files)"
  [ "$mac" -eq 0 ] || echo "⚠ Mac app or build steps: $(count_line "$mac" file files)"
  [ "$packages" -eq 0 ] || echo "⚠ Package lists: $(count_line "$packages" file files)"
  added="$(new_packages "$old" "$new")"
  count="$(printf '%s' "$added" | grep -c . || true)"
  if [ "$count" -gt 0 ]; then
    echo "⚠ Code from other people, new or updated: $(printf '%s\n' "$added" | head -6 | paste -sd, - | sed 's/,/, /g')$([ "$count" -le 6 ] || echo " and $((count - 6)) more")"
  else
    echo "✓ No new code from other people"
  fi
  [ "$other" -eq 0 ] || echo "•  Tests and documents: $(count_line "$other" file files)"
  echo
  echo "WHAT THE AUTHOR SAYS (not checked)"
  repo_git log --no-merges --format=%s -n 6 "$old..$new" | LC_ALL=C tr -d '\000-\010\013-\037\177' | cut -c1-90 | sed 's/^/–  /'
}

# ---- build ------------------------------------------------------------------

boxed_build() { # shell commands, run inside the build sandbox
  local node_dir
  node_dir="$(node -p 'require("path").resolve(require("fs").realpathSync(process.execPath), "../..")')" || return 1
  build_rules > "$BASE/build.sb" || return 1
  # A fresh environment: nothing from your shell, such as tokens, goes in.
  (cd "$BOX/work/src" && env -i PATH="$node_dir/bin:/usr/bin:/bin:/usr/sbin:/sbin" HOME="$BOX/work/me" TMPDIR="$BOX/work/temp/" LANG=en_US.UTF-8 CI=1 \
    npm_config_cache="$BOX/npm-cache" npm_config_audit=false npm_config_fund=false npm_config_update_notifier=false \
    electron_config_cache="$BOX/work/electron" ELECTRON_BUILDER_CACHE="$BOX/work/electron-builder" CSC_IDENTITY_AUTO_DISCOVERY=false \
    /usr/bin/sandbox-exec -f "$BASE/build.sb" -D BOX="$(real "$BOX")" -D NODE_DIR="$node_dir" /bin/bash -c "$1" < /dev/null)
}

build() { # commit
  local sha="$1" out
  echo "== Building $sha at $(date)"
  # Only downloaded npm packages are kept between builds, and npm checks those against the lock file every time.
  rm -rf "${BOX:?}/work" "${STAGED:?}" || return 1
  mkdir -p "$BOX/npm-cache" "$BOX/work/src" "$BOX/work/me" "$BOX/work/temp" "$STAGED" || return 1
  repo_git archive --format=tar "$sha" | tar -x -C "$BOX/work/src" || return 1

  # npm ci installs exactly what the lock files say.
  boxed_build 'set -e
    npm ci
    for d in ui desktop studios/kit studios/mini; do npm --prefix "$d" ci; done
    npm --prefix desktop run prepare:app
    npm --prefix desktop run pack -- --mac --arm64 --config.forceCodeSigning=false --config.mac.notarize=false' || return 1

  out="$BOX/work/src/desktop/dist/mac-arm64/$APP_NAME"
  if [ ! -d "$out" ]; then echo "Build finished but $out is missing"; return 1; fi
  if [ ! -f "$out/Contents/Resources/app/studios/mini/dist/index.html" ]; then echo "The studio is missing from the app"; return 1; fi
  ditto "$out" "$STAGED/$APP_NAME" || return 1
  seal "$STAGED/$APP_NAME" "$sha" || return 1
  echo "$sha" > "$STAGED/commit"
  echo "$BOXED" > "$STAGED/boxed"
  rm -rf "${BOX:?}/work"
  echo "== Build ok"
}

# Makes the built app open through this script, whichever way it is opened: Finder, Dock or Spotlight. The parts of an
# app that macOS may start by itself are written here or removed, not taken from the build.
seal() { # app, commit
  local contents="${1:?}/Contents" name
  for name in "$1" "$contents" "$contents/MacOS" "$contents/Frameworks" "$contents/Resources"; do
    if [ -L "$name" ] || [ ! -d "$name" ]; then echo "Unexpected app layout: $name"; return 1; fi
  done
  find "$contents" -mindepth 1 -maxdepth 1 ! -name MacOS ! -name Frameworks ! -name Resources -exec rm -rf {} + || return 1
  find "$contents/MacOS" -mindepth 1 -maxdepth 1 ! -name "Image Studio" -exec rm -rf {} + || return 1
  if [ -L "$contents/MacOS/Image Studio" ] || [ ! -f "$contents/MacOS/Image Studio" ]; then echo "The app's program is missing"; return 1; fi
  {
    echo '#!/bin/bash'
    printf 'exec /bin/bash %q boxed\n' "$BASE/image-studio.sh"
  } > "$contents/MacOS/open-in-sandbox"
  chmod 755 "$contents/MacOS/open-in-sandbox"
  cat > "$contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleDisplayName</key><string>Image Studio</string>
	<key>CFBundleExecutable</key><string>open-in-sandbox</string>
	<key>CFBundleIconFile</key><string>icon.icns</string>
	<key>CFBundleIdentifier</key><string>$BUNDLE_ID</string>
	<key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
	<key>CFBundleName</key><string>Image Studio</string>
	<key>CFBundlePackageType</key><string>APPL</string>
	<key>CFBundleShortVersionString</key><string>1.0</string>
	<key>CFBundleVersion</key><string>$(echo "$2" | cut -c1-7)</string>
	<key>LSMinimumSystemVersion</key><string>12.0</string>
	<key>NSHighResolutionCapable</key><true/>
	<key>NSPrincipalClass</key><string>AtomApplication</string>
	<key>NSRequiresAquaSystemAppearance</key><false/>
	<key>NSSupportsAutomaticGraphicsSwitching</key><true/>
</dict>
</plist>
EOF
  # Local ("ad hoc") signatures. Apple Silicon will not run unsigned code.
  codesign --force --deep --sign - "$1" || return 1
  codesign --force --sign - "$contents/MacOS/Image Studio" || return 1
  codesign --force --sign - "$1" || return 1
  codesign --verify "$1"
}

quit_app() {
  local pid i=0
  pid="$(app_pid)"
  [ -n "$pid" ] || return 0
  kill -TERM "$pid" 2>/dev/null
  while kill -0 "$pid" 2>/dev/null; do
    i=$((i + 1))
    [ "$i" -gt 30 ] && return 1
    sleep 1
  done
}

activate() {
  quit_app || return 1
  rm -rf "${PREVIOUS:?}"
  if has_build; then mv "$CURRENT" "$PREVIOUS" || return 1; else rm -rf "${CURRENT:?}"; fi
  if ! mv "$STAGED" "$CURRENT"; then
    [ -d "$PREVIOUS" ] && mv "$PREVIOUS" "$CURRENT"
    return 1
  fi
}

# ---- running the app in its sandbox -----------------------------------------

# The boxed app cannot open other programs. It can ask for these three things, and for nothing else.
answer_asks() { # process id of the app
  local line id file n
  exec 3<>"$ASKS"
  while kill -0 "$1" 2>/dev/null; do
    line=""
    IFS= read -r -t 5 -u 3 line || continue
    case "$line" in
      "link https://fal.ai/"*) if [[ "${line#link }" =~ ^https://fal\.ai/[A-Za-z0-9/_-]*$ ]]; then open "${line#link }"; fi ;;
      "show images") if [ -d "$DATA/generated" ] && [ ! -L "$DATA/generated" ]; then open -R "$DATA/generated"; fi ;;
      "pick "*)
        id="${line#pick }"
        [[ "$id" =~ ^[a-f0-9]{16}$ ]] || continue
        empty_inbox
        mkdir -p "$INBOX/$id.part"
        n=0
        while IFS= read -r file; do
          [ -f "$file" ] || continue
          n=$((n + 1))
          cp "$file" "$INBOX/$id.part/$(printf '%02d' "$n") $(basename "$file")"
        done < <(pick_images)
        mv "$INBOX/$id.part" "$INBOX/$id"
        ;;
    esac
  done
}

empty_inbox() { rm -rf "${INBOX:?}"; mkdir -p "$INBOX"; }

pick_images() {
  osascript <<'EOF' 2>/dev/null
activate
set picked to choose file with prompt "Choose reference images" of type {"public.png", "public.jpeg", "org.webmproject.webp"} with multiple selections allowed
set out to ""
repeat with f in picked
  set out to out & POSIX path of f & linefeed
end repeat
return out
EOF
}

# With arguments it runs those in the app's sandbox instead, which is how mac/test-on-mac.sh tries to get out of it.
cmd_boxed() {
  local app="$CURRENT/$APP_NAME" temp
  has_build || exit 1
  DATA="$HOME/.ima2"
  temp="$(getconf DARWIN_USER_TEMP_DIR)image-studio"
  mkdir -p "$DATA" "$SAVE" "$temp" "$HOME/Library/Application Support/Image Studio" "$HOME/Library/Logs/Image Studio" || exit 1
  app_rules > "$BASE/app.sb" || exit 1
  if [ $# -eq 0 ]; then
    set -- "$app/Contents/MacOS/Image Studio" --no-sandbox --use-mock-keychain
    empty_inbox
    rm -f "${ASKS:?}"
    mkfifo "$ASKS" || exit 1
    answer_asks $$ </dev/null >/dev/null 2>&1 &
  fi
  cd "$temp" || exit 1
  # exec keeps the process macOS started, so the Dock shows one app. Chromium's own sandbox cannot start inside another
  # one, so --no-sandbox leaves the job to this one. The keychain is out of reach, hence the stand-in for it.
  exec env -i HOME="$HOME" USER="${USER:-}" LOGNAME="${LOGNAME:-}" PATH=/usr/bin:/bin:/usr/sbin:/sbin TMPDIR="$(real "$temp")/" LANG="${LANG:-en_US.UTF-8}" \
    IMAGE_STUDIO_ASKS="$ASKS" IMAGE_STUDIO_INBOX="$INBOX" IMAGE_STUDIO_SAVE="$SAVE" \
    /usr/bin/sandbox-exec -f "$BASE/app.sb" \
    -D HOME="$(real "$HOME")" -D LIBRARY="$(real "$HOME/Library")" -D APP_SUPPORT="$(real "$HOME/Library/Application Support")" -D BASE="$(real "$BASE")" \
    -D PICTURES="$(real "$HOME/Pictures")" -D LOGS_PARENT="$(real "$HOME/Library/Logs")" -D DATA="$(real "$DATA")" \
    -D SUPPORT="$(real "$HOME/Library/Application Support/Image Studio")" -D LOGS="$(real "$HOME/Library/Logs/Image Studio")" -D SAVE="$(real "$SAVE")" \
    -D TMP="$(real "$temp")" -D APP="$(real "$app")" -D INBOX="$(real "$BASE")/inbox" -D ASKS="$(real "$BASE")/asks" \
    "$@"
}

# ---- commands ---------------------------------------------------------------

cmd_run() {
  load_config
  take_lock
  local remote built answer problem page text

  if ! problem="$(fetch)"; then
    echo "$problem" >> "$LOG"
    if open_app; then
      notify "Could not check GitHub. Opened the version you have."
      return 0
    fi
    dialog "Could not get branch $BRANCH from $REPO, and there is no build yet.

$problem" "OK" >/dev/null
    return 1
  fi

  remote="$(repo_git rev-parse "refs/remotes/origin/$BRANCH")"
  built="$(built_sha)"
  if [ -n "$built" ] && [ "$remote" = "$built" ]; then
    open_app
    return
  fi
  if ! problem="$(check_tools)"; then
    if open_app; then notify "$problem"; else dialog "$problem" "OK" >/dev/null; fi
    return 1
  fi

  text="$(describe "$built" "$remote")"
  while :; do
    if [ -n "$built" ]; then answer="$(dialog "$text" "Open Current" "See Changes" "Build Update")"; else answer="$(dialog "$text" "Cancel" "See Changes" "Build")"; fi
    case "$answer" in
      "See Changes") changes_page "$built" "$remote" | while IFS= read -r page; do open "$page"; done ;;
      "Build Update"|"Build") break ;;
      *) [ -z "$built" ] || open_app; return ;;
    esac
  done

  notify "Building. You can keep working."
  # Exactly the version described above, even if something newer has arrived since.
  if ( build "$remote" ) > "$LOG" 2>&1; then
    if activate; then
      repo_git update-ref refs/built "$remote"
      notify "Build finished."
      open_app
      return
    fi
    dialog "The build worked, but the running app did not quit. Quit it and open Image Studio again." "OK" >/dev/null
    return 1
  fi

  rm -rf "${STAGED:?}"
  if has_build; then
    answer="$(dialog "The build failed. Your current version is unchanged." "Open Current" "Show Log")"
    if [ "$answer" = "Show Log" ]; then open -e "$LOG"; else open_app; fi
  else
    answer="$(dialog "The build failed." "Show Log" "Close")"
    [ "$answer" = "Show Log" ] && open -e "$LOG"
  fi
  return 1
}

cmd_changes() {
  load_config
  local problem remote
  if ! problem="$(fetch)"; then say_line "$problem"; return 1; fi
  remote="$(repo_git rev-parse "refs/remotes/origin/$BRANCH")"
  if [ "$remote" = "$(built_sha)" ]; then say_line "You have the newest version."; return; fi
  describe "$(built_sha)" "$remote"
  echo
  changes_page "$(built_sha)" "$remote"
}

cmd_rollback() {
  load_config
  take_lock
  if [ "$(cat "$PREVIOUS/boxed" 2>/dev/null)" != "$BOXED" ]; then say_line "There is no previous build."; return 1; fi
  quit_app || { say_line "Quit the app first."; return 1; }
  rm -rf "${BASE:?}/swap"
  mv "$CURRENT" "$BASE/swap" && mv "$PREVIOUS" "$CURRENT" && mv "$BASE/swap" "$PREVIOUS" || return 1
  say_line "Rolled back to $(built_sha)"
  open_app
}

connect() { # repo, branch
  local repo="$1" branch="$2" found
  # Ask before saving anything: a mistyped branch would otherwise look like a network problem later.
  found="$(git ls-remote --heads -- "$repo" "refs/heads/$branch" 2>&1)" || { say_line "Could not reach $repo: $found"; return 1; }
  if [ -z "$found" ]; then say_line "There is no branch called \"$branch\" in $repo."; return 1; fi
  mkdir -p "$BASE" || return 1
  [ -d "$REPO_DIR" ] || git init --quiet --bare "$REPO_DIR" || return 1
  rm -rf "${BASE:?}/src" # the download made by launchers from before the sandbox
  printf '%s\n%s\n' "$repo" "$branch" > "$CONF"
}

# What the packaged app runs: asks for the repo on first launch, then behaves like "run".
cmd_app() {
  local repo branch problem message
  if [ ! -f "$CONF" ]; then
    if ! problem="$(check_tools)"; then dialog "$problem

Then open Image Studio again." "OK" >/dev/null; return 1; fi
    repo="$(ask "Which GitHub repo should Image Studio build from?" "https://github.com/ntere2fkspdrs/localImageStudio.git")" || return 0
    branch="$(ask "Which branch?" "main")" || return 0
    [ -n "$repo" ] && [ -n "$branch" ] || return 0
    if ! message="$(connect "$repo" "$branch")"; then
      dialog "$message" "OK" >/dev/null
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

  rm -rf "${APPS:?}/Image Studio.app"
  osacompile -o "$APPS/Image Studio.app" \
    -e 'set s to (POSIX path of (path to application support from user domain)) & "Image Studio Launcher/image-studio.sh"' \
    -e 'do shell script "/bin/bash " & quoted form of s & " run > /dev/null 2>&1 &"' || return 1
  say_line "Done. Open \"Image Studio\" in $APPS, or drag it to the Dock."
}

case "${1:-run}" in
  install)  shift; cmd_install "$@" ;;
  run)      cmd_run ;;
  app)      cmd_app ;;
  boxed)    shift; cmd_boxed "$@" ;;
  changes)  cmd_changes ;;
  rollback) cmd_rollback ;;
  log)      cat "$LOG" ;;
  *)        sed -n '2,13p' "$0" ; exit 1 ;;
esac
