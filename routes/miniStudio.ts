import type { Express, Request, Response } from "express";
import { constants } from "node:fs";
import { access, copyFile, realpath, rename, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, isAbsolute, join, resolve, sep } from "node:path";
import { resolveInGenerated } from "../lib/assetLifecycle.js";
import { updateConfigFileAtomic } from "../lib/configFileStore.js";
import { errInfo } from "../lib/errInfo.js";
import { subscribe, type BusEvent } from "../lib/eventBus.js";
import { getHistoryIndex, invalidateHistoryIndex } from "../lib/historyIndex.js";
import { logError } from "../lib/logger.js";
import { readConfigFileSafe } from "../lib/providers/media/credentials.js";
import { requireRuntimeContext, type RouteRuntimeContext, type RuntimeContext } from "../lib/runtimeContext.js";

// What studios/mini needs from this computer: a folder that gets a copy of every finished image, and Eagle.

const EAGLE_URL = "http://localhost:41595/api/v2/item/add";
let lastSaveError: string | null = null;

/** In the Mac app's sandbox this is the only folder outside our own that macOS lets us write to. */
const onlySaveDir = (): string | null => process.env.IMAGE_STUDIO_SAVE || null;

async function readSaveDir(ctx: RuntimeContext): Promise<string | null> {
  const mini = (await readConfigFileSafe(ctx.config.storage.configFile)).mini as { saveDir?: unknown } | undefined;
  return typeof mini?.saveDir === "string" && mini.saveDir ? mini.saveDir : null;
}

async function assertAllowed(dir: string): Promise<void> {
  const only = onlySaveDir();
  if (!only) return;
  const root = await realpath(only);
  if (dir !== root && !dir.startsWith(root + sep)) throw new Error("Image Studio can only save to " + only);
}

/** The folder as an absolute path, or an error a person can act on. */
async function checkSaveDir(raw: string, generatedDir: string): Promise<string> {
  const typed = raw.trim();
  const path = typed === "~" || typed.startsWith("~/") ? join(homedir(), typed.slice(1)) : typed;
  if (!isAbsolute(path)) throw new Error("Enter the full path of the folder, starting with / or ~");
  if (onlySaveDir()) await assertAllowed(await realpath(path).catch(() => path));
  const info = await stat(path).catch(() => null);
  if (!info?.isDirectory()) throw new Error("That folder does not exist");
  const dir = await realpath(path);
  if (dir.split(sep).some((part) => part.toLowerCase().endsWith(".library"))) {
    throw new Error("That is an Eagle library, which does not notice files put in it. Use Send to Eagle instead.");
  }
  const own = await realpath(generatedDir).catch(() => resolve(generatedDir));
  if (dir === own || dir.startsWith(own + sep)) throw new Error("Image Studio already keeps its images there");
  await access(dir, constants.W_OK).catch(() => { throw new Error("Image Studio is not allowed to write to that folder"); });
  return dir;
}

/** "2027-01-01 A lighthouse at dawn 1798767072358_e9d0.png": sorted by day, readable, never the same twice. */
function copyName(filename: string, prompt: string): string {
  const now = new Date();
  const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
  const words = prompt.replace(/[^\p{L}\p{N} _-]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 60).trim();
  const ext = extname(filename);
  return [day, words, filename.slice(0, -ext.length || undefined)].filter(Boolean).join(" ") + ext;
}

async function saveCopies(ctx: RuntimeContext, event: BusEvent): Promise<void> {
  const outputs = Array.isArray(event.data.outputs) ? event.data.outputs as Array<{ filename?: unknown; mediaType?: unknown }> : [];
  const files = outputs.flatMap((o) => (o.mediaType === "image" && typeof o.filename === "string" ? [o.filename] : []));
  if (files.length === 0) return;
  const dir = await readSaveDir(ctx);
  if (!dir) return;
  await assertAllowed(dir);
  for (const filename of files) {
    const source = resolveInGenerated(ctx.rootDir, filename);
    const sidecar = await readConfigFileSafe(source + ".json");
    await copyFile(source, join(dir, copyName(filename, typeof sidecar.prompt === "string" ? sidecar.prompt : "")), constants.COPYFILE_EXCL);
  }
  lastSaveError = null;
}

/**
 * fal gets "Figure 1" where the person wrote "@cat", and only that is stored with the image. This adds the prompt as it
 * was written, which search already looks at. Runs are named by id; their files carry "<run id>.<place>".
 */
async function rememberPrompts(ctx: RuntimeContext, prompts: ReadonlyMap<string, string>): Promise<number> {
  const { rows } = await getHistoryIndex(ctx.config.storage.generatedDir);
  let changed = 0;
  for (const row of rows) {
    const id = typeof row.requestId === "string" ? row.requestId : "";
    const written = prompts.get(id) ?? prompts.get(id.replace(/\.\d+$/, ""));
    if (written === undefined || row.userPrompt === written) continue;
    const file = resolveInGenerated(ctx.rootDir, row.filename) + ".json";
    const sidecar = await readConfigFileSafe(file);
    if (sidecar.requestId !== id) continue;
    await writeFile(file + ".new", JSON.stringify({ ...sidecar, userPrompt: written }, null, 2));
    await rename(file + ".new", file);
    changed += 1;
  }
  if (changed > 0) invalidateHistoryIndex();
  return changed;
}

interface EagleItem { path: string; name: string; tags: string[]; annotation: string }

async function sendToEagle(item: EagleItem): Promise<{ status: number; error?: string }> {
  let answer: globalThis.Response;
  try {
    answer = await fetch(EAGLE_URL, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(item), signal: AbortSignal.timeout(30_000),
    });
  } catch {
    return { status: 503, error: "Eagle is not answering. Open Eagle and try again." };
  }
  if (answer.status === 404) return { status: 502, error: "This version of Eagle is too old. It needs Eagle 4.0 Build 21 or newer." };
  const body = await answer.json().catch(() => null) as { status?: unknown; message?: unknown } | null;
  if (!answer.ok || body?.status === "error") {
    return { status: 502, error: typeof body?.message === "string" ? "Eagle: " + body.message : "Eagle refused the image" };
  }
  return { status: 200 };
}

const text = (value: unknown, max: number): string => (typeof value === "string" ? value.slice(0, max) : "");

export function registerMiniStudioRoutes(app: Express, ctxRaw: RouteRuntimeContext) {
  const ctx = requireRuntimeContext(ctxRaw);
  // These reach folders and apps on this computer, so a server opened to other people does not offer them.
  if (ctx.webAccess) return;

  subscribe((event) => {
    if (event.event !== "done") return;
    saveCopies(ctx, event).catch((error: unknown) => {
      lastSaveError = errInfo(error).message;
      logError("mini", "save-copy", error);
    });
  });

  app.get("/api/mini/settings", async (_req: Request, res: Response) => {
    res.json({ saveDir: await readSaveDir(ctx), saveError: lastSaveError, onlyDir: onlySaveDir(), generatedDir: ctx.config.storage.generatedDir });
  });

  app.put("/api/mini/settings", async (req: Request, res: Response) => {
    const raw = req.body?.saveDir;
    if (raw !== null && typeof raw !== "string") return res.status(400).json({ error: "saveDir must be a path or null" });
    let saveDir: string | null = null;
    try {
      if (raw) saveDir = await checkSaveDir(raw, ctx.config.storage.generatedDir);
    } catch (error) {
      return res.status(400).json({ error: errInfo(error).message });
    }
    await updateConfigFileAtomic(ctx.config.storage.configFile, (existing) => {
      const mini = existing.mini && typeof existing.mini === "object" ? existing.mini as Record<string, unknown> : {};
      existing.mini = { ...mini, saveDir };
    });
    lastSaveError = null;
    return res.json({ saveDir });
  });

  app.post("/api/mini/prompts", async (req: Request, res: Response) => {
    const list: unknown[] = Array.isArray(req.body?.prompts) ? req.body.prompts.slice(0, 500) : [];
    const prompts = new Map(list.flatMap((entry) => {
      const { id, text: written } = (entry ?? {}) as { id?: unknown; text?: unknown };
      return typeof id === "string" && id && typeof written === "string" ? [[id, written.slice(0, 20_000)] as const] : [];
    }));
    try {
      res.json({ changed: prompts.size ? await rememberPrompts(ctx, prompts) : 0 });
    } catch (error) {
      logError("mini", "prompts", error);
      res.status(500).json({ error: errInfo(error).message });
    }
  });

  app.post("/api/mini/eagle", async (req: Request, res: Response) => {
    try {
      const path = resolveInGenerated(ctx.rootDir, req.body?.filename);
      if (!(await stat(path).catch(() => null))?.isFile()) return res.status(404).json({ error: "That image is no longer on disk" });
      const tags = Array.isArray(req.body.tags) ? req.body.tags.filter((t: unknown) => typeof t === "string" && t).slice(0, 20) as string[] : [];
      const sent = await sendToEagle({ path, name: text(req.body.name, 120) || "Image", tags, annotation: text(req.body.annotation, 20_000) });
      return sent.error ? res.status(sent.status).json({ error: sent.error }) : res.json({ ok: true });
    } catch (error) {
      const err = errInfo(error);
      return res.status(err.status || 500).json({ error: err.message });
    }
  });
}
