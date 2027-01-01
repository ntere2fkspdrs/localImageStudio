// studios/mini's own server routes: the folder that gets copies of new images, and sending one to Eagle.
import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home = await mkdtemp(join(tmpdir(), "ima2-mini-routes-"));
process.env.IMA2_CONFIG_DIR = home;
const { config } = await import("../config.ts");
const { publish, _resetForTest } = await import("../lib/eventBus.ts");
const { registerMiniStudioRoutes } = await import("../routes/miniStudio.ts");

const app = express();
app.use(express.json());
registerMiniStudioRoutes(app, { config, rootDir: home } as never);
const server = app.listen(0, "127.0.0.1");
await new Promise((ready) => server.once("listening", ready));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/mini/`;
const realFetch = globalThis.fetch;
const send = (method: string, path: string, body: unknown) => realFetch(base + path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test.after(async () => {
  _resetForTest();
  server.close();
  await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test("only a real folder outside Eagle's library and our own can be chosen", async () => {
  await mkdir(config.storage.generatedDir, { recursive: true });
  await mkdir(join(home, "My.library", "images"), { recursive: true });
  for (const [path, reason] of [
    ["Pictures", /full path/], [join(home, "missing"), /does not exist/],
    [join(home, "My.library", "images"), /Eagle library/], [config.storage.generatedDir, /already keeps/],
  ] as const) {
    const answer = await send("PUT", "settings", { saveDir: path });
    assert.equal(answer.status, 400, path);
    assert.match((await answer.json() as { error: string }).error, reason);
  }
});

test("a finished image is copied under a readable name, and nothing once turned off", async () => {
  const folder = join(home, "copies");
  await mkdir(folder);
  assert.equal((await send("PUT", "settings", { saveDir: folder })).status, 200);
  const make = async (name: string) => {
    await writeFile(join(config.storage.generatedDir, name), "image");
    await writeFile(join(config.storage.generatedDir, name + ".json"), JSON.stringify({ prompt: "Dawn: ../sea" }));
    publish("job", "done", { outputs: [{ filename: name, mediaType: "image" }] });
    await new Promise((resolve) => setTimeout(resolve, 200));
  };
  await make("a1.png");
  const files = await readdir(folder);
  assert.equal(files.length, 1);
  assert.match(files[0]!, /^\d{4}-\d\d-\d\d Dawn sea a1\.png$/);
  await send("PUT", "settings", { saveDir: null });
  await make("a2.png");
  assert.equal((await readdir(folder)).length, 1);
});

test("Eagle gets the file's path, and a closed Eagle says so", async (t) => {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  let open = true;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    if (!open) throw new TypeError("fetch failed");
    calls.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> });
    return new Response(JSON.stringify({ status: "success", data: "M1" }));
  }) as never;
  t.after(() => { globalThis.fetch = realFetch; });
  assert.equal((await send("POST", "eagle", { filename: "a1.png", name: "Dawn", tags: ["Seedream 5.5", 3] })).status, 200);
  assert.deepEqual(calls[0]!.body, { path: join(config.storage.generatedDir, "a1.png"), name: "Dawn", tags: ["Seedream 5.5"], annotation: "" });
  assert.equal((await send("POST", "eagle", { filename: "../../etc/passwd" })).status, 400);
  assert.equal((await send("POST", "eagle", { filename: "gone.png" })).status, 404);
  open = false;
  const closed = await send("POST", "eagle", { filename: "a1.png" });
  assert.equal(closed.status, 503);
  assert.match((await closed.json() as { error: string }).error, /Open Eagle/);
});

test("a run's prompt is stored as it was written, and only for that run", async () => {
  const { selectHistoryPage, parseHistoryQuery } = await import("../lib/historyQuery.ts");
  const { getHistoryIndex, invalidateHistoryIndex } = await import("../lib/historyIndex.ts");
  const put = async (name: string, requestId: string) => {
    await writeFile(join(config.storage.generatedDir, name), "image");
    await writeFile(join(config.storage.generatedDir, name + ".json"), JSON.stringify({ kind: "image", mediaType: "image", prompt: "Put Figure 1 on a sofa", requestId }));
  };
  await put("b1.png", "run-a.0");
  await put("b2.png", "run-b.0");
  invalidateHistoryIndex();
  const answer = await send("POST", "prompts", { prompts: [{ id: "run-a", text: "Put @cat on a sofa" }, { id: 5 }, null] });
  assert.deepEqual(await answer.json(), { changed: 1 });
  const { rows } = await getHistoryIndex(config.storage.generatedDir);
  const found = (q: string) => selectHistoryPage(rows, parseHistoryQuery({ q }, config.history), { favoriteSet: new Set(), folders: new Map() }).page.map((row) => row.filename);
  assert.deepEqual(found("cat"), ["b1.png"]);
  assert.deepEqual(found("SOFA cat"), ["b1.png"]);
  assert.deepEqual(found("sofa").sort(), ["b1.png", "b2.png"]);
});
