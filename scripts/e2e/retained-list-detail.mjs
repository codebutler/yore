// Semantic ListDetail parity and interaction proof (#950).

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const baseline = process.env.YORE_E2E_BASELINE === "1";
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1180, height: 800 } });
page.on("pageerror", (error) => {
  const message = String(error?.stack || error?.message || error);
  errors.push(message);
  console.error(`BROWSER ${message}`);
});

try {
  const user = `Retained List Detail ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("yore-taskbar, #yore-taskbar", { timeout: 20_000 });
  await page.addStyleTag({
    content:
      "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important;scroll-behavior:auto!important}",
  });

  if (!baseline) {
    assert.equal(
      await page.evaluate(async () => {
        const toolkit = await import("/sdk/gui/toolkit.ts");
        const retained = await import("/sdk/gui/retained-widgets.ts");
        return toolkit.ListDetail === retained.RListDetail;
      }),
      true,
    );
  }

  await page.evaluate(
    async ({ baseline }) => {
      const toolkit = await import("/sdk/gui/toolkit.ts");
      const { mountToolkitWindow } = await import("/js/gui-app.ts");
      const { showWindowGroup } = await import("/js/window-actions.ts");
      localStorage.removeItem("yore-splitter.pc950.list-detail-proof");

      // Fresh main predates the retained classes. Build the same recipe with
      // each branch's native primitives so this proof isolates ListDetail.
      const Box = baseline ? toolkit.Box : toolkit.RBox;
      const Label = baseline ? toolkit.Label : toolkit.RLabel;
      const Toolbar = baseline ? toolkit.Toolbar : toolkit.RToolbar;
      const accent = baseline ? toolkit.accent : toolkit.rAccent;
      const foreground = baseline ? toolkit.fg : toolkit.rForeground;
      const asRegion = (box, label) =>
        baseline
          ? box.attr("role", "region").attr("aria-label", label)
          : box.semantics({ role: "region", label });

      const item = (name, meta) => {
        const row = new Box()
          .flexRow()
          .items("baseline")
          .padY(6)
          .padX(8)
          .borderBottom(accent(0.12), 1, "dotted")
          .child(new Label().text(name).grow())
          .child(new Label().text(meta).color(foreground(0.55)).size(12));
        return baseline ? row.rowGap(0).columnGap(8) : row.gaps(0, 8);
      };
      const list = asRegion(new Box().flexCol(), "Master list")
        .child(item("Alpha", "online"))
        .child(item("Bravo", "offline"))
        .child(item("Charlie", "online"));
      const detail = asRegion(new Box().flexCol().gap(8).p(12), "Detail pane")
        .child(new Label().text("Alpha").weight(700))
        .child(new Label().text("Selected item details stay in the right pane."));
      const frame = new toolkit.ListDetail(list, detail, {
        listHeader: new Toolbar().text("Machines"),
        detailHeader: new Toolbar().text("Details"),
        mode: "px",
        min: 160,
        max: 320,
        defaultPx: 220,
        persistKey: "pc950.list-detail-proof",
      }).fill();
      const result = await mountToolkitWindow(
        { app: "list-detail-proof", title: "List Detail", width: 760, height: 500 },
        (chrome) => ({ root: new toolkit.Window(chrome).fill().child(frame) }),
      );
      showWindowGroup(result.win);
    },
    { baseline },
  );

  const win = page.locator('.yore-window[app="list-detail-proof"]');
  await win.waitFor({ state: "visible", timeout: 20_000 });
  const master = win.getByRole("region", { name: "Master list" });
  const detail = win.getByRole("region", { name: "Detail pane" });
  await master.waitFor();
  await detail.waitFor();
  assert.match(await master.innerText(), /Alpha[\s\S]*Bravo[\s\S]*Charlie/);

  const geometry = await Promise.all([master, detail].map((part) => part.boundingBox()));
  assert.ok(geometry[0] && geometry[1]);
  assert.equal(Math.round(geometry[0].width), 220);
  assert.ok(geometry[1].width > geometry[0].width);

  if (!baseline) {
    const separator = win.getByRole("separator", { name: "Resize panes" });
    await separator.focus();
    await separator.press("ArrowRight");
    assert.equal(Math.round((await master.boundingBox()).width), 228);
    assert.equal(
      await page.evaluate(() => localStorage.getItem("yore-splitter.pc950.list-detail-proof")),
      "228",
    );
    await separator.press("ArrowLeft");
    await separator.evaluate((element) => element.blur());
  }

  await win.screenshot({ path: `${out}/pc-950-retained-list-detail.png` });
  assert.deepEqual(errors, []);
  console.log("PASS retained ListDetail API, geometry, keyboard resize, and persistence");
  console.log(`SHOT ${out}/pc-950-retained-list-detail.png`);
} finally {
  await browser.close();
}
