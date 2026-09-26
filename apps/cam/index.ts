import type { AppFactoryContext } from "../../sdk/system/apps/internal/app-registry-types.ts";
import { desktopEnvironment } from "../../sdk/system/environment/internal/ui-environment.ts";
// Cam — webcam piped through a selectable retro filter. Single-instance
// window. DOM-free (#627 Phase 3 §4): the view (view.ts) builds the toolkit
// window, the driver (cam-window.ts) drives the webcam pipeline (canvas /
// video / getUserMedia / render loop / segmenter) entirely through
// sdk/platform capability hosts — no DOM type crosses either file. The
// camera stream is acquired on show() (a user gesture, so the browser prompt
// fires) and released whenever the window hides/quits — keeps the hardware
// indicator honest.

import { toolkitApp } from "../../sdk/system/windows/internal/toolkit-app.ts";
import { openMenu, type MenuItem } from "../../sdk/gui/menu.ts";
import { FILTERS } from "./filters.ts";
import { buildCamView } from "./view.ts";
import { createCamDriver, type CamDriver } from "./cam-window.ts";

export function create(context: AppFactoryContext) {
  return toolkitApp(
    context,
    {
      app: "cam",
      title: "Cam",
      label: "Cam",
      minimized: true,
      noMaximize: true,
      width: 420,
      height: 360,
      minWidth: 420,
      minHeight: 320,
    },
    (window) => {
      let driver: CamDriver;

      function openFilterMenu(bounds: { left: number; bottom: number }): void {
        const items: MenuItem[] = FILTERS.map((f, i) => ({
          label: f.label,
          indicator: "radio",
          current: i === driver.filterIdx(),
          action: () => driver.selectFilter(i),
        }));
        items.push({ separator: true });
        items.push({
          label: "NO BG",
          indicator: "check",
          current: driver.noBg(),
          action: () => driver.toggleNoBg(),
        });
        openMenu({ x: bounds.left, y: bounds.bottom, items }, desktopEnvironment());
      }

      const view = buildCamView(window, {
        onFilterClick: openFilterMenu,
        onSnapshot: () => driver.snapshot(),
        onDetail: (v) => driver.setDetail(v),
      });
      driver = createCamDriver(view.output, view.sampler, view.camera, {
        onStatus: (m) => view.setStatus(m),
        onFilterLabel: (l) => view.setFilterLabel(l),
        onOverlay: (m) => view.setOverlay(m),
      });

      return { driver: () => driver };
    },
    {
      onShow: (inst) => inst.driver().start(),
      onHide: (inst) => inst.driver().stop(),
      onQuit: (inst) => inst.driver().teardown(),
    },
  );
}
