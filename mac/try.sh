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
make B; stub B ""; finish B
make C; stub C "export CFProcessPath='$W/C.app/Contents/MacOS/stub'"; finish C
# D: our own small program, named like the original, that locks itself in and then starts Electron's library.
make D
cat > shim.c <<'C'
#include <dlfcn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <mach-o/dyld.h>
int sandbox_init_with_parameters(const char *profile, unsigned long long flags, const char *const parameters[], char **error);
int sandbox_check(int, const char *, int, ...);
int main(int argc, char **argv) {
  char path[4096], lib[4200]; unsigned n = sizeof path; _NSGetExecutablePath(path, &n);
  if (!sandbox_check(getpid(), NULL, 0)) {
    static char rules[65536]; FILE *f = fopen(RULES, "r"); rules[fread(rules, 1, sizeof rules - 1, f)] = 0; fclose(f);
    const char *params[] = {"HOME", getenv("HOME"), "W", WDIR, NULL}; char *error = NULL;
    if (sandbox_init_with_parameters(rules, 0, params, &error)) { fprintf(stderr, "no sandbox: %s\n", error ? error : "?"); return 1; }
    static char *args[] = {NULL, "--no-sandbox", "--use-mock-keychain", NULL}; args[0] = argv[0]; argv = args; argc = 3;
  }
  *strrchr(path, '/') = 0; snprintf(lib, sizeof lib, "%s/../Frameworks/Electron Framework.framework/Electron Framework", path);
  void *h = dlopen(lib, RTLD_NOW); if (!h) { fprintf(stderr, "%s\n", dlerror()); return 1; }
  int (*run)(int, char **) = dlsym(h, getenv("ELECTRON_RUN_AS_NODE") ? "ElectronInitializeICUandStartNode" : "ElectronMain");
  if (!run) { fprintf(stderr, "no entry\n"); return 1; }
  return run(argc, argv);
}
C
cc -O1 -Wl,-rpath,@executable_path/../Frameworks -DRULES="\"$W/box.sb\"" -DWDIR="\"$W\"" -o "$W/D.app/Contents/MacOS/Electron" shim.c && finish D
ls -t ~/Library/Logs/DiagnosticReports | head -3; echo "--- D by hand"; (perl -e 'alarm 10; exec @ARGV' "$W/D.app/Contents/MacOS/Electron" 2>&1 | tail -8); cat "$W/out/D" 2>/dev/null
nm -gU "$E/Contents/Frameworks/Electron Framework.framework/Electron Framework" | grep -i " _Electron" | head
