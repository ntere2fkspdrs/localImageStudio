import test from "node:test";
import assert from "node:assert/strict";
import { MODELS, RATIOS, RESOLUTIONS, modelById, runPrice, sizeFor, usd } from "./models.ts";
import { cells, expected, jobIds, monthSpend, perRequest, runIdOf, runsOf } from "./runs.ts";
import type { Draft, RunMeta } from "./core.ts";
import { brokenTags, cleanName, compile, nextName, parse, readable } from "./prompt.ts";

test("every size fits both models' limits", () => {
  for (const ratio of RATIOS) for (const resolution of RESOLUTIONS) {
    const { width, height } = sizeFor(ratio, resolution);
    const px = width * height, label = `${ratio} ${resolution} ${width}x${height}`;
    assert.equal(width % 16 + height % 16, 0, label);
    assert.ok(px >= 921_600 && px <= 8_294_400, label);
    assert.ok(Math.max(width, height) <= 3840 && Math.max(width / height, height / width) <= 3, label);
    const [w, h] = ratio.split(":").map(Number) as [number, number];
    assert.ok(Math.abs(width / height / (w / h) - 1) < 0.03, label);
  }
});

test("sizes land in the price tier their name promises", () => {
  const seedream = MODELS[0]!;
  for (const ratio of RATIOS) {
    assert.equal(runPrice(seedream, ratio, "1K", 1, 0), 0.03, ratio);
    assert.equal(runPrice(seedream, ratio, "1.5K", 1, 0), 0.03, ratio);
    assert.equal(runPrice(seedream, ratio, "2K", 1, 0), 0.0525, ratio);
  }
  assert.equal(runPrice(seedream, "16:9", "4K", 1, 0), 0.1185);
  assert.equal(runPrice(seedream, "16:9", "1.5K", 4, 2), 0.216);
  assert.equal(runPrice(modelById("openai/gpt-image-2.6-sunburst"), "1:1", "1K", 1, 0), null);
});

test("money is printed without losing cents", () => {
  assert.equal(usd(0.12), "$0.12");
  assert.equal(usd(0.0525), "$0.0525");
  assert.equal(usd(0.216), "$0.216");
  assert.equal(usd(1), "$1.00");
});

test("tags follow the order images are sent in", () => {
  const refs = [{ id: "b", name: "jacket" }, { id: "a", name: "skater" }];
  const template = "Put @[b] on @[a], then @[b] again";
  assert.equal(compile(template, refs, "Figure"), "Put Figure 1 on Figure 2, then Figure 1 again");
  assert.equal(compile(template, [...refs].reverse(), "image"), "Put image 2 on image 1, then image 2 again");
  assert.equal(readable(template, refs), "Put @jacket on @skater, then @jacket again");
  assert.deepEqual(brokenTags(template, [refs[0]!]), ["a"]);
  assert.deepEqual(parse("x @[a]"), [{ text: "x " }, { refId: "a" }]);
});

test("names stay short, safe and unique", () => {
  assert.equal(cleanName(" @Red jacket! ", []), "Red-jacket");
  assert.equal(cleanName("jacket", ["jacket"]), "jacket2");
  assert.equal(nextName(["image1", "image3"]), "image2");
});

const ID = "11111111-2222-4333-8444-555555555555";
const draft: Draft = { template: "x", refs: [], model: MODELS[0]!.id, ratio: "1:1", resolution: "1K", effort: "low", count: 4 };
const ref = { id: "a", name: "a", path: "a", url: "a" };

test("images are asked for one by one unless that would bill the references again", () => {
  assert.deepEqual(jobIds(ID, draft), [0, 1, 2, 3].map((n) => `${ID}.${n}`));
  assert.equal(perRequest({ ...draft, refs: [ref] }), 1);
  const gpt = { ...draft, model: MODELS[1]!.id };
  assert.equal(perRequest(gpt), 1);
  assert.deepEqual(jobIds(ID, { ...gpt, refs: [ref] }), [`${ID}.0`]);
  assert.equal(runIdOf(`${ID}.3`), ID);
  assert.equal(runIdOf("req_12.5"), "req_12.5");
});

test("images of one run keep their places while others are still being made", () => {
  const meta: RunMeta = { ...draft, jobId: ID, createdAt: "2027-01-01T00:00:00Z", price: 0.12, gigId: null, each: 1 };
  const item = (n: number) => ({ historyId: "f" + n, jobId: `${ID}.${n}`, createdAt: `2027-01-01T00:00:0${9 - n}Z`, model: draft.model }) as never;
  const job = (n: number, status: string) => [`${ID}.${n}`, { jobId: `${ID}.${n}`, status, createdAt: meta.createdAt, target: draft.model, request: {} }];
  const [run, ...rest] = runsOf({ items: [item(2), item(0)], jobs: Object.fromEntries([job(1, "running"), job(3, "failed")]) as never, metas: { [ID]: meta }, gigId: null, query: "", starredOnly: false, until: null });
  assert.equal(rest.length, 0);
  assert.deepEqual(cells(run!).map((c) => ("item" in c ? c.item.historyId : "waiting")), ["f0", "waiting", "f2"]);
  assert.equal(run!.failed.length, 1);
});

test("the month's total counts only images that were made", () => {
  const meta = (more: Partial<RunMeta>): RunMeta => ({ ...draft, jobId: ID, createdAt: "2027-01-10T12:00:00Z", price: 0.12, gigId: null, ...more });
  const metas = { a: meta({ made: 3 }), b: meta({}), c: meta({ made: 4, createdAt: "2026-12-10T12:00:00Z" }), d: meta({ made: 2, price: null }) };
  assert.deepEqual(monthSpend(metas, new Date("2027-01-20T12:00:00Z")), { usd: 0.09, unpriced: 2 });
  assert.equal(expected([]), null);
  assert.equal(expected([30, 10, 20]), 20);
});
