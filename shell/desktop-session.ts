import { screensaverActive } from "../sdk/system/screensaver/internal/active.ts";
import type { Surface } from "../sdk/gui/toolkit.ts";
import { createDesktopBackground } from "./desktop/blueprint.ts";
import { createVignette } from "./desktop/vignette.ts";
import type { UiEnvironment } from "../sdk/platform/ui-environment.ts";
import type { AppRuntime } from "../sdk/system/apps/internal/app-runtime.ts";
import { createStartMenu, type StartMenuDependencies } from "./taskbar/start-menu-instance.ts";
import {
  createTaskButtons,
  type TaskButtonsDependencies,
} from "./taskbar/task-buttons-instance.ts";
import { createTaskbar, type TaskbarDependencies } from "./taskbar/composition.ts";
import {
  createQuickLaunchInstance,
  type QuickLaunchDependencies,
} from "./taskbar/quick-launch-instance.ts";
import { createClock, type ClockDependencies } from "./taskbar/clock-instance.ts";
import { createShowDesktop } from "./taskbar/show-desktop-instance.ts";

import { createTrayInstance, type TrayDependencies } from "./taskbar/tray-instance.ts";
import { installGameActivityObserver } from "../sdk/system/awareness/internal/game-activity.ts";

export interface DesktopSessionServices {
  startMenu: Omit<
    StartMenuDependencies,
    "isQlPinned" | "findPinByTarget" | "pinToQuickLaunch" | "unpinFromQuickLaunch"
  >;
  quickLaunch: QuickLaunchDependencies;
  taskButtons: Omit<
    TaskButtonsDependencies,
    | "isQlPinned"
    | "findPinByTarget"
    | "pinToQuickLaunch"
    | "unpinFromQuickLaunch"
    | "toggleShowDesktop"
    | "viewport"
    | "onWindowResize"
  >;
  clock: ClockDependencies;
  tray: TrayDependencies;
  showDesktop: Parameters<typeof createShowDesktop>[0];
  taskbar: Omit<
    TaskbarDependencies,
    | "createQuickLaunch"
    | "createTaskButtons"
    | "createTray"
    | "createClock"
    | "createShowDesktop"
    | "closeStartMenu"
    | "initStartMenu"
    | "positionQuickLaunchRoot"
    | "startMenuOpen"
    | "toggleStartMenu"
  >;
}

/** Own the shared shell components beside this desktop's runtime and services. */
export interface DesktopSessionOptions {
  environment: UiEnvironment;
  runtime: AppRuntime;
  services: DesktopSessionServices;
}

export function createDesktopSession({ environment, runtime, services }: DesktopSessionOptions) {
  let disposed = false;
  const cleanups: (() => void)[] = [];
  function dispose() {
    if (disposed) return;
    disposed = true;
    const failures: unknown[] = [];
    for (const cleanup of cleanups.splice(0).reverse()) {
      try {
        cleanup();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw new AggregateError(failures, "Desktop shell disposal failed");
  }
  try {
    const quickLaunch = createQuickLaunchInstance(services.quickLaunch);
    cleanups.push(quickLaunch.dispose);
    const pins = {
      isQlPinned: quickLaunch.isPinned,
      findPinByTarget: quickLaunch.findPinByTarget,
      pinToQuickLaunch: quickLaunch.pinToQuickLaunch,
      unpinFromQuickLaunch: quickLaunch.unpinFromQuickLaunch,
    };
    const menu = createStartMenu({ ...services.startMenu, ...pins });
    cleanups.push(menu.dispose);
    const showDesktop = createShowDesktop(services.showDesktop);
    cleanups.push(() => {
      showDesktop.button.dispose();
    });
    const tray = createTrayInstance(services.tray);
    cleanups.push(tray.dispose);
    const background = createDesktopBackground(environment);
    cleanups.push(() => {
      background.dispose();
    });
    const vignette = createVignette(environment);
    cleanups.push(() => {
      vignette.dispose();
    });
    const bar: Surface = createTaskbar({
      ...services.taskbar,
      ...menu,
      createQuickLaunch: quickLaunch.createQuickLaunch,
      createTray: tray.createTray,
      createTaskButtons: () =>
        createTaskButtons({
          ...services.taskButtons,
          ...pins,
          toggleShowDesktop: showDesktop.toggle,
          viewport: environment.services.geometry.read,
          onWindowResize: environment.services.geometry.subscribe,
        }),
      createClock: () => createClock(services.clock),
      createShowDesktop: () => showDesktop.button,
    });
    cleanups.push(() => {
      bar.dispose();
    });
    cleanups.push(screensaverActive.on((active) => bar.hidden(active)));
    cleanups.push(environment.services.geometry.subscribe(menu.closeStartMenu));
    cleanups.push(
      installGameActivityObserver({
        appsById: runtime.APPS,
        listSemanticWindows: services.taskButtons.listSemanticWindows,
        onWindowsChanged: services.taskButtons.onWindowsChanged,
      }),
    );
    return { dispose, menu, quickLaunch, finishBootstrap: tray.finishBootstrap };
  } catch (error) {
    try {
      dispose();
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], "Desktop shell setup failed");
    }
    throw error;
  }
}
