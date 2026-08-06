// Egg — a virtual pet you raise from an egg, on the sdk/gui toolkit. DOM-free
// lifecycle (the no-DOM gate): windowing goes through toolkitApp; the whole
// skeuomorphic LCD device (canvas + A/B/C buttons) lives behind a `.hostEl()`
// host owned by egg-window.ts (a DOM-free driver behind the sdk/platform seams,
// zero `any`); the sim, alerts, and
// tray icon are the running app's background services (started on first show,
// stopped on quit) so the pet keeps decaying / beeping whether or not the
// window is open. Tray-resident singleton (noTaskButton + trayId + hideOnClose),
// the exact shape of Butler's toolkit port.

import { toolkitApp } from "../../gui-app.ts";
import { toggleAppVisibility, quitApp } from "../../app-registry.ts";
import { openContextMenu } from "../../../sdk/gui/menu.ts";
import * as tray from "../../taskbar/tray.ts";
import { hasState, newEggState, setState } from "./state.ts";
import { ensureSimRunning, runTickNow, stopSim } from "./sim.ts";
import { startAlerts, stopAlerts } from "./alerts.ts";
import { buildEggView, type EggView } from "./view.ts";
import { createEggDriver, type EggDriver } from "./egg-window.ts";

const TRAY_ID = "egg";

export function create() {
  // One singleton window → one driver, held for the app's lifetime and cleared
  // in onQuit (the registry releases the create() instance then).
  let driver: EggDriver | null = null;

  const app = toolkitApp<EggView>(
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
    (chrome) => {
      const view = buildEggView(chrome, {
        onKeyDown: (e) => driver?.onKey(e) ?? false,
      });
      view.withDeviceHost((el) => {
        driver = createEggDriver(el, {
          activate: () => chrome.activate(),
        });
      });
      return view;
    },
    {
      onShow: () => onShow(),
      onHide: () => driver?.stopRender(),
      onQuit: (view) => onQuit(view),
    },
  );

  function ensureTrayIcon(): void {
    tray.add({
      id: TRAY_ID,
      label: "Egg",
      icon: "px-egg",
      onClick: () => void toggleAppVisibility("egg"),
      onContextMenu: (e: { clientX: number; clientY: number }) =>
        openContextMenu(e.clientX, e.clientY, [{ label: "Quit", action: () => quitApp("egg") }]),
    });
  }

  function onShow(): void {
    ensureTrayIcon();
    // Seed an egg the first time the page is ever loaded. From this point on
    // the pet exists whether or not the user has opened the window.
    if (!hasState()) setState(newEggState(Date.now()));
    // Bring the simulation + alerts online. They run in the background
    // regardless of window visibility — the LCD just visualizes them.
    ensureSimRunning();
    startAlerts();
    runTickNow();
    driver?.paint();
    driver?.startRender();
  }

  function onQuit(view: EggView): void {
    driver?.stopRender();
    stopSim();
    stopAlerts();
    tray.remove(TRAY_ID);
    driver = null;
    view.dispose();
  }

  return { show: app.show, hide: app.hide, isVisible: app.isVisible, onQuit: app.onQuit };
}
