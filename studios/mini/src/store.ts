/** What the studio does. Results and prompts live on the server; drafts and how each run was set up live in this browser. */
import { isTerminal, savedFileInput, type HistoryItem, type Job } from "@ima2/studio-kit";
import { client, load, notify, reason, save, set, state, UNDO_MS, type Draft, type Ref, type Run, type RunMeta, type Settings, type State, type View } from "./core.ts";
import { addToEagle, LocalError, localSettings, rememberPrompts } from "./local.ts";
import { MODELS, modelById, runPrice, sizeFor, usd } from "./models.ts";
import { brokenTags, cleanName, compile, nextName, readable } from "./prompt.ts";
import { hasTags, jobIds, outOfCredit, perRequest, runIdOf, waitKey, writtenPrompt } from "./runs.ts";

const PROVIDER = "fal";
const PAGE = 60;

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

/** Every gig keeps its own half-written prompt, references and settings. The open one is state.draft. */
const drafts: Record<string, Draft> = load("drafts", {});
const ALL = "all";
const here = (): string => state.gigId ?? ALL;
function putDraft(gig: string, draft: Draft): void {
  if (gig === here()) { set({ draft }); return; }
  drafts[gig] = draft;
  save("drafts", drafts);
}
const draftOf = (gig: string): Draft => (gig === here() ? state.draft : drafts[gig] ?? { ...state.draft, template: "", refs: [] });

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

function addRef(path: string, url: string, gig = here()): Ref | null {
  const draft = draftOf(gig), { refs, model } = draft;
  const same = refs.find((ref) => ref.path === path);
  if (same) return same;
  const limit = modelById(model).maxRefs;
  if (refs.length >= limit) { notify(`${modelById(model).name} takes up to ${limit} references`); return null; }
  const ref: Ref = { id: newId(), name: nextName(refs.map((r) => r.name)), path, url };
  putDraft(gig, { ...draft, refs: [...refs, ref] });
  return ref;
}

export async function addFiles(files: readonly File[]): Promise<void> {
  const images = files.filter((file) => file.type.startsWith("image/")), gig = here(); // stays with the gig it was added in
  if (files.length && !images.length) notify("Only images can be used as references");
  for (const file of images) {
    set({ uploading: state.uploading + 1 });
    try {
      await file.slice(0, 1).arrayBuffer().catch(() => { throw new Error("macOS keeps Image Studio out of that folder. Use the + button instead."); });
      const upload = await client.uploads.put(file, file.type, file.name);
      // A plain upload can be cleaned up by the server; an element is a kept copy.
      const element = await client.elements.fromUpload({ inputId: upload.inputId, name: file.name.slice(0, 60) || "Reference", kind: "product" });
      const image = element.images[0]!;
      addRef(image.path, image.url, gig);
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
  const meta = run.meta, before = state.draft, gig = here();
  if (meta) {
    const { template, refs, model, ratio, resolution, effort, count } = meta;
    editDraft({ template, refs, model, ratio, resolution, effort, count });
  } else {
    const known = MODELS.some((m) => m.id === run.model);
    editDraft({ template: run.prompt, refs: [], ...(known ? { model: run.model } : {}) });
  }
  openPanel();
  if (before.template.trim() && before.template !== state.draft.template) notify("Your prompt was replaced", () => putDraft(gig, before));
}

/* ---------- running ---------- */
const sending = new Set<string>(), checking = new Set<string>();

export async function generate(draft: Draft = state.draft): Promise<void> {
  const problem = draftProblem(draft);
  if (problem) { notify(problem); return; }
  const runId = crypto.randomUUID();
  const meta: RunMeta = { ...draft, jobId: runId, createdAt: new Date().toISOString(), price: draftPrice(draft), gigId: state.gigId, each: perRequest(draft) };
  set({ metas: { ...state.metas, [runId]: meta } });
  if (state.until) setFilter({ until: null }); // otherwise the new run would be missing from view
  await sendAll(meta, jobIds(runId, draft));
}

async function sendAll(meta: RunMeta, ids: readonly string[]): Promise<void> {
  const model = modelById(meta.model), now = new Date().toISOString();
  const { width, height } = sizeFor(meta.ratio, meta.resolution);
  const body = {
    model: model.id, provider: PROVIDER, task: meta.refs.length ? "image-to-image" as const : "text-to-image" as const,
    prompt: compile(meta.template, meta.refs, model.refWord), count: meta.each ?? meta.count,
    ...(model.efforts.length ? { quality: meta.effort } : {}),
    inputs: meta.refs.map((ref) => ({ role: "source-image" as const, inputId: savedFileInput(ref.path).inputId })),
    vendorOptions: { image_size: { width, height } },
  };
  const pending = ids.map((jobId): Job => ({ jobId, kind: "media", target: model.id, status: "queued", createdAt: now, updatedAt: now, request: { ...body, clientRequestId: jobId }, outputs: [] }));
  for (const id of ids) sending.add(id);
  set({ jobs: { ...state.jobs, ...Object.fromEntries(pending.map((job) => [job.jobId, job])) } });
  await Promise.all(ids.map(async (jobId) => {
    try {
      await client.media.submit({ ...body, clientRequestId: jobId });
      sending.delete(jobId);
    } catch (error) { fail(jobId, reason(error)); }
  }));
}

function fail(jobId: string, message: string): void {
  const job = state.jobs[jobId];
  if (!job || isTerminal(job)) return;
  set({ jobs: { ...state.jobs, [jobId]: { ...job, status: "failed", error: { code: "FAILED", message, category: "unknown", retryable: false } as NonNullable<Job["error"]> } } });
  if (outOfCredit(message)) set({ noCredit: true });
}

/** Did the server get this request after all? Throws when the server cannot say. */
async function foundOnServer(jobId: string): Promise<boolean> {
  const job = (await client.media.jobs({ status: "all" })).find((j) => j.jobId === jobId);
  const saved = (await client.history.list({ kind: "image", limit: PAGE })).items.some((item) => item.jobId === jobId);
  if (saved) await collect(jobId);
  else if (job) onJob(job);
  return saved || job !== undefined;
}

const without = (jobs: Record<string, Job>, ids: readonly string[]): Record<string, Job> => Object.fromEntries(Object.entries(jobs).filter(([id]) => !ids.includes(id)));

/** What a retry of the failed part would cost, as a draft for costQuestion(). */
export const failedPart = (run: Run): Draft | null => (run.meta ? { ...run.meta, count: run.failed.length * (run.meta.each ?? run.meta.count) } : null);

/**
 * Only ever called from a click, and only sends what failed. When a request never got an answer it may still have run,
 * and the server refuses a repeated id only while that job is active. So look for it first, and send nothing if that fails.
 */
export async function retry(run: Run): Promise<void> {
  const { meta } = run;
  if (!meta || checking.has(run.runId)) return;
  const problem = draftProblem(meta);
  if (problem) { notify(problem); return; }
  const ids = run.failed.map((job) => job.jobId), again: string[] = [];
  let place = Date.now(); // a fresh id for every new attempt, after the ones already there
  checking.add(run.runId);
  try {
    for (const id of ids) {
      if (!sending.has(id)) { again.push(`${run.runId}.${(place += 1)}`); continue; }
      if (await foundOnServer(id)) sending.delete(id);
      else again.push(id);
    }
  } catch { notify("Can't reach the image server to check whether this already ran. Nothing was sent."); return; }
  finally { checking.delete(run.runId); }
  const replaced = ids.filter((id) => !sending.has(id) && state.jobs[id]?.status !== "queued" && state.jobs[id]?.status !== "running");
  set({ jobs: without(state.jobs, replaced), dismissed: [...state.dismissed, ...replaced] });
  if (again.length) await sendAll(meta, again);
}

export function dismiss(run: Run): void {
  const ids = run.failed.map((job) => job.jobId);
  set({ jobs: without(state.jobs, ids), dismissed: [...state.dismissed, ...ids] });
}

export async function cancel(run: Run): Promise<void> {
  try { await Promise.all(run.active.map((job) => client.media.cancel(job.jobId))); } catch (error) { notify("Could not cancel: " + reason(error)); }
}

/* ---------- results ---------- */
const filters = () => ({ kind: "image" as const, ...(state.query ? { q: state.query } : {}), ...(state.starredOnly ? { favorite: true } : {}), ...(state.gigId ? { folderId: state.gigId } : {}), ...(state.until ? { untilMs: new Date(state.until + "T23:59:59.999").getTime() } : {}) });
let listing = 0;

function merge(a: readonly HistoryItem[], b: readonly HistoryItem[]): HistoryItem[] {
  const all = new Map([...a, ...b].filter((item) => !deleting.has(item.historyId)).map((item) => [item.historyId, item]));
  return [...all.values()].sort((x, y) => y.createdAt.localeCompare(x.createdAt) || x.historyId.localeCompare(y.historyId));
}

/** Counts images per run, so the monthly total only includes what was really made. */
function counted(items: readonly HistoryItem[]): Partial<State> {
  const made = new Map<string, number>();
  for (const item of items) made.set(runIdOf(item.jobId), (made.get(runIdOf(item.jobId)) ?? 0) + 1);
  const changed = [...made].filter(([id, n]) => state.metas[id] && (state.metas[id].made ?? 0) < n);
  return changed.length ? { metas: { ...state.metas, ...Object.fromEntries(changed.map(([id, n]) => [id, { ...state.metas[id]!, made: n }])) } } : {};
}

/** First page for the current filters. With keep, it is added to what is already shown. */
export async function refresh(keep = false): Promise<void> {
  const mine = (listing += 1);
  set({ loading: true });
  try {
    const page = await client.history.list({ ...filters(), limit: PAGE });
    if (mine === listing) set({ items: merge(keep ? state.items : [], page.items), ...(keep ? {} : { cursor: page.nextCursor }), loading: false, offline: false, ready: true, ...counted(page.items) });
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

/** Once, for runs from before prompts were stored with their tag names, and for any that were cut short. */
async function nameOldRuns(): Promise<void> {
  const due = Object.values(state.metas).filter((meta) => !meta.named && hasTags(meta));
  for (let at = 0; at < due.length; at += 500) {
    const some = due.slice(at, at + 500);
    try { await rememberPrompts(some.map(writtenPrompt)); } catch { return; } // tried again next time
    set({ metas: { ...state.metas, ...Object.fromEntries(some.filter((meta) => state.metas[meta.jobId]).map((meta) => [meta.jobId, { ...state.metas[meta.jobId]!, named: true }])) } });
  }
}

/** A finished job's files: put them in the gig the run was started in, then show them. */
async function collect(jobId: string): Promise<void> {
  const meta = state.metas[runIdOf(jobId)], job = state.jobs[jobId];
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
        const fits = (!state.gigId || state.gigId === gigId) && !state.starredOnly && !state.query && !state.until;
        set({ jobs: without(state.jobs, [jobId]), noCredit: false, ...(fits ? { items: merge(state.items, mine) } : {}), ...counted(page.items) });
        if (meta && job) learnWait(meta, (Date.now() - new Date(job.createdAt).getTime()) / 1000);
        if (meta && hasTags(meta)) void rememberPrompts([writtenPrompt(meta)]).catch(() => undefined);
        void reportSaveError();
        void syncEagle();
        return;
      }
    } catch { /* try again below */ }
    await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
  }
  fail(jobId, "The images were made but did not show up. Reload to look again.");
  await refresh();
}

function learnWait(meta: RunMeta, seconds: number): void {
  const key = waitKey(meta);
  if (seconds > 0 && seconds < 1800) set({ waits: { ...state.waits, [key]: [...(state.waits[key] ?? []), Math.round(seconds * 10) / 10].slice(-9) } });
}

/** The server copies finished images to the chosen folder by itself; this only says when that went wrong. */
let saidSaveError = "";
async function reportSaveError(): Promise<void> {
  const { saveError } = await localSettings().catch(() => ({ saveError: null }));
  if (saveError && saveError !== saidSaveError) notify("Could not copy images to your folder: " + saveError);
  saidSaveError = saveError ?? "";
}

const collecting = new Set<string>();
function onJob(job: Job): void {
  if (!state.metas[runIdOf(job.jobId)] && !state.jobs[job.jobId]) return; // started from another UI
  if (job.status === "succeeded") {
    if (collecting.has(job.jobId)) return;
    collecting.add(job.jobId);
    void collect(job.jobId).finally(() => collecting.delete(job.jobId));
    return;
  }
  if (state.dismissed.includes(job.jobId)) return;
  // The time on a job seen through events is when it was first seen, so keep our own.
  const createdAt = state.jobs[job.jobId]?.createdAt ?? job.createdAt;
  set({ jobs: { ...state.jobs, [job.jobId]: { ...job, createdAt } }, ...(outOfCredit(job.error?.message) ? { noCredit: true } : {}) });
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
  views.clear();
  put(want);
  try { await client.history.favorite(item.historyId, want); } catch (error) { put(!want); notify("Could not save the star: " + reason(error)); }
}

/**
 * The server moves a deleted file to the system Trash and cannot bring it back, so the delete is only sent once
 * Undo is no longer offered, or when the window closes.
 */
const deleting = new Map<string, { item: HistoryItem; timer: ReturnType<typeof setTimeout> }>();
const historyPath = (id: string): string => "/api/history/" + encodeURIComponent(id);

export function remove(item: HistoryItem): void {
  const id = item.historyId;
  if (deleting.has(id)) return;
  views.clear();
  deleting.set(id, { item, timer: setTimeout(() => void sendDelete(id), UNDO_MS) });
  set({ items: state.items.filter((i) => i.historyId !== id), viewing: null });
  notify("Image deleted", () => undelete(id));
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

export async function copyText(text: string): Promise<void> {
  try { await navigator.clipboard.writeText(text); notify("Prompt copied"); } catch (error) { notify("Could not copy it: " + reason(error)); }
}

export async function copyImage(url: string): Promise<void> {
  try {
    const png = (async () => {
      const bitmap = await createImageBitmap(await (await fetch(url)).blob());
      const canvas = Object.assign(document.createElement("canvas"), { width: bitmap.width, height: bitmap.height });
      canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
      return new Promise<Blob>((ok, no) => canvas.toBlob((blob) => (blob ? ok(blob) : no(new Error("empty image"))), "image/png"));
    })();
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
    notify("Image copied");
  } catch (error) { notify("Could not copy it: " + reason(error)); }
}

/** Adds one image, once: Eagle would keep a second copy. Throws when Eagle did not take it. */
async function deliver(item: HistoryItem): Promise<void> {
  const meta = state.metas[runIdOf(item.jobId)], known = modelById(meta?.model ?? item.model);
  const model = meta || known.id === item.model ? known.name : item.model;
  const prompt = meta ? readable(meta.template, meta.refs) : item.prompt ?? "";
  const gig = state.gigs.find((g) => g.id === (item.folderId ?? meta?.gigId))?.name;
  const facts = meta ? [model, meta.ratio, meta.resolution, ...(known.efforts.length ? [meta.effort] : []), ...(meta.price === null ? [] : [usd(meta.price / meta.count)])] : [model];
  set({ inEagle: [...state.inEagle, item.historyId] });
  try { await addToEagle(item, prompt.slice(0, 100), [model, ...(gig ? [gig] : [])], prompt + "\n\n" + facts.join(" · ")); } catch (error) { set({ inEagle: state.inEagle.filter((id) => id !== item.historyId) }); throw error; }
}

export async function sendToEagle(item: HistoryItem): Promise<void> {
  if (state.inEagle.includes(item.historyId)) { notify("Already in Eagle"); return; }
  try { await deliver(item); notify("Sent to Eagle"); } catch (error) { notify(reason(error)); }
}

const EAGLE_RETRY_MS = 30_000;
const refused = new Set<string>(); // Eagle said no to these; asking again will not help
let eagleTimer: ReturnType<typeof setTimeout> | undefined, eagleBusy = false, eagleAgain = false, saidEagleWaits = false;

export function setAutoEagle(on: boolean): void {
  set({ eagleSince: on ? new Date().toISOString() : null });
  saidEagleWaits = false;
}

/** Images made here since the switch went on that Eagle does not have yet, oldest first. */
async function dueForEagle(since: string): Promise<HistoryItem[]> {
  const due: HistoryItem[] = [];
  let cursor: string | null = null;
  do {
    const page = await client.history.list({ kind: "image", sinceMs: new Date(since).getTime(), limit: PAGE, ...(cursor ? { cursor } : {}) });
    due.push(...page.items.filter((item) => state.metas[runIdOf(item.jobId)] && !state.inEagle.includes(item.historyId) && !refused.has(item.historyId) && !deleting.has(item.historyId)));
    cursor = page.nextCursor;
  } while (cursor);
  return due.reverse();
}

/** Runs after every finished image and at the start, so images made while Eagle or this window was closed still arrive. */
export async function syncEagle(): Promise<void> {
  if (eagleBusy) { eagleAgain = true; return; }
  if (!state.eagleSince) return;
  eagleBusy = true;
  clearTimeout(eagleTimer);
  try {
    for (let due = await dueForEagle(state.eagleSince); due.length && state.eagleSince; due = await dueForEagle(state.eagleSince)) {
      for (const item of due) {
        if (!state.eagleSince) break;
        try { await deliver(item); saidEagleWaits = false; } catch (error) {
          if (!(error instanceof LocalError) || error.status === 503) throw error;
          refused.add(item.historyId);
          notify(error.message);
        }
      }
    }
  } catch {
    if (!saidEagleWaits) notify("Eagle isn't open. New images will be sent when it is.");
    saidEagleWaits = true;
    eagleTimer = setTimeout(() => void syncEagle(), EAGLE_RETRY_MS);
  } finally { eagleBusy = false; }
  // An image that finished during the last look would otherwise wait for the next run.
  if (eagleAgain && !saidEagleWaits) { eagleAgain = false; void syncEagle(); }
}

/* ---------- gigs, filters, settings ---------- */
/** What each gig showed when it was left, so going back does not start from the top. Kept until the page closes. */
const views = new Map<string, { items: HistoryItem[]; cursor: string | null; y: number }>();
const TABS = 3;

export function setFilter(patch: Partial<Pick<State, "query" | "starredOnly" | "until">>): void { set({ ...patch, items: [], cursor: null }); window.scrollTo(0, 0); void refresh(); }

export function openGig(gigId: string | null): void {
  if (gigId === state.gigId) return;
  const plain = !state.query && !state.starredOnly && !state.until;
  if (plain) views.set(here(), { items: state.items, cursor: state.cursor, y: window.scrollY });
  drafts[here()] = state.draft;
  save("drafts", drafts);
  const draft = draftOf(gigId ?? ALL), view = plain ? views.get(gigId ?? ALL) : undefined;
  const tabs = gigId && !state.tabs.includes(gigId) ? [...state.tabs, gigId].slice(-TABS) : state.tabs;
  set({ gigId, draft, tabs, items: view?.items ?? [], cursor: view?.cursor ?? null });
  requestAnimationFrame(() => window.scrollTo(0, view?.y ?? 0));
  void refresh(view !== undefined);
}

export async function createGig(name: string): Promise<void> {
  try {
    const gig = await client.folders.create(name.trim());
    set({ gigs: [...state.gigs, gig].sort((a, b) => a.name.localeCompare(b.name)) });
    drafts[gig.id] = state.draft; // what is being written comes along
    openGig(gig.id);
  } catch (error) { notify("Could not create the gig: " + reason(error)); }
}

export async function moveRun(run: Run, gigId: string | null): Promise<void> {
  const ids = new Set(run.items.map((item) => item.historyId));
  try { await Promise.all(run.items.map((item) => client.folders.file(item, gigId))); } catch (error) { notify("Could not move it: " + reason(error)); return; }
  views.clear();
  const items = state.items.map((item) => (ids.has(item.historyId) ? { ...item, folderId: gigId } : item));
  const meta = state.metas[run.runId];
  set({ items: state.gigId && state.gigId !== gigId ? items.filter((item) => !ids.has(item.historyId)) : items, ...(meta ? { metas: { ...state.metas, [run.runId]: { ...meta, gigId } } } : {}) });
  notify(gigId ? "Moved to " + (state.gigs.find((gig) => gig.id === gigId)?.name ?? "the gig") : "Taken out of its gig");
}
export const editLook = (patch: Partial<View>): void => set({ look: { ...state.look, ...patch } });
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
    const known = (id: string) => gigs.some((gig) => gig.id === id);
    set({ gigs, tabs: state.tabs.filter(known) });
    if (state.gigId && !known(state.gigId)) openGig(null);
  }, () => undefined);
  void refresh().then(syncJobs).then(nameOldRuns).then(syncEagle);
  void client.events.follow({
    onEvent: (event) => onJob(event.job),
    onGap: () => void syncJobs(),
    onStatus: (status) => {
      if (status === "open" && state.offline) { set({ offline: false }); void checkKey(); void refresh().then(syncJobs); }
      if (status === "reconnecting") set({ offline: true });
    },
  });
}
