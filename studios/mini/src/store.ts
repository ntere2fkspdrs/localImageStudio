/** All studio state. Results and prompts live on the server; drafts and how each run was set up live in this browser. */
import { useSyncExternalStore } from "react";
import { createStudioClient, isTerminal, savedFileInput, type Folder, type HistoryItem, type Job } from "@ima2/studio-kit";
import { MODELS, modelById, runPrice, sizeFor, usd, type Ratio, type Resolution } from "./models.ts";
import { brokenTags, cleanName, compile, nextName, type PromptRef } from "./prompt.ts";

const PROVIDER = "fal";
const PAGE = 60;

/** A reference image. path is a file in the server's own storage, so it is still there after a restart. */
export interface Ref extends PromptRef { path: string; url: string }

export interface Draft {
  template: string;
  refs: Ref[];
  model: string;
  ratio: Ratio;
  resolution: Resolution;
  effort: string;
  count: number;
}

/** How a run was set up; the server keeps the prompt and files, this keeps tags, references, size and price. */
export interface RunMeta extends Draft { jobId: string; createdAt: string; price: number | null; gigId: string | null }

export interface Run {
  jobId: string;
  createdAt: string;
  status: "working" | "done" | "failed" | "canceled";
  items: HistoryItem[];
  prompt: string;
  model: string;
  meta?: RunMeta;
  error?: string;
}

export interface Settings { confirmAbove: number; theme: "system" | "light" | "dark"; skipUnknownPrice: boolean }
export interface Notice { id: number; text: string; undo?: () => void }

interface State {
  ready: boolean;
  offline: boolean;
  keyReady: boolean | null;
  draft: Draft;
  panelOpen: boolean;
  settings: Settings;
  gigs: Folder[];
  gigId: string | null;
  query: string;
  starredOnly: boolean;
  items: HistoryItem[];
  cursor: string | null;
  loading: boolean;
  jobs: Record<string, Job>;
  metas: Record<string, RunMeta>;
  dismissed: string[];
  uploading: number;
  notices: Notice[];
  viewing: string | null;
}

const DRAFT: Draft = { template: "", refs: [], model: MODELS[0]!.id, ratio: "16:9", resolution: "1.5K", effort: "medium", count: 4 };
const SETTINGS: Settings = { confirmAbove: 1, theme: "system", skipUnknownPrice: false };

function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem("mini." + key);
    if (raw === null) return fallback;
    const value = JSON.parse(raw) as T;
    return fallback && typeof fallback === "object" && !Array.isArray(fallback) ? { ...fallback, ...value } : value;
  } catch { return fallback; }
}
function save(key: string, value: unknown): void {
  try { localStorage.setItem("mini." + key, JSON.stringify(value)); } catch { /* storage full or blocked: the session still works */ }
}

function browserId(): string {
  const key = "ima2.browserId"; // shared with the classic UI, so stars match
  const known = localStorage.getItem(key);
  if (known) return known;
  const id = Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 9);
  localStorage.setItem(key, id);
  return id;
}

export const client = createStudioClient({ browserId: browserId(), sessionId: "studio-mini" });

let state: State = {
  ready: false, offline: false, keyReady: null, draft: load("draft", DRAFT), panelOpen: load("panelOpen", true), settings: load("settings", SETTINGS),
  gigs: [], gigId: load<string | null>("gigId", null), query: "", starredOnly: false, items: [], cursor: null, loading: true,
  jobs: {}, metas: load("runs", {}), dismissed: load<string[]>("dismissed", []), uploading: 0, notices: [], viewing: null,
};
const listeners = new Set<() => void>();

function set(patch: Partial<State>): void {
  state = { ...state, ...patch };
  if ("draft" in patch) save("draft", state.draft);
  if ("panelOpen" in patch) save("panelOpen", state.panelOpen);
  if ("settings" in patch) save("settings", state.settings);
  if ("gigId" in patch) save("gigId", state.gigId);
  if ("dismissed" in patch) save("dismissed", state.dismissed.slice(-300));
  if ("metas" in patch) {
    const recent = Object.values(state.metas).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 2000);
    save("runs", Object.fromEntries(recent.map((m) => [m.jobId, m])));
  }
  for (const listener of listeners) listener();
}

export function useStudio<T>(pick: (s: State) => T): T {
  return useSyncExternalStore((cb) => { listeners.add(cb); return () => listeners.delete(cb); }, () => pick(state));
}
export const getState = (): State => state;

/* ---------- notices ---------- */
let noticeId = 0;
export function notify(text: string, undo?: () => void): void {
  const id = (noticeId += 1);
  set({ notices: [...state.notices.filter((n) => n.text !== text || n.undo), { id, text, ...(undo ? { undo } : {}) }].slice(-3) });
  setTimeout(() => clearNotice(id), undo ? UNDO_MS : 5000);
}
export const clearNotice = (id: number): void => { if (state.notices.some((n) => n.id === id)) set({ notices: state.notices.filter((n) => n.id !== id) }); };
const reason = (error: unknown): string => (error instanceof Error && error.message ? error.message : "Something went wrong");

/* ---------- panel and draft ---------- */
export const openPanel = (): void => set({ panelOpen: true });
export const minimisePanel = (): void => { if (state.panelOpen) set({ panelOpen: false }); };
export const view = (historyId: string | null): void => set({ viewing: historyId });

export function editDraft(patch: Partial<Draft>): void {
  const draft = { ...state.draft, ...patch };
  const model = modelById(draft.model);
  draft.count = Math.min(Math.max(1, draft.count), model.maxCount);
  if (model.efforts.length && !model.efforts.includes(draft.effort)) draft.effort = model.defaultEffort ?? model.efforts[0]!;
  set({ draft });
}

export function draftPrice(draft: Draft): number | null {
  return runPrice(modelById(draft.model), draft.ratio, draft.resolution, draft.count, draft.refs.length);
}

/** What to ask before spending, or null when the run is inside the limit. */
export function costQuestion(draft: Draft): string | null {
  const price = draftPrice(draft), { confirmAbove, skipUnknownPrice } = state.settings;
  if (price === null) return skipUnknownPrice ? null : `fal bills ${modelById(draft.model).name} by usage, so the exact price isn't known before it runs.`;
  return price > confirmAbove ? `This run costs ${usd(price)}, above your ${usd(confirmAbove)} limit.` : null;
}

/** Why the draft cannot run yet, or null. */
export function draftProblem(draft: Draft): string | null {
  const model = modelById(draft.model);
  if (state.uploading > 0) return "Waiting for the reference to upload";
  if (brokenTags(draft.template, draft.refs).length) return "A tagged reference was removed. Delete its tag, or tag another image in its place.";
  if (!compile(draft.template, draft.refs, model.refWord)) return "Write a prompt first";
  if (draft.refs.length > model.maxRefs) return `${model.name} takes up to ${model.maxRefs} references`;
  return null;
}

/* ---------- references ---------- */
const newId = (): string => Math.random().toString(36).slice(2, 10);

function addRef(path: string, url: string): Ref | null {
  const { refs, model } = state.draft;
  const same = refs.find((ref) => ref.path === path);
  if (same) return same;
  const limit = modelById(model).maxRefs;
  if (refs.length >= limit) { notify(`${modelById(model).name} takes up to ${limit} references`); return null; }
  const ref: Ref = { id: newId(), name: nextName(refs.map((r) => r.name)), path, url };
  editDraft({ refs: [...refs, ref] });
  return ref;
}

export async function addFiles(files: readonly File[]): Promise<void> {
  const images = files.filter((file) => file.type.startsWith("image/"));
  if (files.length && !images.length) notify("Only images can be used as references");
  for (const file of images) {
    set({ uploading: state.uploading + 1 });
    try {
      const upload = await client.uploads.put(file, file.type, file.name);
      // A plain upload can be cleaned up by the server; an element is a kept copy.
      const element = await client.elements.fromUpload({ inputId: upload.inputId, name: file.name.slice(0, 60) || "Reference", kind: "product" });
      const image = element.images[0]!;
      addRef(image.path, image.url);
    } catch (error) { notify("Could not add " + file.name + ": " + reason(error)); }
    finally { set({ uploading: state.uploading - 1 }); }
  }
}

export function useAsReference(item: HistoryItem): void {
  if (addRef(item.historyId, item.url)) openPanel();
}
export const removeRef = (id: string): void => editDraft({ refs: state.draft.refs.filter((ref) => ref.id !== id) });
export function renameRef(id: string, raw: string): void {
  const taken = state.draft.refs.filter((ref) => ref.id !== id).map((ref) => ref.name);
  editDraft({ refs: state.draft.refs.map((ref) => (ref.id === id ? { ...ref, name: cleanName(raw, taken) } : ref)) });
}

export function reuse(run: Run): void {
  const meta = run.meta, before = state.draft;
  if (meta) {
    const { template, refs, model, ratio, resolution, effort, count } = meta;
    editDraft({ template, refs, model, ratio, resolution, effort, count });
  } else {
    const known = MODELS.some((m) => m.id === run.model);
    editDraft({ template: run.prompt, refs: [], ...(known ? { model: run.model } : {}) });
  }
  openPanel();
  if (before.template.trim() && before.template !== state.draft.template) notify("Your prompt was replaced", () => set({ draft: before }));
}

/* ---------- running ---------- */
const sending = new Set<string>(), checking = new Set<string>();

export async function generate(draft: Draft = state.draft, requestId: string = crypto.randomUUID()): Promise<void> {
  const problem = draftProblem(draft);
  if (problem) { notify(problem); return; }
  const model = modelById(draft.model);
  const { width, height } = sizeFor(draft.ratio, draft.resolution);
  const now = new Date().toISOString();
  const meta: RunMeta = { ...draft, jobId: requestId, createdAt: now, price: draftPrice(draft), gigId: state.gigId };
  const prompt = compile(draft.template, draft.refs, model.refWord);
  const body = {
    model: model.id, provider: PROVIDER, task: draft.refs.length ? "image-to-image" as const : "text-to-image" as const, prompt, count: draft.count,
    ...(model.efforts.length ? { quality: draft.effort } : {}),
    inputs: draft.refs.map((ref) => ({ role: "source-image" as const, inputId: savedFileInput(ref.path).inputId })),
    vendorOptions: { image_size: { width, height } },
    clientRequestId: requestId,
  };
  const pending: Job = { jobId: requestId, kind: "media", target: model.id, status: "queued", createdAt: now, updatedAt: now, request: body, outputs: [] };
  sending.add(requestId);
  set({ metas: { ...state.metas, [requestId]: meta }, jobs: { ...state.jobs, [requestId]: pending } });
  try {
    const { jobId } = await client.media.submit(body);
    sending.delete(requestId);
    if (jobId !== requestId) {
      const { [requestId]: _meta, ...metas } = state.metas, { [requestId]: _job, ...jobs } = state.jobs;
      set({ metas: { ...metas, [jobId]: { ...meta, jobId } }, jobs: { ...jobs, [jobId]: { ...pending, jobId } } });
    }
  } catch (error) {
    fail(requestId, reason(error));
  }
}

function fail(jobId: string, message: string): void {
  const job = state.jobs[jobId];
  if (!job || isTerminal(job)) return;
  set({ jobs: { ...state.jobs, [jobId]: { ...job, status: "failed", error: { code: "FAILED", message, category: "unknown", retryable: false } as NonNullable<Job["error"]> } } });
}

/** Did the server get this request after all? Throws when the server cannot say. */
async function foundOnServer(jobId: string): Promise<boolean> {
  const job = (await client.media.jobs({ status: "all" })).find((j) => j.jobId === jobId);
  const saved = (await client.history.list({ kind: "image", limit: PAGE })).items.some((item) => item.jobId === jobId);
  if (saved) await collect(jobId);
  else if (job) onJob(job);
  return saved || job !== undefined;
}

/**
 * Only ever called from a click. When the first request never got an answer it may still have run, and the server
 * refuses a repeated id only while that job is active. So look for it first, and send nothing if that fails.
 */
export async function retry(run: Run): Promise<void> {
  if (!run.meta || checking.has(run.jobId)) return;
  const unanswered = sending.has(run.jobId);
  const { jobId: _id, createdAt: _at, price: _price, gigId: _gig, ...draft } = run.meta;
  const problem = draftProblem(draft);
  if (problem) { notify(problem); return; }
  if (unanswered) {
    checking.add(run.jobId);
    try {
      if (await foundOnServer(run.jobId)) { sending.delete(run.jobId); return; }
    } catch { notify("Can't reach the image server to check whether this already ran. Nothing was sent."); return; }
    finally { checking.delete(run.jobId); }
  }
  const { [run.jobId]: _job, ...jobs } = state.jobs;
  set({ jobs, ...(unanswered ? {} : { dismissed: [...state.dismissed, run.jobId] }) });
  void generate(draft, unanswered ? run.jobId : undefined);
}

export function dismiss(run: Run): void {
  const { [run.jobId]: _job, ...jobs } = state.jobs;
  set({ jobs, dismissed: [...state.dismissed, run.jobId] });
}

export async function cancel(run: Run): Promise<void> {
  try { await client.media.cancel(run.jobId); } catch (error) { notify("Could not cancel: " + reason(error)); }
}

/* ---------- results ---------- */
const filters = () => ({ kind: "image" as const, ...(state.query ? { q: state.query } : {}), ...(state.starredOnly ? { favorite: true } : {}), ...(state.gigId ? { folderId: state.gigId } : {}) });
let listing = 0;

function merge(a: readonly HistoryItem[], b: readonly HistoryItem[]): HistoryItem[] {
  const all = new Map([...a, ...b].filter((item) => !deleting.has(item.historyId)).map((item) => [item.historyId, item]));
  return [...all.values()].sort((x, y) => y.createdAt.localeCompare(x.createdAt) || x.historyId.localeCompare(y.historyId));
}

/** First page for the current filters. */
export async function refresh(): Promise<void> {
  const mine = (listing += 1);
  set({ loading: true });
  try {
    const page = await client.history.list({ ...filters(), limit: PAGE });
    if (mine === listing) set({ items: merge([], page.items), cursor: page.nextCursor, loading: false, offline: false, ready: true });
  } catch { if (mine === listing) set({ loading: false, offline: true, ready: true }); }
}

export async function more(): Promise<void> {
  if (!state.cursor || state.loading) return;
  const mine = (listing += 1);
  set({ loading: true });
  try {
    const page = await client.history.list({ ...filters(), limit: PAGE, cursor: state.cursor });
    if (mine === listing) set({ items: merge(state.items, page.items), cursor: page.nextCursor, loading: false });
  } catch (error) { if (mine === listing) { set({ loading: false }); notify(reason(error)); } }
}

/** A finished job's files: put them in the gig the run was started in, then show them. */
async function collect(jobId: string): Promise<void> {
  const meta = state.metas[jobId];
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      const page = await client.history.list({ kind: "image", limit: PAGE });
      let mine = page.items.filter((item) => item.jobId === jobId);
      if (mine.length) {
        const gigId = meta?.gigId ?? null;
        if (gigId) {
          await Promise.all(mine.map((item) => client.folders.file(item, gigId).catch(() => notify("Saved, but could not file it in the gig"))));
          mine = mine.map((item) => ({ ...item, folderId: gigId }));
        }
        const { [jobId]: _done, ...jobs } = state.jobs;
        const fits = (!state.gigId || state.gigId === gigId) && !state.starredOnly && !state.query;
        set({ jobs, ...(fits ? { items: merge(state.items, mine) } : {}) });
        return;
      }
    } catch { /* try again below */ }
    await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
  }
  fail(jobId, "The images were made but did not show up. Reload to look again.");
  await refresh();
}

const collecting = new Set<string>();
function onJob(job: Job): void {
  if (!state.metas[job.jobId] && !state.jobs[job.jobId]) return; // started from another UI
  if (job.status === "succeeded") {
    if (collecting.has(job.jobId)) return;
    collecting.add(job.jobId);
    void collect(job.jobId).finally(() => collecting.delete(job.jobId));
    return;
  }
  if (state.dismissed.includes(job.jobId)) return;
  set({ jobs: { ...state.jobs, [job.jobId]: job } });
}

async function syncJobs(): Promise<void> {
  try {
    const shown = new Set(state.items.map((item) => item.jobId));
    for (const job of await client.media.jobs({ status: "all" })) {
      if (shown.has(job.jobId) || (job.status === "succeeded" && !state.jobs[job.jobId])) continue;
      onJob(job);
    }
  } catch { set({ offline: true }); }
}

export async function toggleStar(item: HistoryItem): Promise<void> {
  const put = (favorite: boolean) => set({ items: state.items.map((i) => (i.historyId === item.historyId ? { ...i, favorite } : i)) });
  const want = !item.favorite;
  put(want);
  try { await client.history.favorite(item.historyId, want); } catch (error) { put(!want); notify("Could not save the star: " + reason(error)); }
}

/**
 * The server moves a deleted file to the system Trash and cannot bring it back, so the delete is only sent once
 * Undo is no longer offered, or when the window closes.
 */
const UNDO_MS = 8000;
const deleting = new Map<string, { item: HistoryItem; timer: ReturnType<typeof setTimeout> }>();
const historyPath = (id: string): string => "/api/history/" + encodeURIComponent(id);

export function remove(item: HistoryItem): void {
  const id = item.historyId;
  if (deleting.has(id)) return;
  deleting.set(id, { item, timer: setTimeout(() => void sendDelete(id), UNDO_MS) });
  set({ items: state.items.filter((i) => i.historyId !== id), viewing: null });
  notify("Image moved to Trash", () => undelete(id));
}

function undelete(id: string): void {
  const waiting = deleting.get(id);
  if (!waiting) return;
  clearTimeout(waiting.timer);
  deleting.delete(id);
  set({ items: merge(state.items, [waiting.item]) });
}

async function sendDelete(id: string): Promise<void> {
  try { await client.history.remove(id); deleting.delete(id); } catch (error) { undelete(id); notify("Could not delete it: " + reason(error)); }
}

/** keepalive lets the request outlive the page. If it is still lost, the image simply comes back. */
function flushDeletes(): void {
  for (const [id, { timer }] of deleting) { clearTimeout(timer); void fetch(historyPath(id), { method: "DELETE", keepalive: true }).catch(() => undefined); }
}

export async function copyImage(item: HistoryItem): Promise<void> {
  try {
    const png = (async () => {
      const bitmap = await createImageBitmap(await (await fetch(item.url)).blob());
      const canvas = Object.assign(document.createElement("canvas"), { width: bitmap.width, height: bitmap.height });
      canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
      return new Promise<Blob>((ok, no) => canvas.toBlob((blob) => (blob ? ok(blob) : no(new Error("empty image"))), "image/png"));
    })();
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
    notify("Image copied");
  } catch (error) { notify("Could not copy it: " + reason(error)); }
}

/** Groups saved files and live jobs into runs, newest first. */
export function runsOf(s: Pick<State, "items" | "jobs" | "metas" | "gigId" | "query" | "starredOnly">): Run[] {
  const runs = new Map<string, Run>();
  for (const item of s.items) {
    const run = runs.get(item.jobId);
    if (run) { run.items.push(item); continue; }
    const meta = s.metas[item.jobId];
    runs.set(item.jobId, { jobId: item.jobId, createdAt: meta?.createdAt ?? item.createdAt, status: "done", items: [item], prompt: item.prompt ?? "", model: item.model, ...(meta ? { meta } : {}) });
  }
  if (!s.query && !s.starredOnly) {
    for (const job of Object.values(s.jobs)) {
      const meta = s.metas[job.jobId];
      if (runs.has(job.jobId) || (s.gigId && meta?.gigId !== s.gigId)) continue;
      const status = job.status === "failed" ? "failed" : job.status === "canceled" ? "canceled" : "working";
      runs.set(job.jobId, { jobId: job.jobId, createdAt: meta?.createdAt ?? job.createdAt, status, items: [], prompt: "prompt" in job.request ? job.request.prompt ?? "" : "", model: job.target, ...(meta ? { meta } : {}), ...(job.error ? { error: job.error.message } : {}) });
    }
  }
  return [...runs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/* ---------- gigs, filters, settings ---------- */
export function setFilter(patch: Partial<Pick<State, "query" | "starredOnly" | "gigId">>): void { set({ ...patch, items: [], cursor: null }); void refresh(); }
export async function createGig(name: string): Promise<void> {
  try {
    const gig = await client.folders.create(name.trim());
    set({ gigs: [...state.gigs, gig].sort((a, b) => a.name.localeCompare(b.name)) });
    setFilter({ gigId: gig.id });
  } catch (error) { notify("Could not create the gig: " + reason(error)); }
}
export const editSettings = (patch: Partial<Settings>): void => set({ settings: { ...state.settings, ...patch } });

export async function checkKey(): Promise<void> {
  try { set({ keyReady: (await client.keys.list()).some((key) => key.providerIds.includes(PROVIDER) && key.configured) }); } catch { /* shown as offline */ }
}
export async function saveKey(apiKey: string): Promise<string | null> {
  try { await client.keys.save(PROVIDER, { apiKey }); await checkKey(); return null; } catch (error) { return reason(error); }
}

export function start(): void {
  window.addEventListener("pagehide", flushDeletes);
  void checkKey();
  void client.folders.list().then((gigs) => {
    set({ gigs });
    if (state.gigId && !gigs.some((gig) => gig.id === state.gigId)) setFilter({ gigId: null });
  }, () => undefined);
  void refresh().then(syncJobs);
  void client.events.follow({
    onEvent: (event) => onJob(event.job),
    onGap: () => void syncJobs(),
    onStatus: (status) => {
      if (status === "open" && state.offline) { set({ offline: false }); void checkKey(); void refresh().then(syncJobs); }
      if (status === "reconnecting") set({ offline: true });
    },
  });
}
