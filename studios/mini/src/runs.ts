/**
 * One click on Generate is one run, sent as one or more requests ("jobs"). Each image then shows up as soon as it is
 * ready, and one failure leaves the rest alone. A job's id is the run's id plus its place: "<run id>.0", "<run id>.1".
 */
import type { HistoryItem, Job } from "@ima2/studio-kit";
import { modelById } from "./models.ts";
import { readable } from "./prompt.ts";
import type { Draft, Run, RunMeta } from "./core.ts";

const PART = /^([0-9a-f-]{36})\.(\d+)$/;
export const runIdOf = (jobId: string): string => PART.exec(jobId)?.[1] ?? jobId;
const placeOf = (jobId: string): number => Number(PART.exec(jobId)?.[2] ?? 0);

/**
 * Images per request. Seedream charges per image however they are asked for. GPT Image also charges for reading the
 * references, so a run with references stays in one request instead of paying for them again for every image.
 */
export const perRequest = (draft: Draft): number => (modelById(draft.model).efforts.length && draft.refs.length ? draft.count : 1);
export const jobIds = (runId: string, draft: Draft): string[] => Array.from({ length: draft.count / perRequest(draft) }, (_, i) => `${runId}.${i}`);

/** Runs with a similar wait share this key; see expected(). */
export const waitKey = (draft: Draft): string => [draft.model, draft.resolution, modelById(draft.model).efforts.length ? draft.effort : "", draft.refs.length ? "refs" : "", perRequest(draft)].join("|");

/** The middle of the last waits in seconds, or null before the first one. */
export function expected(waits: readonly number[] | undefined): number | null {
  if (!waits?.length) return null;
  return [...waits].sort((a, b) => a - b)[Math.floor(waits.length / 2)]!;
}

interface Source { items: readonly HistoryItem[]; jobs: Readonly<Record<string, Job>>; metas: Readonly<Record<string, RunMeta>>; gigId: string | null; query: string; starredOnly: boolean; until: string | null }

/** Groups saved files and live jobs into runs, newest first. */
export function runsOf(s: Source): Run[] {
  const runs = new Map<string, Run>();
  const open = (jobId: string, from: Pick<Run, "createdAt" | "prompt" | "model">): Run => {
    const id = runIdOf(jobId), meta = s.metas[id];
    let run = runs.get(id);
    if (!run) { run = { ...from, model: meta?.model ?? from.model, runId: id, createdAt: meta?.createdAt ?? from.createdAt, items: [], active: [], failed: [], ...(meta ? { meta } : {}) }; runs.set(id, run); }
    return run;
  };
  for (const item of s.items) open(item.jobId, { createdAt: item.createdAt, prompt: item.prompt ?? "", model: item.model }).items.push(item);
  const saved = new Set(s.items.map((item) => item.jobId));
  for (const job of s.query || s.starredOnly ? [] : Object.values(s.jobs)) {
    if (saved.has(job.jobId) || (s.gigId && s.metas[runIdOf(job.jobId)]?.gigId !== s.gigId)) continue;
    const run = open(job.jobId, { createdAt: job.createdAt, prompt: "prompt" in job.request ? job.request.prompt ?? "" : "", model: job.target });
    (job.status === "failed" || job.status === "canceled" ? run.failed : run.active).push(job);
  }
  for (const run of runs.values()) {
    run.items.sort((a, b) => placeOf(a.jobId) - placeOf(b.jobId) || a.historyId.localeCompare(b.historyId));
    run.active.sort((a, b) => placeOf(a.jobId) - placeOf(b.jobId));
  }
  return [...runs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Everything a run shows in the grid, each in its own place, so nothing jumps when an image lands. */
export function cells(run: Run): Array<{ item: HistoryItem } | { job: Job; key: string }> {
  const waiting = run.active.flatMap((job) => Array.from({ length: run.meta?.each ?? run.meta?.count ?? 1 }, (_, i) => ({ place: placeOf(job.jobId), cell: { job, key: job.jobId + "-" + i } })));
  return [...run.items.map((item) => ({ place: placeOf(item.jobId), cell: { item } })), ...waiting].sort((a, b) => a.place - b.place).map(({ cell }) => cell);
}

/** This calendar month's runs made here, at the prices in models.ts. unpriced counts images billed by usage. */
export function monthSpend(metas: Readonly<Record<string, RunMeta>>, now = new Date()): { usd: number; unpriced: number } {
  let usd = 0, unpriced = 0;
  for (const meta of Object.values(metas)) {
    const at = new Date(meta.createdAt);
    if (!meta.made || at.getMonth() !== now.getMonth() || at.getFullYear() !== now.getFullYear()) continue;
    if (meta.price === null) unpriced += meta.made;
    else usd += (meta.price / meta.count) * meta.made;
  }
  return { usd: Math.round(usd * 10_000) / 10_000, unpriced };
}

export const outOfCredit = (message: string | undefined): boolean => /exhausted balance|user is locked/i.test(message ?? "");

/** The prompt with its tags by name, for the server to keep: what fal got says "Figure 1" instead. */
export const writtenPrompt = (meta: RunMeta): { id: string; text: string } => ({ id: meta.jobId, text: readable(meta.template, meta.refs) });
export const hasTags = (meta: RunMeta): boolean => meta.refs.length > 0 && readable(meta.template, meta.refs) !== meta.template.trim();
