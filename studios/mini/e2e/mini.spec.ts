import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";

const LOG = join(process.env.MINI_TEST_DIR!, "fal.log");
const sent = (): Record<string, unknown>[] => (existsSync(LOG) ? readFileSync(LOG, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []);
const eagle = (): Record<string, unknown>[] => { const log = join(process.env.MINI_TEST_DIR!, "eagle.log"); return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []; };
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEklEQVQImWPY6mG11cOKAUIBACP+BN2wdi/7AAAAAElFTkSuQmCC", "base64");

const prompt = (page: Page) => page.getByRole("textbox", { name: "Prompt", exact: true });
const go = (page: Page) => page.getByRole("button", { name: "Generate", exact: true });
const run = (page: Page, text: string) => page.getByRole("article").filter({ hasText: text });
async function open(page: Page) { await page.goto("/studio/mini/"); await expect(prompt(page)).toBeVisible(); }
async function write(page: Page, text: string) { await prompt(page).click(); await page.keyboard.press("ControlOrMeta+a"); await page.keyboard.press("Delete"); await page.keyboard.type(text); }

test("opens as the default screen and generates straight away", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/studio\/mini/);
  await expect(prompt(page)).toBeFocused();
  await page.keyboard.type("A lighthouse at dawn");
  await expect(page.getByText("$0.12")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(page.getByLabel("Generating")).toHaveCount(4);
  await expect(run(page, "lighthouse").getByRole("button", { name: "View image" })).toHaveCount(4, { timeout: 20_000 });
  const request = sent().at(-1)!;
  expect(request).toMatchObject({ endpoint: "bytedance/seedream/v5.5/text-to-image", prompt: "A lighthouse at dawn", num_images: 1 });
  // One request per image, and fal is told to drop its public copies after an hour.
  expect(sent().filter((r) => r.prompt === "A lighthouse at dawn")).toHaveLength(4);
  expect(request.lifetime).toBe('{"expiration_duration_seconds":3600}');
  const { width, height } = request.image_size as { width: number; height: number };
  expect(Math.abs(width / height - 16 / 9)).toBeLessThan(0.03);
  expect(width * height).toBeLessThanOrEqual(2_601_123);
  expect(await run(page, "lighthouse").locator(".tile img").first().evaluate((img: HTMLImageElement) => img.decode().then(() => img.naturalWidth))).toBe(width);
  await expect(prompt(page)).toBeVisible();
});

test("in the Mac app the top bar leaves room for the window buttons", async ({ page }) => {
  await page.addInitScript(() => { Object.assign(window, { ima2Desktop: { platform: "darwin" } }); });
  await open(page);
  expect((await page.getByRole("tab", { name: "All images" }).boundingBox())!.x).toBeGreaterThanOrEqual(74);
});

test("the panel minimises and never loses the draft", async ({ page }) => {
  await open(page);
  await write(page, "Half-written idea");
  await page.keyboard.press("Escape");
  const bar = page.getByRole("button", { name: "Open the generation panel" });
  await expect(bar).toContainText("Half-written idea");
  expect((await bar.boundingBox())!.height).toBeLessThanOrEqual(44);
  await page.reload();
  await expect(bar).toContainText("Half-written idea");
  await page.keyboard.press("/");
  await expect(prompt(page)).toBeFocused();
  await expect(prompt(page)).toHaveText("Half-written idea");
  await page.mouse.move(400, 300);
  await page.mouse.wheel(0, 200);
  await expect(bar).toBeVisible();
  await bar.click();
  await page.getByRole("button", { name: "Minimise" }).click();
  // The last image can always be scrolled clear of the minimised bar.
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const last = (await page.locator(".run").last().boundingBox())!, at = (await bar.boundingBox())!;
  expect(last.y + last.height).toBeLessThanOrEqual(at.y);
});

test("references: tag, rename, send in order, reuse, restart", async ({ page }) => {
  await open(page);
  await page.locator("input[type=file]").setInputFiles([{ name: "coat.png", mimeType: "image/png", buffer: PNG }, { name: "person.png", mimeType: "image/png", buffer: Buffer.concat([PNG, Buffer.from([0])]) }]);
  await expect(page.locator(".ref")).toHaveCount(2);
  await page.getByRole("textbox", { name: "Name of image1" }).fill("jacket");
  await page.keyboard.press("Enter");
  await write(page, "Put @im");
  await expect(page.getByRole("option")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await page.keyboard.type("in the @");
  await expect(page.getByRole("option")).toHaveCount(2);
  await page.keyboard.press("Enter");
  await page.keyboard.type("outside");
  await expect(prompt(page)).toHaveText("Put @image2 in the @jacket outside");
  await expect(page.getByText("$0.216")).toBeVisible();
  await go(page).click();
  await expect(run(page, "@jacket").getByRole("button", { name: "View image" })).toHaveCount(4, { timeout: 20_000 });
  const request = sent().at(-1)!;
  expect(request).toMatchObject({ endpoint: "bytedance/seedream/v5.5/edit", prompt: "Put Figure 2 in the Figure 1 outside" });
  expect(request.image_urls).toHaveLength(2);

  await page.reload();
  await expect(page.locator(".ref")).toHaveCount(2);
  await page.locator(".ref").first().hover();
  await page.getByRole("button", { name: "Remove jacket" }).click();
  await expect(page.locator(".chip.broken")).toHaveCount(1);
  const before = sent().length;
  // Playwright will not click an aria-disabled button on its own; a person can, and is told why nothing ran.
  await expect(go(page)).toBeDisabled();
  await go(page).click({ force: true });
  await expect(page.getByText(/tagged reference was removed/)).toBeVisible();
  expect(sent()).toHaveLength(before);

  await run(page, "@jacket").getByRole("button", { name: "Reuse", exact: true }).click();
  await expect(page.locator(".ref")).toHaveCount(2);
  await expect(prompt(page)).toHaveText("Put @image2 in the @jacket outside");
  await expect(page.locator(".chip.broken")).toHaveCount(0);
});

test("a result becomes a reference by button or by dragging onto the bar", async ({ page }) => {
  await open(page);
  await write(page, "More like this");
  await page.keyboard.press("Escape");
  const tile = run(page, "lighthouse").locator(".tile").first();
  await tile.scrollIntoViewIfNeeded();
  await tile.hover();
  await tile.getByRole("button", { name: "Use as reference" }).click();
  await expect(page.locator(".ref")).toHaveCount(1);
  await expect(prompt(page)).toBeVisible();
  await page.keyboard.press("Escape");
  // Dragging over the bar opens the panel, and the drop lands on it.
  const from = (await run(page, "lighthouse").locator(".tile img").nth(1).boundingBox())!, bar = (await page.getByRole("button", { name: "Open the generation panel" }).boundingBox())!;
  await page.mouse.move(from.x + 40, from.y + 40);
  await page.mouse.down();
  await page.mouse.move(from.x + 80, from.y + 80, { steps: 4 });
  await page.mouse.move(bar.x + 100, bar.y + 20, { steps: 8 });
  await expect(prompt(page)).toBeVisible();
  await page.mouse.move(bar.x + 120, bar.y + 10, { steps: 4 });
  await page.mouse.up();
  await expect(page.locator(".ref")).toHaveCount(2);
});

test("GPT Image shows effort and asks before an unknown price", async ({ page }) => {
  await open(page);
  await expect(page.getByRole("button", { name: "Effort" })).toHaveCount(0);
  await write(page, "A poster with exact text");
  await page.getByRole("button", { name: "Model" }).click();
  await page.getByRole("radio", { name: /GPT Image/ }).click();
  await page.getByRole("button", { name: "Effort" }).click();
  await page.getByRole("radio", { name: "High", exact: true }).click();
  await page.getByRole("button", { name: "Number of images" }).click();
  await page.getByRole("radio", { name: "1 image" }).click();
  const before = sent().length;
  await go(page).click();
  await expect(page.getByRole("alertdialog")).toBeVisible();
  expect(sent()).toHaveLength(before);
  await page.getByRole("alertdialog").getByRole("button", { name: "Generate", exact: true }).click();
  await expect(run(page, "exact text").getByRole("button", { name: "View image" })).toHaveCount(1, { timeout: 20_000 });
  expect(sent().at(-1)).toMatchObject({ endpoint: "openai/gpt-image-2.6/sunburst/text-to-image", quality: "high", num_images: 1 });
  expect(sent()).toHaveLength(before + 1);
});

test("asks above the limit, shows real errors, and retries only on a click", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Model" }).click();
  await page.getByRole("radio", { name: /Seedream/ }).click();
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("spinbutton").fill("0.02");
  await page.keyboard.press("Escape");
  await write(page, "Something [fail] odd");
  const before = sent().length;
  await go(page).click();
  await expect(page.getByText(/above your \$0\.02 limit/)).toBeVisible();
  await page.getByRole("alertdialog").getByRole("button", { name: "Generate", exact: true }).click();
  const failed = run(page, "[fail] odd");
  await expect(failed.getByRole("alert")).toContainText(/flagged|content/i, { timeout: 20_000 });
  await expect(failed.getByLabel("Generating")).toHaveCount(0);
  await page.waitForTimeout(1500);
  expect(sent()).toHaveLength(before + 4);
  await failed.getByRole("button", { name: "Retry" }).click();
  await expect(failed.getByText(/above your \$0\.02 limit/)).toBeVisible();
  expect(sent()).toHaveLength(before + 4);
  await failed.getByRole("button", { name: "Retry anyway" }).click();
  await expect.poll(() => sent().length).toBe(before + 8);
  await expect(page.getByRole("article").filter({ hasText: "[fail] odd" })).toHaveCount(1);
});

test("gigs, search, stars, viewer, delete and undo", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("spinbutton").fill("1");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Gig", exact: true }).click();
  await page.getByPlaceholder("New gig").fill("Smoke the Bowl");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Nothing in this gig yet.")).toBeVisible();
  await write(page, "Skater on a chart");
  await go(page).click();
  await expect(run(page, "Skater").getByRole("button", { name: "View image" })).toHaveCount(4, { timeout: 20_000 });
  await page.reload();
  await expect(run(page, "Skater").getByRole("button", { name: "View image" })).toHaveCount(4);
  await expect(page.getByRole("article")).toHaveCount(1);
  await page.getByRole("button", { name: "Gig", exact: true }).click();
  await page.getByRole("radio", { name: "All images" }).click();
  await expect(run(page, "lighthouse").first()).toBeVisible();

  const tile = run(page, "Skater").locator(".tile").first();
  await tile.hover();
  await tile.getByRole("button", { name: "Star" }).click();
  await page.getByRole("button", { name: "Starred only" }).click();
  await expect(page.getByRole("article")).toHaveCount(1);
  await page.getByRole("button", { name: "Starred only" }).click();
  await page.getByRole("searchbox").fill("lighthouse");
  await expect(page.getByRole("article")).toHaveCount(1);
  await page.getByRole("button", { name: "View image" }).first().click();
  const viewer = page.getByRole("dialog");
  await expect(viewer).toContainText("Seedream 5.5");
  await page.keyboard.press("ArrowRight");
  await viewer.getByRole("button", { name: "Copy image" }).click();
  await viewer.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByRole("button", { name: "View image" })).toHaveCount(3);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("button", { name: "View image" })).toHaveCount(4);
  await page.getByRole("button", { name: "View image" }).first().click();
  await expect(viewer).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("/");
  await expect(prompt(page)).toBeFocused();
  // Undo really kept the file; closing the page instead of undoing really deletes it.
  await page.reload();
  await expect(run(page, "lighthouse").getByRole("button", { name: "View image" })).toHaveCount(4);
  await run(page, "lighthouse").locator(".tile").first().hover();
  await run(page, "lighthouse").locator(".tile").first().getByRole("button", { name: "Delete" }).click();
  await expect(run(page, "lighthouse").getByRole("button", { name: "View image" })).toHaveCount(3);
  await page.reload();
  await expect(run(page, "lighthouse").getByRole("button", { name: "View image" })).toHaveCount(3);
});

test("a lost answer never leads to a second paid run", async ({ page }) => {
  await open(page);
  await write(page, "Lost reply kite");
  const before = sent().length;
  // The server gets the request and runs it, but the page never hears back.
  await page.route("**/api/media", async (route) => { await route.fetch(); await route.abort(); });
  await page.route("**/api/events*", (route) => route.abort());
  await page.reload();
  await expect(prompt(page)).toBeVisible();
  await go(page).dblclick();
  const lost = run(page, "Lost reply kite");
  await expect(lost.getByRole("alert")).toBeVisible();
  await expect.poll(() => sent().length).toBe(before + 4);
  await page.waitForTimeout(3000);
  await page.route("**/api/media/jobs*", (route) => route.abort());
  await lost.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByText(/Nothing was sent/)).toBeVisible();
  await page.unroute("**/api/media/jobs*");
  await lost.getByRole("button", { name: "Retry" }).click();
  await expect(lost.getByRole("button", { name: "View image" })).toHaveCount(4);
  expect(sent()).toHaveLength(before + 4);
});

test("one failed image leaves the others, and only it is retried", async ({ page }) => {
  await open(page);
  await write(page, "Four kites [one fails]");
  const before = sent().length;
  await page.getByRole("button", { name: "Starred only" }).focus(); // the shortcut works from anywhere
  await page.keyboard.press("ControlOrMeta+Enter");
  const kites = run(page, "Four kites");
  await expect(kites.getByText(/(Queued|Generating) · \d+s$/).first()).toBeVisible();
  await expect(kites.getByRole("alert")).toContainText("1 of 4 not made", { timeout: 20_000 });
  await expect(kites.getByRole("button", { name: "View image" })).toHaveCount(3);
  await kites.getByRole("button", { name: "Retry" }).click();
  await expect(kites.getByText(/\d+s of about \d+s/)).toBeVisible(); // learned from the three that worked
  await expect(kites.getByRole("button", { name: "View image" })).toHaveCount(4, { timeout: 20_000 });
  await expect(kites.getByRole("alert")).toHaveCount(0);
  expect(sent()).toHaveLength(before + 5);
});

test("an empty balance shows where to top up, until a run works again", async ({ page }) => {
  await open(page);
  await write(page, "No money [broke]");
  await go(page).click();
  const peek = page.locator(".peek").filter({ hasText: "Your fal balance is empty" });
  await expect(peek.getByRole("link", { name: "Top up" })).toHaveAttribute("href", "https://fal.ai/dashboard/billing");
  await page.reload();
  await expect(peek).toBeVisible();
  await write(page, "Paid again");
  await go(page).click();
  await expect(run(page, "Paid again").getByRole("button", { name: "View image" })).toHaveCount(4, { timeout: 20_000 });
  await expect(peek).toHaveCount(0);
});

test("each gig keeps its own draft, and a run can move into a gig", async ({ page }) => {
  await open(page);
  await write(page, "Draft in all images");
  await page.getByRole("button", { name: "Gig", exact: true }).click();
  await page.getByPlaceholder("New gig").fill("Posters");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("tab", { name: "Posters" })).toHaveAttribute("aria-selected", "true");
  await expect(prompt(page)).toHaveText("Draft in all images"); // comes along to a new gig
  await write(page, "Poster idea");
  await page.getByRole("tab", { name: "All images" }).click();
  await expect(prompt(page)).toHaveText("Draft in all images");
  await page.reload();
  await page.getByRole("tab", { name: "Posters" }).click();
  await expect(prompt(page)).toHaveText("Poster idea");
  await page.getByRole("tab", { name: "All images" }).click();
  await run(page, "Paid again").getByRole("button", { name: "Move to gig" }).click();
  await page.getByRole("radio", { name: "Posters" }).click();
  await expect(page.getByText("Moved to Posters")).toBeVisible();
  await page.getByRole("tab", { name: "Posters" }).click();
  await expect(run(page, "Paid again").getByRole("button", { name: "View image" })).toHaveCount(4);
  await expect(page.getByRole("article")).toHaveCount(1);
});

test("going back to a date, and the message when runs go on out of sight", async ({ page }) => {
  await open(page);
  await page.getByRole("tab", { name: "All images" }).click();
  await page.getByRole("button", { name: "Go to date" }).click();
  await page.getByRole("radio", { name: "A month ago" }).click();
  await expect(page.getByText("Nothing that far back.")).toBeVisible();
  await page.getByRole("button", { name: /and earlier/ }).click();
  await expect(run(page, "Paid again")).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 900));
  await page.keyboard.press("/");
  await write(page, "Out of sight");
  await page.keyboard.press("ControlOrMeta+Enter");
  await page.getByRole("button", { name: "4 generations in progress" }).click();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await expect(run(page, "Out of sight").getByRole("button", { name: "View image" })).toHaveCount(4, { timeout: 20_000 });
});

test("click to copy, copies in a folder, and Eagle", async ({ page }) => {
  await open(page);
  await page.locator("input[type=file]").setInputFiles([{ name: "coat.png", mimeType: "image/png", buffer: PNG }]);
  await expect(page.locator(".ref")).toHaveCount(1);
  const folder = join(process.env.MINI_TEST_DIR!, "copies");
  const field = page.getByLabel("Also save new images to");
  await page.getByRole("button", { name: "Settings" }).click();
  await field.fill(folder);
  await field.press("Enter");
  await expect(page.getByText("That folder does not exist")).toBeVisible();
  mkdirSync(folder);
  await field.press("Enter");
  await expect(page.getByRole("button", { name: "Turn off" })).toBeVisible();
  await page.keyboard.press("Escape");
  await write(page, "Saved twice: here/there @im");
  await page.keyboard.press("Enter");
  await go(page).click();
  await expect(run(page, "Saved twice").getByRole("button", { name: "View image" })).toHaveCount(4, { timeout: 20_000 });
  await expect.poll(() => readdirSync(folder).filter((name) => / Saved twice here there Figure 1 .*\.png$/.test(name)).length).toBe(4);

  const made = run(page, "Saved twice");
  await made.getByRole("button", { name: /^Saved twice/ }).click();
  await expect(page.getByText("Prompt copied")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("Saved twice: here/there @image1");
  await made.getByRole("button", { name: "Copy image image1" }).click();
  await expect(page.getByText("Image copied")).toBeVisible();
  expect(await page.evaluate(async () => (await navigator.clipboard.read())[0]!.types)).toContain("image/png");

  const tile = made.locator(".tile").first();
  await tile.hover();
  await tile.getByRole("button", { name: "Send to Eagle" }).click();
  await expect(page.getByText("Sent to Eagle")).toBeVisible();
  await expect(tile.getByRole("button", { name: "Send to Eagle" })).toBeDisabled();
  expect(eagle()).toHaveLength(1);
  expect(eagle()[0]).toMatchObject({ name: "Saved twice: here/there @image1", tags: ["Seedream 5.5"], annotation: expect.stringContaining("$0.042") });
  expect(existsSync(String(eagle()[0]!.path))).toBe(true);
});

test("the view menu changes layout, size and crop, and remembers them", async ({ page }) => {
  await open(page);
  const tiles = page.locator(".tile"), width = async () => (await tiles.first().boundingBox())!.width;
  const large = await width();
  await page.getByRole("button", { name: "View", exact: true }).click();
  await page.getByRole("radio", { name: /Small/ }).click();
  await expect.poll(width).toBeLessThan(large * 0.6);
  await page.getByRole("radio", { name: "Images only" }).click();
  await page.getByRole("switch", { name: "Crop to squares" }).check();
  await expect(page.getByRole("article")).toHaveCount(0);
  await page.reload();
  await expect(tiles.nth(3)).toBeVisible();
  const box = (await tiles.first().boundingBox())!;
  expect(Math.abs(box.width - box.height)).toBeLessThan(2);
  expect((await tiles.nth(3).boundingBox())!.y).toBe(box.y); // four in a row
  await tiles.first().getByRole("button", { name: "View image" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
});

test("the Eagle switch sends new images only, once each, and waits for a closed Eagle", async ({ page }) => {
  await open(page);
  const before = eagle().length, closed = join(process.env.MINI_TEST_DIR!, "eagle-closed");
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("switch", { name: "Send every new image to Eagle" }).check();
  await page.keyboard.press("Escape");
  await write(page, "Auto to Eagle");
  await go(page).click();
  await expect.poll(() => eagle().length, { timeout: 15_000 }).toBe(before + 4);
  expect(eagle().slice(before).map((item) => item.name)).toEqual(Array(4).fill("Auto to Eagle"));
  await expect(run(page, "Auto to Eagle").getByRole("button", { name: "Send to Eagle" }).first()).toBeDisabled();

  writeFileSync(closed, "");
  await write(page, "Made while Eagle was closed");
  await go(page).click();
  await expect(page.getByText("Eagle isn't open. New images will be sent when it is.")).toBeVisible({ timeout: 15_000 });
  expect(eagle()).toHaveLength(before + 4);
  rmSync(closed);
  await expect(run(page, "Made while Eagle").getByRole("button", { name: "View image" })).toHaveCount(4);
  await page.reload(); // or half a minute later
  await expect.poll(() => eagle().length).toBe(before + 8);
  expect(new Set(eagle().slice(before).map((item) => item.path)).size).toBe(8);

  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("switch", { name: "Send every new image to Eagle" }).uncheck();
  await page.keyboard.press("Escape");
  await write(page, "Not for Eagle");
  await go(page).click();
  await expect(run(page, "Not for Eagle").getByRole("button", { name: "View image" })).toHaveCount(4, { timeout: 15_000 });
  expect(eagle()).toHaveLength(before + 8);
});

test("search finds tag names, in new and older runs, and words in any order", async ({ page }) => {
  await open(page);
  await page.locator("input[type=file]").setInputFiles([{ name: "cat.png", mimeType: "image/png", buffer: PNG }]);
  await page.getByRole("textbox", { name: "Name of image1" }).fill("tabby");
  await page.keyboard.press("Enter");
  await write(page, "Put @ta");
  await page.keyboard.press("Enter");
  await page.keyboard.type("on a velvet sofa");
  await go(page).click();
  const sofa = run(page, "velvet sofa"), images = sofa.getByRole("button", { name: "View image" });
  await expect(images).toHaveCount(4, { timeout: 20_000 });
  const find = async (words: string) => { await page.getByRole("searchbox").fill(words); await expect(page.getByRole("article")).toHaveCount(1); await expect(images).toHaveCount(4); };
  await find("tabby");
  await find("sofa tabby");

  // A run from before the names were stored: take them out of the files, as they used to be.
  const folder = join(process.env.MINI_TEST_DIR!, "data", "generated");
  for (const name of readdirSync(folder).filter((n) => n.endsWith(".json"))) {
    const file = join(folder, name), sidecar = JSON.parse(readFileSync(file, "utf8"));
    if (sidecar.userPrompt?.includes("@tabby")) writeFileSync(file, JSON.stringify({ ...sidecar, userPrompt: sidecar.prompt }));
  }
  await page.evaluate(() => { const runs = JSON.parse(localStorage.getItem("mini.runs")!); for (const r of Object.values(runs) as { named?: boolean }[]) delete r.named; localStorage.setItem("mini.runs", JSON.stringify(runs)); });
  await page.reload();
  await page.waitForTimeout(800);
  await find("tabby");
});
