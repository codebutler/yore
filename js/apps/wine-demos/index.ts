// Wine Demos — lifecycle. Singleton toolkit window; the store owns download/
// install state and the Wine handoff, the view owns the widgets. Double-click
// (or Run) on a program downloads it on first use, then launches it in Wine.

import { toolkitApp } from "../../gui-app.ts";
import { alertDialog, confirmDialog } from "../../dialog.js";
import { WINE_DEMOS, WINE_DEMO_GROUPS, type WineDemo } from "./catalog.ts";
import { installDemo, isInstalled, removeDemo, runDemo } from "./store.ts";
import { buildDemosView, type DemoRow, type DemosViewHandle } from "./view.ts";

export function create() {
  let busy = false;

  async function scanRows(): Promise<DemoRow[]> {
    return Promise.all(
      WINE_DEMOS.map(async (demo) => ({ demo, installed: await isInstalled(demo) })),
    );
  }

  async function refresh(view: DemosViewHandle): Promise<void> {
    const rows = await scanRows();
    view.setRows(rows);
    const installed = rows.filter((r) => r.installed).length;
    view.setStatus(
      `${rows.length} programs · ${installed} installed — double-click to download & run`,
    );
  }

  async function runFlow(view: DemosViewHandle, demo: WineDemo): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      if (!(await isInstalled(demo))) {
        view.setStatus(`Downloading ${demo.label}…`);
        view.setProgress(0);
        await installDemo(demo, ({ done, total, label }) => {
          view.setProgress(Math.round((done / total) * 100));
          view.setStatus(`Downloading ${demo.label} — ${label} (${done}/${total})`);
        });
        await refresh(view);
      }
      view.setStatus(`Launching ${demo.label}…`);
      await runDemo(demo);
      view.setStatus(`Launched ${demo.label}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      view.setStatus(`Failed: ${msg}`);
      await alertDialog(`Couldn’t get “${demo.label}” — ${msg}`, { title: "Wine Demos" });
    } finally {
      view.setProgress(null);
      busy = false;
    }
  }

  async function removeFlow(view: DemosViewHandle, demo: WineDemo): Promise<void> {
    const ok = await confirmDialog(`Move “${demo.label}” to the Trash?`, {
      title: "Wine Demos",
      okLabel: "Remove",
    });
    if (!ok) return;
    await removeDemo(demo).catch(() => {});
    await refresh(view);
  }

  return toolkitApp<DemosViewHandle>(
    {
      app: "wine-demos",
      title: "Wine Demos",
      singleton: true,
      width: 680,
      height: 460,
      minWidth: 480,
      minHeight: 300,
    },
    (chrome) => {
      let viewRef: DemosViewHandle | undefined;
      const view = buildDemosView(chrome, {
        groups: WINE_DEMO_GROUPS,
        onRun: (demo) => void runFlow(viewRef!, demo),
        onRemove: (demo) => void removeFlow(viewRef!, demo),
      });
      viewRef = view;
      return view;
    },
    {
      onShow: (view) => void refresh(view),
    },
  );
}
