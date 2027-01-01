/** The studio's state, how it is kept in this browser, and the messages on screen. What changes it is in store.ts. */
import { useSyncExternalStore } from "react";
import { createStudioClient, type Folder, type HistoryItem, type Job } from "@ima2/studio-kit";
import { MODELS, type Ratio, type Resolution } from "./models.ts";
import type { PromptRef } from "./prompt.ts";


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
export interface RunMeta extends Draft {
  /** The run's id. */
  jobId: string;
  createdAt: string;
  price: number | null;
  gigId: string | null;
  /** Images per request; absent on runs from before requests were split. */
  each?: number;
  /** Images that were really made. */
  made?: number;
  /** The server has the prompt with its tags by name. */
  named?: boolean;
}

export interface Run {
  runId: string;
  createdAt: string;
  items: HistoryItem[];
  active: Job[];
  failed: Job[];
  prompt: string;
  model: string;
  meta?: RunMeta;
}

/** How results are shown: runs with their prompt beside them, or images only. */
export interface View { layout: "runs" | "grid"; columns: number; square: boolean }
export const VIEW: View = { layout: "runs", columns: 2, square: false };

export interface Settings { confirmAbove: number; theme: "system" | "light" | "dark"; skipUnknownPrice: boolean }
export interface Notice { id: number; text: string; undo?: () => void }

export interface State {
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
  look: View;
  /** Show only what was made up to the end of this day (YYYY-MM-DD). */
  until: string | null;
  /** Gigs shown as tabs, in the order they were first opened. */
  tabs: string[];
  /** The last waits in seconds, by kind of run. */
  waits: Record<string, number[]>;
  noCredit: boolean;
  /** Images already sent to Eagle. */
  inEagle: string[];
  /** Send every image made after this moment to Eagle; null when that is off. */
  eagleSince: string | null;
}

const DRAFT: Draft = { template: "", refs: [], model: MODELS[0]!.id, ratio: "16:9", resolution: "1.5K", effort: "medium", count: 4 };
const SETTINGS: Settings = { confirmAbove: 1, theme: "system", skipUnknownPrice: false };

export function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem("mini." + key);
    if (raw === null) return fallback;
    const value = JSON.parse(raw) as T;
    return fallback && typeof fallback === "object" && !Array.isArray(fallback) ? { ...fallback, ...value } : value;
  } catch { return fallback; }
}
export function save(key: string, value: unknown): void {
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

export let state: State = {
  ready: false, offline: false, keyReady: null, draft: load("draft", DRAFT), panelOpen: load("panelOpen", true), settings: load("settings", SETTINGS),
  gigs: [], gigId: load<string | null>("gigId", null), query: "", starredOnly: false, items: [], cursor: null, loading: true,
  jobs: {}, metas: load("runs", {}), dismissed: load<string[]>("dismissed", []), uploading: 0, notices: [], viewing: null, look: load("look", VIEW),
  until: null, tabs: load<string[]>("tabs", []), waits: load("waits", {}), noCredit: load("noCredit", false), inEagle: load<string[]>("inEagle", []), eagleSince: load<string | null>("eagleSince", null),
};
const listeners = new Set<() => void>();

export function set(patch: Partial<State>): void {
  state = { ...state, ...patch };
  if ("draft" in patch) save("draft", state.draft);
  if ("panelOpen" in patch) save("panelOpen", state.panelOpen);
  if ("settings" in patch) save("settings", state.settings);
  if ("gigId" in patch) save("gigId", state.gigId);
  if ("look" in patch) save("look", state.look);
  if ("tabs" in patch) save("tabs", state.tabs);
  if ("waits" in patch) save("waits", state.waits);
  if ("noCredit" in patch) save("noCredit", state.noCredit);
  if ("inEagle" in patch) save("inEagle", state.inEagle.slice(-5000));
  if ("eagleSince" in patch) save("eagleSince", state.eagleSince);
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
export const UNDO_MS = 8000;
let noticeId = 0;
export function notify(text: string, undo?: () => void): void {
  const id = (noticeId += 1);
  set({ notices: [...state.notices.filter((n) => n.text !== text || n.undo), { id, text, ...(undo ? { undo } : {}) }].slice(-3) });
  setTimeout(() => clearNotice(id), undo ? UNDO_MS : 5000);
}
export const clearNotice = (id: number): void => { if (state.notices.some((n) => n.id === id)) set({ notices: state.notices.filter((n) => n.id !== id) }); };
export const reason = (error: unknown): string => (error instanceof Error && error.message ? error.message : "Something went wrong");
