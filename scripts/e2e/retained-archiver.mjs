// Table, navigation, preview, toolbar, lifecycle, and visual proof for Archiver.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const referenceOnly = process.env.YORE_E2E_REFERENCE === "1";
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 980, height: 720 } });
page.on("pageerror", (error) => errors.push(String(error?.stack || error?.message || error)));

try {
  const user = `Retained Archiver ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });
  await page.evaluate(
    async ({ reference }) => {
      const { mountToolkitWindow, onWindowClose } =
        await import("/sdk/system/windows/toolkit-app.ts");
      const { showWindowGroup } = await import("/sdk/system/windows.ts");
      const { signal, computed } = await import("/sdk/std/signal.ts");
      const { buildArchiverView } = await import("/js/apps/archiver/view.ts");

      const archiveOpen = signal(true);
      const archiveName = signal("proof.zip");
      const crumbs = signal([]);
      const selected = signal(null);
      const preview = signal({ kind: "none", name: "", url: null, text: "", size: 0 });
      const rootRows = [
        { kind: "folder", name: "Documents", size: 128 },
        {
          kind: "file",
          name: "README.txt",
          size: 42,
          mtime: new Date(2026, 7, 16, 12, 34).getTime(),
          entry: { name: "README.txt", path: "README.txt", size: 42, mtime: 0 },
        },
        {
          kind: "file",
          name: "photo.png",
          size: 8192,
          mtime: new Date(2026, 7, 15, 9, 5).getTime(),
          entry: { name: "photo.png", path: "photo.png", size: 8192, mtime: 0 },
        },
      ];
      const rows = signal(rootRows);
      const calls = [];
      const store = {
        archiveOpen,
        archiveName,
        cwd: crumbs,
        selected,
        rows,
        statusText: computed(() => `${rows.get().length} entries`),
        preview,
        canExtract: computed(() => selected.get() !== null),
        canView: computed(() => selected.get()?.kind === "file"),
        canGoUp: computed(() => crumbs.get().length > 0),
        crumbs,
        iconVersion: signal(0),
        loadArchive: async () => {},
        navigate(next) {
          calls.push(`navigate:${next.join("/")}`);
          crumbs.set(next);
          selected.set(null);
          rows.set(
            next.length
              ? [
                  { kind: "up", name: ".." },
                  {
                    kind: "file",
                    name: "notes.txt",
                    size: 18,
                    mtime: new Date(2026, 7, 14, 8, 0).getTime(),
                    entry: { name: "notes.txt", path: "Documents/notes.txt", size: 18, mtime: 0 },
                  },
                ]
              : rootRows,
          );
        },
        goUp() {
          calls.push("up");
          this.navigate(crumbs.get().slice(0, -1));
        },
        selectRow(row) {
          calls.push(`select:${row.name}`);
          selected.set(row);
        },
        async openView(entry) {
          calls.push(`view:${entry.path}`);
          preview.set({
            kind: "text",
            name: entry.name,
            url: null,
            text: `Preview of ${entry.path}\nRetained Archiver proof.`,
            size: entry.size,
          });
        },
        closePreview() {
          calls.push("close-preview");
          preview.set({ kind: "none", name: "", url: null, text: "", size: 0 });
        },
        async openViaPicker() {
          calls.push("open");
        },
        async doExtract() {
          calls.push("extract");
        },
        iconSpecFor(entry) {
          return entry.name.endsWith(".png") ? "image" : "file";
        },
        dispose() {
          calls.push("dispose-store");
        },
        setOnTitle() {},
      };

      const result = await mountToolkitWindow(
        { app: "archiver-proof", title: "Archiver", width: 660, height: 480 },
        (chrome) => buildArchiverView(chrome, store),
      );
      if (!reference) onWindowClose(result.win, () => store.dispose());
      showWindowGroup(result.win);
      window.__archiverProof = { ...result, store, calls };
    },
    { reference: referenceOnly },
  );

  const win = page.locator('.yore-window[app="archiver-proof"]');
  await win.getByText("README.txt", { exact: true }).waitFor({ timeout: 30_000 });
  await win.getByText("3 entries", { exact: true }).waitFor();
  await page.waitForTimeout(400);
  const phase = referenceOnly ? "before" : "after";
  const shot = `${out}/pc-950-archiver-${phase}.png`;
  await win.screenshot({ path: shot });
  const png = readFileSync(shot);
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [660, 480]);
  if (process.env.YORE_E2E_MEASURE === "1") {
    const measuredToolbar = win.getByRole("button", { name: "Open" }).locator("..");
    console.log(
      "METRICS",
      JSON.stringify({
        toolbar: await measuredToolbar.boundingBox(),
        buttons: await measuredToolbar.getByRole("button").evaluateAll((items) =>
          items.map((item) => ({
            name: item.getAttribute("aria-label") || item.textContent?.trim(),
            rect: item.getBoundingClientRect().toJSON(),
          })),
        ),
        archiveName: await win.getByText("proof.zip", { exact: true }).evaluate((item) => ({
          rect: item.getBoundingClientRect().toJSON(),
          parent: item.parentElement?.getBoundingClientRect().toJSON(),
          grandparent: item.parentElement?.parentElement?.getBoundingClientRect().toJSON(),
        })),
        rows: await win.getByRole("row").evaluateAll((items) =>
          items.map((item) => ({
            text: item.textContent?.replace(/\s+/g, " ").trim(),
            rect: item.getBoundingClientRect().toJSON(),
          })),
        ),
        status: await win.getByText("3 entries", { exact: true }).evaluate((item) => ({
          rect: item.getBoundingClientRect().toJSON(),
          parent: item.parentElement?.getBoundingClientRect().toJSON(),
        })),
      }),
    );
  }

  if (referenceOnly) {
    assert.deepEqual(errors, []);
    console.log("PASS Archiver reference render");
  } else {
    assert.equal(
      await win.evaluate((node) =>
        Boolean(node.$root.querySelector('[data-yore-recipe="window"]')),
      ),
      true,
    );

    const readme = win.getByText("README.txt", { exact: true });
    await readme.click();
    assert.equal(await win.getByRole("button", { name: "Extract" }).isEnabled(), true);
    assert.equal(await win.getByRole("button", { name: "View" }).isEnabled(), true);
    await win.getByRole("button", { name: "View" }).click();
    await win.getByText("Retained Archiver proof.", { exact: false }).waitFor();
    await win.getByRole("button", { name: "Close" }).click();

    const showCapability = async (kind, url) => {
      await page.evaluate(
        ({ previewKind, previewUrl }) =>
          window.__archiverProof.store.preview.set({
            kind: previewKind,
            name: `proof.${previewKind}`,
            url: previewUrl,
            text: "",
            size: 12,
          }),
        { previewKind: kind, previewUrl: url },
      );
    };
    const imageUrl =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+X2NDWQAAAABJRU5ErkJggg==";
    await showCapability("image", imageUrl);
    await win.locator("img").filter({ visible: true }).waitFor();
    assert.equal(await win.locator("img").filter({ visible: true }).getAttribute("src"), imageUrl);
    await showCapability("audio", "data:audio/wav;base64,UklGRg==");
    const audio = win.locator("audio");
    await audio.waitFor();
    assert.equal(await audio.evaluate((node) => node.controls), true);
    await showCapability("video", "data:video/mp4;base64,AAAA");
    const video = win.locator("video");
    await video.waitFor();
    assert.deepEqual(
      await video.evaluate((node) => ({
        controls: node.controls,
        fit: node.style.objectFit,
        rendering: node.style.imageRendering,
      })),
      { controls: true, fit: "contain", rendering: "pixelated" },
    );
    await showCapability("pdf", "about:blank#archiver-proof");
    const frame = win.locator("iframe");
    await frame.waitFor();
    assert.equal(await frame.getAttribute("src"), "about:blank#archiver-proof");
    await win.getByRole("button", { name: "Close" }).click();

    await win.getByText("Documents", { exact: true }).dblclick();
    await win.getByText("notes.txt", { exact: true }).waitFor();
    assert.equal(await win.getByRole("button", { name: "Up" }).isEnabled(), true);
    await win.getByRole("button", { name: "Up" }).click();
    await win.getByText("README.txt", { exact: true }).waitFor();
    await win.getByRole("button", { name: "Open" }).click();
    assert.deepEqual(await page.evaluate(() => window.__archiverProof.calls), [
      "select:README.txt",
      "view:README.txt",
      "close-preview",
      "close-preview",
      "select:Documents",
      "select:Documents",
      "navigate:Documents",
      "up",
      "navigate:",
      "open",
    ]);

    await win.locator(".yore-close").click();
    await win.waitFor({ state: "detached", timeout: 5_000 });
    assert.equal(
      await page.evaluate(() => window.__archiverProof.value.root.lifecycle),
      "disposed",
    );
    assert.deepEqual(await page.evaluate(() => window.__archiverProof.calls.slice(-1)), [
      "dispose-store",
    ]);
    assert.deepEqual(errors, []);
    console.log("PASS retained Archiver table, navigation, preview, toolbar, and disposal");
  }
  console.log(`SHOT ${shot}`);
} finally {
  await browser.close();
}
