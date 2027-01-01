// The sandboxed Mac app's only way out: fixed requests to the launcher (desktop/lib/box.mjs, mac/image-studio.sh).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isFalLink, pickImages, readBox, routeThroughBox } from "../desktop/lib/box.mjs";

describe("sandboxed Mac app", () => {
  it("does nothing outside the sandbox", async () => {
    assert.equal(readBox({}), null);
    assert.equal(await pickImages(null), null);
    const shell = { openExternal: "untouched" };
    routeThroughBox(null, { shell } as never);
    assert.equal(shell.openExternal, "untouched");
  });

  it("asks the launcher for fal pages only, and shows every other link", async (t) => {
    if (process.platform === "win32") return t.skip("no named pipes");
    const dir = mkdtempSync(join(tmpdir(), "box-"));
    t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
    const asks = join(dir, "asks"), shown: string[] = [], copied: string[] = [];
    writeFileSync(asks, "");
    const shell = {} as { openExternal: (url: string) => Promise<unknown>; openPath: (path: string) => Promise<unknown> };
    routeThroughBox({ asks, inbox: dir }, { shell, clipboard: { writeText: (x: string) => copied.push(x) }, dialog: { showMessageBox: async (o: { message: string }) => { shown.push(o.message); } }, generatedDir: () => "/g" } as never);
    await shell.openExternal("https://fal.ai/dashboard/billing");
    assert.equal(readFileSync(asks, "utf8"), "link https://fal.ai/dashboard/billing\n");
    await shell.openExternal("https://example.com/");
    assert.deepEqual([copied, shown], [["https://example.com/"], ["Link copied"]]);
    for (const bad of ["https://fal.ai.evil.com/", "https://fal.ai/a\nshow images", "https://fal.ai/?q=secret", "file:///etc/passwd"]) assert.equal(isFalLink(bad), false, bad);
  });

  it("returns the picked images, and nothing that is not one", async (t) => {
    if (process.platform === "win32") return t.skip("no named pipes");
    const dir = mkdtempSync(join(tmpdir(), "box-"));
    t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
    const asks = join(dir, "asks");
    writeFileSync(asks, "");
    const images = await pickImages({ asks, inbox: dir }, { sleep: async () => {
      const id = readFileSync(asks, "utf8").trim().split(" ")[1]!;
      mkdirSync(join(dir, id));
      writeFileSync(join(dir, id, "01 coat.PNG"), "png");
      writeFileSync(join(dir, id, "02 notes.txt"), "no");
    } } as never);
    assert.deepEqual(images!.map((i: { name: string; type: string }) => [i.name, i.type]), [["coat.PNG", "image/png"]]);
  });

  it("keeps the launcher valid and its rules in place", () => {
    const launcher = readFileSync("mac/image-studio.sh", "utf8");
    if (process.platform !== "win32") assert.equal(spawnSync("bash", ["-n", "mac/image-studio.sh"]).status, 0);
    for (const rule of ["(deny default)", "(deny lsopen)", "(deny appleevent-send)", "(deny job-creation)", "(deny file-write*)", '(deny file-read* (subpath "/Users")']) assert.ok(launcher.includes(rule), rule);
    // Every delete stops when its folder name is empty.
    for (const line of launcher.split("\n").filter((l) => /\brm -r?f /.test(l) && !/-exec/.test(l))) assert.match(line, /\$\{\w+:\?\}/, line);
  });
});
