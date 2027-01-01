/**
 * The two models this studio offers, both through fal. fal takes an exact pixel size for them, which the
 * engine's catalog does not describe, so size, limits and price live here. Figures were read from
 * fal.ai/models/<endpoint>/llms.txt on 31 December 2026.
 */
export type Ratio = "1:1" | "4:3" | "3:4" | "3:2" | "2:3" | "16:9" | "9:16" | "21:9";
export type Resolution = "1K" | "1.5K" | "2K" | "4K";

export const RATIOS: readonly Ratio[] = ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16", "21:9"];
export const RESOLUTIONS: readonly Resolution[] = ["1K", "1.5K", "2K", "4K"];

const PIXELS: Record<Resolution, number> = { "1K": 1024 ** 2, "1.5K": 1536 ** 2, "2K": 2048 ** 2, "4K": 3840 * 2160 };
const LONGEST_EDGE = 3840;

export interface StudioModel {
  id: string;
  name: string;
  blurb: string;
  priceHint: string;
  /** Effort levels; empty when the model has none. */
  efforts: readonly string[];
  defaultEffort?: string;
  maxCount: number;
  maxRefs: number;
  /** How the prompt names an attached image: "Figure 1" or "image 1". */
  refWord: string;
  /** USD for one image, or null when the provider bills by usage. */
  price: (pixels: number, refs: number) => number | null;
}

export const MODELS: readonly StudioModel[] = [
  {
    id: "bytedance/seedream-5.5", name: "Seedream 5.5", blurb: "Fast, low cost, strong with reference images.", priceHint: "from $0.03",
    efforts: [], maxCount: 6, maxRefs: 10, refWord: "Figure",
    price: (pixels, refs) => (pixels <= 2_601_123 ? 0.03 : pixels <= 4_624_220 ? 0.0525 : 0.1185) + refs * 0.012,
  },
  {
    id: "openai/gpt-image-2.6-sunburst", name: "GPT Image 2.6", blurb: "Fine detail and accurate text. Cost depends on effort.", priceHint: "varies",
    efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "medium", maxCount: 6, maxRefs: 16, refWord: "image",
    price: () => null,
  },
];

export const modelById = (id: string): StudioModel => MODELS.find((m) => m.id === id) ?? MODELS[0]!;

/** Width and height in multiples of 16 that stay inside the tier's pixel budget and both models' limits. */
export function sizeFor(ratio: Ratio, resolution: Resolution): { width: number; height: number } {
  const [w, h] = ratio.split(":").map(Number) as [number, number];
  const scale = Math.min(Math.sqrt(PIXELS[resolution] / (w * h)), LONGEST_EDGE / Math.max(w, h));
  const snap = (n: number) => Math.floor((n * scale + 1e-6) / 16) * 16;
  return { width: snap(w), height: snap(h) };
}

export function runPrice(model: StudioModel, ratio: Ratio, resolution: Resolution, count: number, refs: number): number | null {
  const { width, height } = sizeFor(ratio, resolution);
  const each = model.price(width * height, refs);
  return each === null ? null : Math.round(each * count * 10_000) / 10_000;
}

export const usd = (value: number): string => "$" + (Number.isInteger(Math.round(value * 10_000) / 100) ? value.toFixed(2) : value.toFixed(4).replace(/0$/, ""));
