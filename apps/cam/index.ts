import type { AppFactoryContext } from "../../sdk/system/apps.ts";
// Cam — webcam piped through a selectable retro filter. Single-instance
// window. The view (view.ts) builds the toolkit window; the driver
// (cam-window.ts) reads frames from the camera service and paints them with
// the Painter, so Cam runs the same on every renderer (#1803). The camera is
// opened on show() (a user gesture, so the browser prompt fires) and
// released whenever the window hides/quits — keeps the hardware indicator
// honest.

import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { buildCamView } from "./view.ts";
import { createCamDriver, type CamDriver } from "./cam-window.ts";

export function create(context: AppFactoryContext) {
  /** A link opened the window: it does not turn the camera on. */
  let linked = false;
  const app = toolkitApp(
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

      const view = buildCamView(window, {
        filterIndex: () => driver.filterIdx(),
        noBackground: () => driver.noBg(),
        onFilterSelect: (i) => {
          driver.selectFilter(i);
        },
        onNoBackgroundToggle: () => {
          driver.toggleNoBg();
        },
        onSnapshot: () => {
          return driver.snapshot().catch((error: unknown) => {
            console.warn("[cam] snapshot failed:", error);
            view.setStatus("SNAP FAILED");
          });
        },
        onDetail: (v) => {
          driver.setDetail(v);
        },
        onStart: () => driver.start(),
      });
      driver = createCamDriver(view.output, {
        onStatus: (m) => {
          view.setStatus(m);
        },
        onFilterLabel: (l) => {
          view.setFilterLabel(l);
        },
        onOverlay: (m) => {
          view.setOverlay(m);
        },
        onOffer: (on) => {
          view.setOffer(on);
        },
      });

      return { driver: () => driver };
    },
    {
      onShow: (inst) => {
        if (!linked) return inst.driver().start();
        inst.driver().offer();
        return undefined;
      },
      onHide: (inst) => {
        inst.driver().stop();
      },
      onQuit: (inst) => {
        inst.driver().teardown();
      },
    },
  );
  return {
    ...app,
    // A link can come from anybody, and a browser that allowed the camera once
    // does not ask again: the camera waits for a click.
    async openUrl(): Promise<void> {
      linked = true;
      try {
        await app.show();
      } finally {
        linked = false;
      }
    },
  };
}
