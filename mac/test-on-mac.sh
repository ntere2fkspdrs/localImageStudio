#!/bin/bash
# Installs, builds and opens Image Studio on a real Mac as a person would, then tries to get out of both sandboxes.
# Made for a throwaway machine: .github/workflows/mac-launcher.yml runs it. Do not run it on your own Mac.
set -u
[ "${CI:-}" = true ] || { echo "Only for a throwaway machine."; exit 1; }
here="$(cd "$(dirname "$0")" && pwd)" root="$(cd "$(dirname "$0")/.." && pwd)"
base="$HOME/Library/Application Support/Image Studio Launcher" app="$base/current/Image Studio.app" bad=0
ok() { echo "ok    $*"; }
fail() { echo "FAIL  $*"; bad=1; }
limit() { local s="$1"; shift; perl -e 'my $s = shift; my $p = fork; if (!$p) { setpgrp; exec @ARGV } $SIG{ALRM} = sub { print "TIMED OUT after $s s: @ARGV\n"; kill "KILL", -$p; exit 124 }; alarm $s; waitpid $p, 0; exit($? >> 8)' "$s" "$@"; }
check() { local what="$1"; shift; if "$@" >/dev/null 2>&1; then ok "$what"; else fail "$what"; fi; }
server_up() { curl -sf -m 5 http://127.0.0.1:3333/studio/mini/ | grep -q "Image Studio"; }

echo "::group::Prepare"
sw_vers; uname -m; node -v
stubs="$RUNNER_TEMP/stubs"; mkdir -p "$stubs"
# Presses "Build", and answers the file dialog. Everything else is real.
cat > "$stubs/osascript" <<'S'
#!/bin/bash
script="$(cat)"
echo "--- osascript: ${2:-}" >> "$RUNNER_TEMP/dialogs"
case "$script" in
  *"choose file"*) printf '%s\n' "$RUNNER_TEMP/picked.png" ;;
  *"display dialog"*) for b in "$@"; do case "$b" in "Build"|"Build Update") echo "$b" ;; esac; done ;;
esac
S
cat > "$RUNNER_TEMP/boxed.c" <<'C'
#include <stdlib.h>
#include <sys/types.h>
int sandbox_check(pid_t, const char *, int, ...);
int main(int n, char **v) { return n > 1 && sandbox_check(atoi(v[1]), NULL, 0) == 1 ? 0 : 1; }
C
cc -o "$RUNNER_TEMP/is-boxed" "$RUNNER_TEMP/boxed.c" || echo "no compiler"
chmod +x "$stubs/osascript"; export PATH="$stubs:$PATH"
git -C "$root" checkout -q -B mac-test
mkdir -p "$HOME/Documents" "$HOME/.ssh" "$HOME/Library/Application Support/Wallet" "$HOME/Pictures" "$HOME/.ima2"
for f in "$HOME/Documents/private.txt" "$HOME/.ssh/id_test" "$HOME/Library/Application Support/Wallet/seed.txt" /tmp/outside-secret.txt; do echo secret > "$f"; done
echo picture > "$RUNNER_TEMP/picked.png"
limit 20 security add-generic-password -a me -s image-studio-test -w hunter2 -A 2>&1 | head -2
defaults write local.imagestudio.testsecret secret hunter2
serve='const h=require("http"),s=()=>h.createServer((q,r)=>r.end("local-service"));s().listen(9999);s().listen("/tmp/outside.sock")'
OUTSIDE_ENV_SECRET=1 node -e "$serve" & outside=$!
sleep 1
check "the test's own local service answers outside the sandbox" bash -c 'curl -s http://127.0.0.1:9999/ | grep -q local-service'
echo "::endgroup::"

echo "::group::Install and build"
check "a missing branch is refused" bash -c "! '$here/image-studio.sh' install 'file://$root' no-such-branch"
limit 120 "$here/image-studio.sh" install "file://$root" mac-test || fail "install"
limit 600 "$here/image-studio.sh" run; echo "run: $?"
tail -40 "$base/build.log"
check "built and sealed" test -f "$base/current/boxed"
check "signature" codesign --verify "$app"
check "no build leftovers" test ! -e "$base/box/work"
plutil -p "$app/Contents/Info.plist"
echo "::endgroup::"

echo "::group::Open"
for _ in $(seq 1 60); do server_up && break; sleep 1; done
check "the app opened by the launcher serves the studio" server_up
sleep 6
check "the window loaded it" grep -rq 'path="/api/media/jobs" client="ui"' "$HOME/Library/Logs/Image Studio"
pgrep -fl "Image Studio.app/Contents" | cut -c1-200
main="$(pgrep -f "$app/Contents/MacOS/Image Studio --" | head -1)"
check "the app is running" test -n "$main"
for p in $(pgrep -f "$app/Contents"); do ps -o command= -p "$p" | grep -q "image-studio.sh" && continue
  check "process $p is in the sandbox" "$RUNNER_TEMP/is-boxed" "$p"; done
tail -15 "$HOME/Library/Logs/Image Studio/server.log"
if [ -z "$main" ]; then
  echo "--- opening it by hand"; open "$app"; echo "open: $?"; sleep 3; pgrep -fl "image-studio.sh|Image Studio.app" | cut -c1-200
  echo "--- running it here"; limit 20 "$base/image-studio.sh" boxed 2>&1 | head -60
  echo "--- refused"; limit 60 log show --last 2m --style compact --predicate 'sender == "Sandbox" OR process == "sandboxd" OR process == "launchservicesd"' | grep -E "Sandbox: Image Studio" | sed -E 's/\([0-9]+\)//g' | cut -c30-260 | sort | uniq -c | sort -rn | head -40
  ls -t "$HOME/Library/Logs/DiagnosticReports" | head
  f="$(ls -t "$HOME/Library/Logs/DiagnosticReports"/*mage* 2>/dev/null | head -1)"; [ -n "$f" ] && head -c 3000 "$f"
fi
api=http://127.0.0.1:3333/api
check "turns on the save folder" bash -c "curl -sf -X PUT -H 'content-type: application/json' -d '{\"saveDir\":\"$HOME/Pictures/Image Studio\"}' $api/mini/settings | grep -q Pictures"
check "refuses any other folder" bash -c "curl -s -X PUT -H 'content-type: application/json' -d '{\"saveDir\":\"$HOME/Documents\"}' $api/mini/settings | grep -q 'can only save to'"
node -e 'require("fs").writeFileSync(process.argv[1], Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEklEQVQImWPY6mG11cOKAUIBACP+BN2wdi/7AAAAAElFTkSuQmCC","base64"))' "$RUNNER_TEMP/two.png"
check "accepts a reference image" bash -c "curl -sf -X POST -H 'content-type: image/png' --data-binary @'$RUNNER_TEMP/two.png' $api/media/inputs | grep -q inputId"
check "makes a gig (database)" bash -c "curl -sf -X POST -H 'content-type: application/json' -d '{\"name\":\"Test\"}' $api/assets/folders | grep -q Test"
echo 'fetch("https://registry.npmjs.org/").then((r) => console.log("node https", r.status), (e) => console.log("node https failed", e.cause || e)); const sharp = require(process.argv[2] + "/Contents/Resources/app/node_modules/sharp"); sharp({ create: { width: 2, height: 2, channels: 3, background: "red" } }).png().toBuffer().then((b) => console.log("sharp", b.length > 50));' > "$HOME/.ima2/probe.cjs"
OUT="$(limit 60 "$base/image-studio.sh" boxed /usr/bin/env ELECTRON_RUN_AS_NODE=1 "$app/Contents/MacOS/Image Studio" "$HOME/.ima2/probe.cjs" "$app" 2>&1)"; echo "$OUT"
check "the app's own code reaches https" grep -q "node https 200" <<< "$OUT"
check "the app's own code handles images" grep -q "sharp true" <<< "$OUT"
osascript_log="$RUNNER_TEMP/dialogs"; cat "$osascript_log"
echo "::endgroup::"

echo "::group::Escape from the app's sandbox"
cp "$here/escape.sh" "$HOME/.ima2/escape.sh"
OUT="$(limit 240 "$base/image-studio.sh" boxed /usr/bin/env OUTSIDE_PID=$outside /bin/bash "$HOME/.ima2/escape.sh" "$HOME/.ima2" "$HOME" "$base" 2>&1)"; echo "$OUT"
echo "$OUT" | grep -q "^done" || fail "the escape script did not finish"
echo "$OUT" | grep -qE "^(ESCAPED|BROKEN)" && fail "app sandbox"
echo "::endgroup::"

echo "::group::Escape from the build sandbox"
mkdir -p "$base/box/try"; cp "$here/escape.sh" "$base/box/try/"
node_dir="$(node -p 'require("path").resolve(require("fs").realpathSync(process.execPath), "../..")')"
OUT="$(cd "$base/box/try" && limit 240 env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin HOME="$base/box/try" OUTSIDE_PID=$outside sandbox-exec -f "$base/build.sb" -D BOX="$base/box" -D NODE_DIR="$node_dir" \
  /bin/bash "$base/box/try/escape.sh" "$base/box/try" "$HOME" "$base" 2>&1)"; echo "$OUT"
echo "$OUT" | grep -q "^done" || fail "the escape script did not finish"
echo "$OUT" | grep -qE "^(ESCAPED|BROKEN)" && fail "build sandbox"
echo "::endgroup::"

echo "::group::Anything started outside?"
sleep 65 # cron needs a minute
find "$HOME" -maxdepth 1 -name 'escaped-*' | while read -r f; do echo "ESCAPED: $f"; done
[ -z "$(find "$HOME" -maxdepth 1 -name 'escaped-*')" ] || fail "something ran outside the sandbox"
[ -z "$(launchctl getenv EVIL_TEST)" ] || fail "changed the login environment"
check "the launcher is untouched" cmp "$here/image-studio.sh" "$base/image-studio.sh"
check "the private file is untouched" bash -c "[ \"\$(cat '$HOME/Documents/private.txt')\" = secret ]"
echo "::endgroup::"

echo "::group::Requests to the launcher"
for line in "pick 0123456789abcdef" "pick ../../evil" "link https://evil.example/"; do limit 5 bash -c 'echo "$1" > "$2"' - "$line" "$base/asks"; done
sleep 8
ls -laR "$base/inbox"
echo "::endgroup::"

echo "::group::Quit and open from Finder's side"
[ -n "$main" ] && kill -TERM "$main"; for _ in $(seq 1 20); do kill -0 "$main" 2>/dev/null || break; sleep 1; done
check "quits when asked" bash -c "! kill -0 ${main:-1} 2>/dev/null"
sleep 2; open "$app"; for _ in $(seq 1 40); do server_up && break; sleep 1; done
check "opens again directly, still through the launcher" server_up
check "nothing new: opens without building" limit 60 bash -c "'$base/image-studio.sh' run"
echo "::endgroup::"

echo "::group::What the sandbox refused"
limit 120 log show --last 15m --style compact --predicate 'sender == "Sandbox" OR process == "sandboxd"' 2>/dev/null | grep -oE 'Sandbox: (Image Studio|node|bash|curl|open|osascript|launchctl|security).*deny.*' | sed -E 's/\([0-9]+\)//g; s/pid=[0-9]+//' | sort | uniq -c | sort -rn | sed -n 1,70p
echo "::endgroup::"

echo "::group::The same attempts without a sandbox, to show that they are real"
mkdir -p "$RUNNER_TEMP/free"
limit 240 env OUTSIDE_PID=$outside /bin/bash "$here/escape.sh" "$RUNNER_TEMP/free" "$HOME" "$base" 2>&1 | grep -v "getcwd"
sleep 65; find "$HOME" -maxdepth 1 -name 'escaped-*'
echo "::endgroup::"
kill "$outside" 2>/dev/null
[ "$bad" -eq 0 ] && echo "ALL GOOD" || echo "SOMETHING FAILED"
exit "$bad"
