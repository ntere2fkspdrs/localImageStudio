/**
 * Preload for tests (node --import): answers every call to fal inside the server process, so the real
 * server runs with no key and no spend. Requests are appended to FAL_LOG. A prompt with [fail] fails, [one fails]
 * fails once, [broke] is refused for an empty balance. Eagle is pretended too, and logged next to FAL_LOG.
 */
import { appendFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import sharp from "sharp";

const real = globalThis.fetch, jobs = new Map(), SLOW = Number(process.env.FAL_DELAY_MS ?? 1500);
// An address instead of a name: the server looks names up before it downloads, and tests have no DNS.
const FILES = "8.8.8.8";
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const HUES = [[238, 108, 77], [86, 164, 156], [244, 190, 79], [92, 107, 192], [171, 130, 190], [120, 150, 110]];

async function picture(seed, width, height) {
  const [a, b] = [HUES[seed % 6], HUES[(seed * 5 + 2) % 6]].map((c) => `rgb(${c})`), x = (seed * 37) % 60 + 20;
  return sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 100 ${100 * height / width}" preserveAspectRatio="none"><defs><linearGradient id="g" x2="0" y2="1"><stop stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="100" height="200" fill="url(#g)"/><circle cx="${x}" cy="18" r="8" fill="#fff" opacity=".7"/><path d="M0 ${70 * height / width} Q${x} ${35 * height / width} 100 ${75 * height / width} V200 H0Z" fill="#14161c" opacity=".45"/><path d="M0 ${88 * height / width} Q${100 - x} ${55 * height / width} 100 ${85 * height / width} V200 H0Z" fill="#14161c" opacity=".6"/></svg>`)).png().toBuffer();
}

let seed = 0, flaked = false;
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url), method = init.method ?? "GET";
  if (url.hostname === FILES) { const [, s, w, h] = url.pathname.split("/"); return new Response(await picture(Number(s), Number(w), Number.parseInt(h)), { headers: { "content-type": "image/png" } }); }
  if (url.port === "41595") { if (existsSync(join(dirname(process.env.FAL_LOG), "eagle-closed"))) throw new TypeError("fetch failed"); appendFileSync(join(dirname(process.env.FAL_LOG), "eagle.log"), init.body + "\n"); return json({ status: "success", data: "M1" }); }
  if (url.hostname === "api.fal.ai") return json({ prices: [] });
  if (url.hostname !== "queue.fal.run") return /^(127\.0\.0\.1|localhost|\[::1\])$/.test(url.hostname) ? real(input, init) : Promise.reject(new TypeError("blocked in tests: " + url.hostname));
  if (method === "POST") {
    const lifetime = new Headers(init.headers).get("x-fal-object-lifecycle-preference");
    const body = JSON.parse(init.body), id = "job" + (jobs.size + 1);
    appendFileSync(process.env.FAL_LOG, JSON.stringify({ endpoint: url.pathname.slice(1), lifetime, ...body, ...(body.image_urls ? { image_urls: body.image_urls.map((u) => u.slice(0, 22)) } : {}) }) + "\n");
    if (/\[broke\]/.test(body.prompt)) return json({ detail: "User is locked. Reason: Exhausted balance. Top up your balance at fal.ai/dashboard/billing." }, 403);
    jobs.set(id, { body, at: Date.now(), fails: /\[fail\]/.test(body.prompt) || (/\[one fails\]/.test(body.prompt) && !flaked && (flaked = true)) });
    const base = `https://queue.fal.run/x/y/requests/${id}`;
    return json({ request_id: id, status_url: base + "/status", response_url: base, cancel_url: base + "/cancel" });
  }
  const id = /requests\/(job\d+)/.exec(url.pathname)?.[1], job = jobs.get(id);
  if (!job) return json({ detail: "not found" }, 404);
  if (url.pathname.endsWith("/status")) return json({ status: Date.now() - job.at > SLOW ? "COMPLETED" : "IN_PROGRESS" });
  if (job.fails) return json({ detail: [{ msg: "The content could not be processed because it was flagged", type: "content_policy_violation" }] }, 422);
  const { width, height } = job.body.image_size;
  return json({ images: Array.from({ length: job.body.num_images ?? 1 }, () => ({ url: `https://${FILES}/${(seed += 1)}/${width}/${height}.png`, content_type: "image/png", width, height })) });
};
