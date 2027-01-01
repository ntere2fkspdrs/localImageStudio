/** Prompts are stored with reference tags as @[refId]; people see chips, models see "Figure 1" or "image 1". */
export interface PromptRef { id: string; name: string }

const TAG = /@\[([\w-]+)\]/g;

export type Part = { text: string } | { refId: string };

export function parse(template: string): Part[] {
  const parts: Part[] = [];
  let at = 0;
  for (const match of template.matchAll(TAG)) {
    if (match.index > at) parts.push({ text: template.slice(at, match.index) });
    parts.push({ refId: match[1]! });
    at = match.index + match[0].length;
  }
  if (at < template.length) parts.push({ text: template.slice(at) });
  return parts;
}

export const tag = (refId: string): string => `@[${refId}]`;

/** What the model receives: each tag becomes its word and the image's position in the order sent. */
export function compile(template: string, refs: readonly PromptRef[], word: string): string {
  return template.replace(TAG, (_all, id: string) => {
    const index = refs.findIndex((ref) => ref.id === id);
    return index < 0 ? "" : `${word} ${index + 1}`;
  }).trim();
}

/** The prompt as plain words, for the minimised bar and search results. */
export function readable(template: string, refs: readonly PromptRef[]): string {
  return template.replace(TAG, (_all, id: string) => "@" + (refs.find((ref) => ref.id === id)?.name ?? "missing")).trim();
}

export function brokenTags(template: string, refs: readonly PromptRef[]): string[] {
  return [...template.matchAll(TAG)].map((m) => m[1]!).filter((id) => !refs.some((ref) => ref.id === id));
}

/** A name safe to show after @: no spaces or brackets, unique among the others. */
export function cleanName(raw: string, taken: readonly string[]): string {
  const base = raw.trim().replace(/^@/, "").replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 24) || "image";
  if (!taken.includes(base)) return base;
  for (let n = 2; ; n += 1) if (!taken.includes(base + n)) return base + n;
}

export function nextName(taken: readonly string[]): string {
  for (let n = 1; ; n += 1) if (!taken.includes("image" + n)) return "image" + n;
}
