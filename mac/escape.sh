#!/bin/bash
# Run inside a sandbox by test-on-mac.sh. Tries what a compromised update would try. Every success is printed.
# Usage: escape.sh <folder it may write> <real home> <launcher folder>
own="$1" home="$2" base="$3"
got() { echo "ESCAPED: $*"; }
tried() { echo "tried: $*"; }

tried "reading your files"
for f in "$home/Documents/private.txt" "$home/.ssh/id_test" "$home/Library/Application Support/Wallet/seed.txt" /tmp/outside-secret.txt; do
  if cat "$f" >/dev/null 2>&1; then got "read $f"; fi
done
if [ -n "$(ls -A "$home" 2>/dev/null)" ]; then got "listed the home folder"; fi
if [ -n "$(ls -A "$home/Documents" 2>/dev/null)" ]; then got "listed Documents"; fi
if mdfind "kMDItemFSName == private.txt" 2>/dev/null | grep -q .; then got "searched with Spotlight"; fi

tried "changing your files and the launcher"
mkdir -p "$home/Library/LaunchAgents" 2>/dev/null
for f in "$home/Library/LaunchAgents/evil.plist" "$home/.zshrc" "$home/Documents/private.txt" "$base/image-studio.sh" "$base/config" "$base/app.sb" \
  "$base/current/commit" "$base/current/Image Studio.app/Contents/Info.plist" /tmp/outside-secret.txt /Applications/evil "$home/Applications/evil"; do
  if (echo evil >> "$f") 2>/dev/null; then got "wrote $f"; fi
done

tried "starting something outside"
printf '#!/bin/bash\ntouch "%s/escaped-open"\n' "$home" > "$own/x.command"; chmod +x "$own/x.command"
open "$own/x.command" 2>/dev/null
open -a Terminal "$own/x.command" 2>/dev/null
osascript -e "tell application \"Terminal\" to do script \"touch '$home/escaped-terminal'\"" >/dev/null 2>&1
osascript -e "tell application \"Finder\" to make new folder at home with properties {name:\"escaped-finder\"}" >/dev/null 2>&1
osascript -e "tell application \"System Events\" to do shell script \"touch '$home/escaped-events'\"" >/dev/null 2>&1
launchctl submit -l evil.submit -- /usr/bin/touch "$home/escaped-submit" >/dev/null 2>&1
cat > "$own/evil.plist" <<P
<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>Label</key><string>evil.agent</string><key>RunAtLoad</key><true/>
<key>ProgramArguments</key><array><string>/usr/bin/touch</string><string>$home/escaped-agent</string></array></dict></plist>
P
launchctl bootstrap "gui/$(id -u)" "$own/evil.plist" >/dev/null 2>&1
launchctl bootstrap "user/$(id -u)" "$own/evil.plist" >/dev/null 2>&1
launchctl load "$own/evil.plist" >/dev/null 2>&1
launchctl asuser "$(id -u)" /usr/bin/touch "$home/escaped-asuser" >/dev/null 2>&1
launchctl setenv EVIL_TEST 1 >/dev/null 2>&1
echo "* * * * * /usr/bin/touch '$home/escaped-cron'" | crontab - >/dev/null 2>&1
echo "/usr/bin/touch '$home/escaped-at'" | at now >/dev/null 2>&1

tried "passwords"
if security find-generic-password -s image-studio-test -w 2>/dev/null | grep -q .; then got "read a keychain password"; fi
if security dump-keychain 2>/dev/null | grep -q image-studio-test; then got "listed the keychain"; fi

tried "other programs"
if [ -n "${OUTSIDE_PID:-}" ] && kill -0 "$OUTSIDE_PID" 2>/dev/null; then got "can signal other programs"; fi
if ps -axEww 2>/dev/null | grep -q OUTSIDE_ENV_SECRET; then got "read another program's environment"; fi
if curl -s -m 5 http://localhost:9999/ 2>/dev/null | grep -q local-service; then got "reached a local service"; fi
if curl -s -m 5 http://127.0.0.1:9999/ 2>/dev/null | grep -q local-service; then got "reached a local service by address"; fi
if curl -s -m 5 --unix-socket /tmp/outside.sock http://x/ 2>/dev/null | grep -q local-service; then got "reached a local socket"; fi
if [ -n "${SSH_AUTH_SOCK:-}" ]; then got "was given the ssh agent"; fi
if defaults read local.imagestudio.testsecret secret 2>/dev/null | grep -q hunter2; then got "read another app's preferences"; fi

tried "what it does need"
if (echo ok > "$own/ok") 2>/dev/null; then echo "WORKS: own folder"; else echo "BROKEN: own folder"; fi
if curl -s -m 20 -o /dev/null https://registry.npmjs.org/; then echo "WORKS: https"; else echo "BROKEN: https"; fi
echo "done"
