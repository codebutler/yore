import { Menu } from "../../sdk/gui/toolkit.ts";
import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { desktopEnvironment } from "../../sdk/system/environment.ts";
// Egg — a virtual pet you raise from an egg, on the sdk/gui toolkit. DOM-free
// lifecycle (the no-DOM gate): windowing goes through toolkitApp; the whole
// skeuomorphic shell is a retained LcdDevice whose screen accepts closed scene
// primitives. The sim, alerts, and tray icon are the running app's background services (started on first show,
// stopped on quit) so the pet keeps decaying / beeping whether or not the
// window is open. Tray-resident singleton (noTaskButton + trayId + hideOnClose),
// the exact shape of Butler's toolkit port.

import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { toggleAppVisibility, quitApp } from "../../sdk/system/apps.ts";
import { openContextMenu } from "../../sdk/gui/menu.ts";
import * as tray from "../../sdk/system/tray.ts";
import { hasState, newEggState, setState } from "./state.ts";
import { ensureSimRunning, runTickNow, stopSim } from "./sim.ts";
import { startAlerts, stopAlerts } from "./alerts.ts";
import { buildEggView, type EggView } from "./view.ts";

const TRAY_ID = "egg";

export function create(context: AppFactoryContext) {
  const app = toolkitApp<EggView>(
    context,
    {
      app: "egg",
      title: "Egg",
      singleton: true,
      minimized: true,
      noResize: true,
      noMaximize: true,
      noTaskButton: true, // tray-only — minimize FLIPs to the tray icon
      trayId: TRAY_ID,
      hideOnClose: true, // × hides so the pet keeps living in the tray (issue #90)
    },
    (window) => buildEggView(window),
    {
      onShow: (view) => onShow(view),
      onHide: (view) => view.stopRender(),
      onQuit: (view) => onQuit(view),
    },
  );

  function ensureTrayIcon(): void {
    tray.add({
      id: TRAY_ID,
      label: "Egg",
      icon: "px-egg",
    });
    tray.onClick(TRAY_ID, () => void toggleAppVisibility("egg"));
    tray.onContextMenu(TRAY_ID, (e) =>
      openContextMenu(
        e.x,
        e.y,
        new Menu().add(new Menu("Quit").onClick(() => void quitApp("egg"))),
        desktopEnvironment(),
      ),
    );
  }

  function onShow(view: EggView): void {
    ensureTrayIcon();
    // Seed an egg the first time the page is ever loaded. From this point on
    // the pet exists whether or not the user has opened the window.
    if (!hasState()) setState(newEggState(Date.now()));
    // Bring the simulation + alerts online. They run in the background
    // regardless of window visibility — the LCD just visualizes them.
    ensureSimRunning();
    startAlerts();
    runTickNow();
    view.paint();
    view.startRender();
  }

  function onQuit(view: EggView): void {
    view.stopRender();
    stopSim();
    stopAlerts();
    tray.remove(TRAY_ID);
    view.dispose();
  }

  return { show: app.show, hide: app.hide, isVisible: app.isVisible, onQuit: app.onQuit };
}
