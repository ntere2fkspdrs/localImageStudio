/** Calls to routes/miniStudio.ts: the copy folder and Eagle. Separate from the kit, which only covers what every studio shares. */
import type { HistoryItem } from "@ima2/studio-kit";

export interface LocalSettings { saveDir: string | null; saveError: string | null; onlyDir: string | null; generatedDir: string }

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
/** Stores prompts as they were written, tags by name, so search finds them. */
export const rememberPrompts = (prompts: { id: string; text: string }[]): Promise<unknown> => ask("POST", "prompts", { prompts });
export const addToEagle = (item: HistoryItem, name: string, tags: string[], annotation: string): Promise<unknown> =>
  ask("POST", "eagle", { filename: item.historyId, name, tags, annotation });

interface Shell { chooseFolder?: () => Promise<string | null>; pickImages?: () => Promise<{ name: string; type: string; data: Uint8Array<ArrayBuffer> }[] | null> }
const shell = (window as { ima2Desktop?: Shell }).ima2Desktop;

/** The system folder dialog. Only there inside the Mac app. */
export const chooseFolder = shell?.chooseFolder;

/** The sandboxed Mac app cannot read your files, so the launcher shows the dialog and passes on what you pick. Null anywhere else. */
export async function pickImages(): Promise<File[] | null> {
  const picked = await shell?.pickImages?.();
  return picked ? picked.map(({ name, type, data }) => new File([data], name, { type })) : null;
}
