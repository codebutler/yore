// Shared CardTable proof: pile taps plus captured drag/snap-back in Solitaire (#950).

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
page.on("pageerror", (error) => errors.push(String(error?.stack || error?.message || error)));

async function waitForCardCount(cards, expected) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if ((await cards.count()) === expected) return;
    await page.waitForTimeout(50);
  }
  assert.equal(await cards.count(), expected);
}

try {
  const user = `Retained Solitaire ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });
  await page.evaluate(async () => {
    let seed = 0x950;
    Math.random = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };
    const registry = await import("/sdk/system/apps.ts");
    await registry.openApp("solitaire");
  });

  const win = page.locator('.yore-window[app="solitaire"]');
  await win.waitFor();
  const cards = win.locator('[data-yore-recipe="playing-card"]');
  const piles = win.locator('[data-yore-recipe^="card-pile"]');
  await cards.first().waitFor();
  await page.waitForTimeout(1600);
  assert.equal(await cards.count(), 52);
  await win.screenshot({ path: `${out}/pc-950-retained-solitaire.png` });

  await page.evaluate(() => {
    window.__solitaireInputTrace = [];
    for (const capture of [true, false]) {
      document.addEventListener(
        "pointerdown",
        (event) => {
          window.__solitaireInputTrace.push({
            capture,
            target: event
              .composedPath()
              .slice(0, 4)
              .map((node) =>
                node instanceof Element
                  ? `${node.tagName}:${node.getAttribute("aria-label") ?? node.textContent?.slice(0, 24)}`
                  : String(node),
              ),
          });
        },
        capture,
      );
    }
  });
  const statsButton = win.getByRole("button", { name: "Statistics", exact: true });
  const statsDialog = win.getByRole("dialog", { name: "Lifetime statistics", exact: true });
  await statsButton.click();
  await statsDialog.waitFor();
  await win.screenshot({ path: `${out}/pc-950-retained-solitaire-stats.png` });
  await statsDialog.click();
  assert.equal(await statsDialog.isVisible(), true);
  await win.getByRole("button", { name: "Klondike", exact: true }).click();
  await statsDialog.waitFor({ state: "hidden" });
  await statsButton.click();
  await statsDialog.waitFor();
  await statsButton.click();
  await statsDialog.waitFor({ state: "hidden" });

  const stock = piles.first();
  const stockBox = await stock.boundingBox();
  assert.ok(stockBox);
  await page.mouse.click(stockBox.x + 18, stockBox.y + 20);
  await page.waitForTimeout(400);

  const wasteCandidates = [];
  for (let index = 0; index < (await cards.count()); index++) {
    const card = cards.nth(index);
    const box = await card.boundingBox();
    if (
      box &&
      box.y >= stockBox.y - 2 &&
      box.y <= stockBox.y + 2 &&
      box.x > stockBox.x + 55 &&
      box.x < stockBox.x + 145
    ) {
      wasteCandidates.push({ card, box });
    }
  }
  assert.ok(wasteCandidates.length > 0);
  wasteCandidates.sort((a, b) => a.box.x - b.box.x);
  const waste = wasteCandidates.at(-1);
  assert.ok(waste);
  const start = waste.box;
  await page.mouse.move(start.x + 30, start.y + 42);
  await page.mouse.down();
  await page.mouse.move(start.x + 180, start.y + 220, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(350);
  const settled = await waste.card.boundingBox();
  assert.ok(settled);
  assert.ok(Math.abs(settled.x - start.x) < 1);
  assert.ok(Math.abs(settled.y - start.y) < 1);

  // Deal the remaining stock, then press the exposed empty pile to recycle
  // the waste. This is the pile-target path rather than the card-target path.
  for (let deal = 0; deal < 7; deal++) {
    await page.mouse.click(stockBox.x + 18, stockBox.y + 20);
    await page.waitForTimeout(60);
  }
  await page.mouse.click(stockBox.x + 18, stockBox.y + 20);
  await page.waitForTimeout(300);
  let recycled = 0;
  for (let index = 0; index < (await cards.count()); index++) {
    const box = await cards.nth(index).boundingBox();
    if (box && Math.abs(box.x - stockBox.x) < 2 && Math.abs(box.y - stockBox.y) < 2) recycled++;
  }
  assert.ok(recycled > 0);

  // Rebuilding the same retained scene must dispose/adopt every pile and card
  // cleanly across all four rule modules.
  for (const [game, count] of [
    ["FreeCell", 52],
    ["Spider", 104],
    ["Pyramid", 52],
    ["Klondike", 52],
  ]) {
    await win.getByRole("button", { name: game, exact: true }).click();
    await waitForCardCount(cards, count);
  }

  await page.evaluate(async () => {
    const registry = await import("/sdk/system/apps.ts");
    registry.quitApp("solitaire");
  });
  await win.waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  console.log(
    "PASS Solitaire retained stats dismissal, pile tap, captured drag, snap-back, game rebuilds, and quit lifecycle",
  );
  console.log(`SHOT ${out}/pc-950-retained-solitaire.png`);
  console.log(`SHOT ${out}/pc-950-retained-solitaire-stats.png`);
} catch (error) {
  console.error(
    "SOLITAIRE INPUT TRACE",
    JSON.stringify(await page.evaluate(() => window.__solitaireInputTrace)),
  );
  throw error;
} finally {
  await browser.close();
}
