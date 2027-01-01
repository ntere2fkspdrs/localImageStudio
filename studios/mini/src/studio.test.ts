import test from "node:test";
import assert from "node:assert/strict";
import { MODELS, RATIOS, RESOLUTIONS, modelById, runPrice, sizeFor, usd } from "./models.ts";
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
