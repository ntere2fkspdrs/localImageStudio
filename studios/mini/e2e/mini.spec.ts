import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";

const LOG = join(process.env.MINI_TEST_DIR!, "fal.log");
const sent = (): Record<string, unknown>[] => (existsSync(LOG) ? readFileSync(LOG, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []);
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFElEQVR4nGP8z8DAwMDAxMDAwMAAAA0GAQOa6fKfAAAAAElFTkSuQmCC", "base64");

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
  expect(request).toMatchObject({ endpoint: "bytedance/seedream/v5.5/text-to-image", prompt: "A lighthouse at dawn", num_images: 4 });
  const { width, height } = request.image_size as { width: number; height: number };
  expect(Math.abs(width / height - 16 / 9)).toBeLessThan(0.03);
  expect(width * height).toBeLessThanOrEqual(2_601_123);
  expect(await run(page, "lighthouse").locator(".tile img").first().evaluate((img: HTMLImageElement) => img.decode().then(() => img.naturalWidth))).toBe(width);
  await expect(prompt(page)).toBeVisible();
});

test("in the Mac app the top bar leaves room for the window buttons", async ({ page }) => {
  await page.addInitScript(() => { Object.assign(window, { ima2Desktop: { platform: "darwin" } }); });
  await open(page);
  expect((await page.getByRole("button", { name: "Gig", exact: true }).boundingBox())!.x).toBeGreaterThanOrEqual(80);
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
  await page.waitForTimeout(2500);
  expect(sent()).toHaveLength(before + 1);
  await failed.getByRole("button", { name: "Retry" }).click();
  await expect(failed.getByText(/above your \$0\.02 limit/)).toBeVisible();
  expect(sent()).toHaveLength(before + 1);
  await failed.getByRole("button", { name: "Retry anyway" }).click();
  await expect.poll(() => sent().length).toBe(before + 2);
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
  await expect.poll(() => sent().length).toBe(before + 1);
  await page.waitForTimeout(3000);
  await page.route("**/api/media/jobs*", (route) => route.abort());
  await lost.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByText(/Nothing was sent/)).toBeVisible();
  await page.unroute("**/api/media/jobs*");
  await lost.getByRole("button", { name: "Retry" }).click();
  await expect(lost.getByRole("button", { name: "View image" })).toHaveCount(4);
  expect(sent()).toHaveLength(before + 1);
});
