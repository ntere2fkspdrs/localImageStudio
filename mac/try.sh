#!/bin/bash
# Temporary: which way of opening an Electron app inside a sandbox works?
set -u
W="$RUNNER_TEMP/try"; mkdir -p "$W/out"; W="$(cd "$W" && pwd -P)"; cd "$W"
npm init -y >/dev/null; npm i electron@44.3.0 2>&1 | tail -1; node node_modules/electron/install.js
E="$W/node_modules/electron/dist/Electron.app"; ls "$E/Contents/Frameworks"
cat > main.cjs <<'J'
delete process.env.CFProcessPath;
const { app, BrowserWindow } = require("electron"); const fs=require("fs"), cp=require("child_process"); const out=fs.readFileSync(require("path").join(__dirname,"variant"),"utf8").trim();
const log=(m)=>fs.appendFileSync(out, m+"\n"); log("main name="+app.getName()+" exe="+process.execPath+" bundle="+app.getAppPath());
app.whenReady().then(async()=>{ const w=new BrowserWindow({show:true}); await w.loadURL("data:text/html,<title>hi</title><canvas>"); log("title="+await w.webContents.executeJavaScript("document.title"));
 const r=cp.spawnSync(process.execPath,["-e","console.log('child node '+process.version)"],{env:{...process.env,ELECTRON_RUN_AS_NODE:"1"},encoding:"utf8"}); log("child: "+r.stdout.trim()+" "+r.stderr.slice(0,300)+" "+(r.error||""));
 log("types="+app.getAppMetrics().map(m=>m.type).join(",")); let d="no"; try{fs.readdirSync(require("os").homedir());d="yes"}catch(e){d=e.code} log("can list home: "+d); setTimeout(()=>app.quit(),1500); }).catch(e=>{log("ERR "+e);app.quit()});
J
cat > box.sb <<'S'
(version 1)
(allow default)
(deny file-read* (subpath (param "HOME")))
(allow file-read* file-write* (subpath (param "W")))
(deny user-preference-read)
(allow user-preference-read (preference-domain "kCFPreferencesAnyApplication" "kcfpreferencesanyapplication" "local.try"))
S
d="$W"; while [ "$d" != / ]; do d="$(dirname "$d")"; echo "(allow file-read-metadata (literal \"$d\"))" >> box.sb; done; tail -7 box.sb
make() { # name -> app with its own copy of the program
  cp -R "$E" "$W/$1.app"; mkdir "$W/$1.app/Contents/Resources/app"; cp main.cjs "$W/$1.app/Contents/Resources/app/"; echo '{"name":"try","main":"main.cjs"}' > "$W/$1.app/Contents/Resources/app/package.json"; echo "$W/out/$1" > "$W/$1.app/Contents/Resources/app/variant"
  rm -f "$W/$1.app/Contents/Resources/default_app.asar"
}
finish() { codesign --force --deep --sign - "$W/$1.app" 2>&1 | tail -1; codesign --force --sign - "$W/$1.app/Contents/MacOS/"* 2>/dev/null; codesign --force --sign - "$W/$1.app" 2>/dev/null; open "$W/$1.app"; echo "=== $1 open: $?"; sleep 12; cat "$W/out/$1" 2>/dev/null || echo "nothing"; tail -5 "$W/out/$1.err" 2>/dev/null; lsappinfo list 2>/dev/null | grep -A3 -i "try\|electron" | head -8; pgrep -fl "$W/$1.app" | head -3; pkill -f "$W/$1.app"; }
stub() { printf '#!/bin/bash\ncd "%s"\n%s\nexec /usr/bin/sandbox-exec -f "%s/box.sb" -D HOME="$HOME" -D W="%s" "%s/%s.app/Contents/MacOS/Electron" --no-sandbox --use-mock-keychain 2> "%s/out/%s.err"\n' "$W" "$2" "$W" "$W" "$W" "$1" "$W" "$1" > "$W/$1.app/Contents/MacOS/stub"; chmod 755 "$W/$1.app/Contents/MacOS/stub"; plutil -replace CFBundleExecutable -string stub "$W/$1.app/Contents/Info.plist"; }

crash() { f="$(ls -t "$HOME"/Library/Logs/DiagnosticReports/*.ips 2>/dev/null | head -1)"; [ -n "$f" ] && python3 - "$f" <<'P'
import json,sys
t=open(sys.argv[1]).read().split("\n",1)[1]; d=json.loads(t); print("crash:",d.get("procName"),d.get("exception",{}).get("type"),d.get("termination",{}).get("indicator"),json.dumps(d.get("asi",{}))[:500])
im=d["usedImages"]
for fr in d["threads"][d["faultingThread"]]["frames"][:14]: print("   ",im[fr["imageIndex"]].get("name"),fr.get("symbol"))
P
rm -f "$HOME"/Library/Logs/DiagnosticReports/*.ips; }
sed 's/^(deny user-preference-read)//' box.sb > noprefs.sb
grep -v 'deny file-read' box.sb > files.sb
(cat box.sb; echo '(allow user-preference-read)'; echo '(allow file-read* (literal (string-append (param "HOME") "/.CFUserTextEncoding")) (subpath (string-append (param "HOME") "/Library/Keyboard Layouts")) (subpath (string-append (param "HOME") "/Library/Input Methods")) (subpath (string-append (param "HOME") "/Library/Fonts")))') > both.sb
for v in box noprefs files both; do
  rm -f "$HOME"/Library/Logs/DiagnosticReports/*.ips
  make "$v"; stub "$v" ""; sed -i '' "s#/box.sb#/$v.sb#" "$W/$v.app/Contents/MacOS/stub"; finish "$v"; crash
  log show --last 30s --style compact --predicate 'sender == "Sandbox"' | grep -E "Electron" | grep -oE "Sandbox: Electron.*" | sed -E 's/\([0-9]+\)//g' | sort | uniq -c | sort -rn | head -14
done
