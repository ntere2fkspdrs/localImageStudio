/** Calls to routes/miniStudio.ts: the copy folder and Eagle. Separate from the kit, which only covers what every studio shares. */
import type { HistoryItem } from "@ima2/studio-kit";

export interface LocalSettings { saveDir: string | null; saveError: string | null; generatedDir: string }

/** status says what kind of refusal it was: 503 is Eagle not running, 502 is Eagle saying no. */
export class LocalError extends Error {
  status: number;
  constructor(message: string, status: number) { super(message); this.status = status; }
}

async function ask<T>(method: string, path: string, body?: unknown): Promise<T> {
  const answer = await fetch("/api/mini/" + path, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
  const data = (await answer.json().catch(() => ({}))) as T & { error?: string };
  if (!answer.ok) throw new LocalError(data.error ?? "The image server refused", answer.status);
  return data;
}

export const localSettings = (): Promise<LocalSettings> => ask("GET", "settings");
export const setSaveDir = (saveDir: string | null): Promise<{ saveDir: string | null }> => ask("PUT", "settings", { saveDir });
export const addToEagle = (item: HistoryItem, name: string, tags: string[], annotation: string): Promise<unknown> =>
  ask("POST", "eagle", { filename: item.historyId, name, tags, annotation });

/** The system folder dialog. Only there inside the Mac app. */
export const chooseFolder = (window as { ima2Desktop?: { chooseFolder?: () => Promise<string | null> } }).ima2Desktop?.chooseFolder;
