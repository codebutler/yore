// Real-input MIDI editing, persistence, playback and all shipped-file coverage.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
/** @type {string[]} */
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on("pageerror", (error) => errors.push(String(error.stack || error)));
try {
  await page.goto(`${base}/?user=Groove%20MIDI%20Test&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 30_000 });
  await page.evaluate(async () => {
    await (await import("/sdk/system/apps.ts")).openApp("groove");
  });
  /** @param {string} path */
  const open = (path) =>
    page.evaluate(async (path) => {
      const app = await (await import("/scripts/e2e/lib/groove-app.ts")).loadGrooveApp();
      await app.openFile({ path });
    }, path);
  const closeLast = () =>
    page.evaluate(async () => {
      const apps = await import("/sdk/system/apps.ts");
      const wins = apps.appWindows("groove");
      const last = wins.at(-1);
      if (!last) throw new Error("No Groove window is open");
      await (await import("/sdk/system/windows.ts")).closeWindow(last);
    });
  const shipped = await page.evaluate(async () => {
    const manifest = /** @type {unknown} */ (await (await fetch("/music/manifest.json")).json());
    if (!Array.isArray(manifest)) throw new Error("Music manifest is not an array");
    const titles = manifest.map((/** @type {unknown} */ row) => {
      if (!row || typeof row !== "object" || !("title" in row) || typeof row.title !== "string")
        throw new Error("Music manifest row has no title");
      return row.title;
    });
    const files = await import("/sdk/system/files.ts");
    const blob = await (await fetch("/music/tetris-theme-a.mid")).blob();
    await files.write("/Home/Music/Tetris test.mid", { type: "music", blob });
    return [...titles.map((title) => `/Home/Music/${title}.mid`), "/Home/Music/Tetris test.mid"];
  });
  for (const path of shipped) {
    await open(path);
    const win = page.locator('.yore-window[app="groove"]').last();
    await win.getByLabel("Piano roll", { exact: true }).waitFor();
    assert.ok((await win.getByRole("button", { name: /CH \d+ ·/ }).count()) > 0, path);
    await closeLast();
  }
  const path = "/Home/Music/Groove edit test.mid";
  await page.evaluate(async (path) => {
    const files = await import("/sdk/system/files.ts");
    const blob = await (await fetch("/music/my-immortal.mid")).blob();
    await files.write(path, { type: "music", blob });
  }, path);
  await open(path);
  let win = page.locator('.yore-window[app="groove"]').last();
  const canvas = win.getByLabel("Piano roll", { exact: true });
  const bounds = await canvas.boundingBox();
  assert.ok(bounds);
  /** @param {number} x @param {number} y */
  const point = (x, y) => ({
    x: bounds.x + (x / 960) * bounds.width,
    y: bounds.y + (y / 456) * bounds.height,
  });
  const start = point(68, 246);
  await page.mouse.click(start.x, start.y);
  assert.equal(
    await win.getByRole("spinbutton", { name: "Pitch", exact: true }).inputValue(),
    "61",
  );
  const velocity = win.getByRole("spinbutton", { name: "Velocity", exact: true });
  await velocity.fill("64");
  await velocity.press("Tab");
  const moved = point(124.5, 234);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(moved.x, moved.y);
  await page.mouse.up();
  assert.equal(
    await win.getByRole("spinbutton", { name: "Pitch", exact: true }).inputValue(),
    "62",
  );
  assert.equal(
    await win.getByRole("spinbutton", { name: "Start beat", exact: true }).inputValue(),
    "2",
  );
  await page.keyboard.press("ControlOrMeta+z");
  const read = () =>
    page.evaluate(async (path) => {
      const f = await import("/sdk/system/files.ts");
      const m = await import("/apps/groove/midi-file.ts");
      const song = m.parseSong(new Uint8Array(await (await f.readBlob(path)).arrayBuffer()));
      return { note: m.lanes(song)[0].notes[0], tempos: m.tempoMap(song).length };
    }, path);
  await closeLast(); // the document close awaits its save funnel
  const saved = await read();
  assert.equal(saved.note.pitch, 61);
  assert.equal(saved.note.tick, 0);
  assert.equal(saved.note.velocity, 64);
  assert.equal(saved.tempos, 157);
  await open(path);
  win = page.locator('.yore-window[app="groove"]').last();
  const play = win.getByRole("button", { name: "Play or pause", exact: true });
  await play.click();
  await page.waitForFunction(
    () => {
      const roots = [document];
      for (const root of roots)
        for (const e of root.querySelectorAll("*")) if (e.shadowRoot) roots.push(e.shadowRoot);
      return roots.some((root) =>
        root.querySelector('[aria-label="Play or pause"][aria-pressed="true"]'),
      );
    },
    null,
    { timeout: 60_000 },
  );
  await win.getByRole("button", { name: "Stop and rewind", exact: true }).click();
  assert.equal(await play.getAttribute("aria-pressed"), "false");
  await win.screenshot({ path: `${out}/pc-groove-midi-editor.png` });
  await closeLast();
  assert.deepEqual(errors, []);
  console.log(
    "PASS all 15 shipped MIDIs open; note selection, velocity, drag, undo, save/reopen, tempo preservation, playback and disposal",
  );
} finally {
  await browser.close();
}
