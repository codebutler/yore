// A UI environment with no screen: a recording renderer, a manual
// scheduler, fixed geometry and preferences. `recordingEnvironment` (the
// behavioral tests' host) is one; `createSandboxEnvironment` is the one a
// headless run lives in at runtime — Wrench's Tests panel and its design
// preview — so that what a program or a test builds there reaches the
// sandbox's host services and never the page's desktop.

import { promiseFrom } from "../../std/promise.ts";
import { RecordingRenderer } from "../widget-kernel.ts";
import { UiEnvironment } from "../../platform/ui-environment.ts";
import { ManualUiScheduler } from "../../platform/ui-scheduler.ts";
import { UiKeyboard } from "../../platform/ui-keyboard.ts";
import { themePalette } from "../../platform/theme-palette.ts";
import { widgetKernel } from "./widget-kernel-access.ts";
import {
  attachHostServices,
  memoryWidgetState,
  type FileHost,
  type WidgetStateStore,
  type WindowShowRequest,
} from "./host-services.ts";
import { windowSystem, type Window } from "./widgets/window.ts";

/** A screenless environment, its host services not yet attached. Roots it
 *  mounts go on `renderer`; `links` keeps every href a widget opened. */
export function screenlessEnvironment(width = 320, reducedMotion = true) {
  const renderer = new RecordingRenderer();
  const scheduler = new ManualUiScheduler();
  const keyboard = new UiKeyboard();
  const links: string[] = [];
  const environment = new UiEnvironment(
    {
      geometry: { read: () => ({ width, height: 240, scale: 1 }), subscribe: () => () => {} },
      preferences: {
        read: () => ({ palette: themePalette("light"), colorScheme: "light", reducedMotion }),
        subscribe: () => () => {},
      },
      scheduler,
      keyboard,
      assets: {
        read: () => {
          return promiseFrom(() => {
            throw new Error("No recording host assets");
          });
        },
      },
      fonts: { ready: async () => {} },
      links: { open: (href) => links.push(href) },
    },
    (root, owner, options) => widgetKernel(root).mount(renderer, "recording", owner, options),
    () => {
      scheduler.dispose();
      keyboard.dispose();
    },
  );
  return { environment, renderer, scheduler, keyboard, links };
}

const NOWHERE = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
/** Nothing scrolls on a screen with no layout. */
const NO_SCROLL = {
  overflowX: "visible",
  overflowY: "visible",
  scrollLeft: 0,
  scrollTop: 0,
  clientWidth: 0,
  clientHeight: 0,
  scrollWidth: 0,
  scrollHeight: 0,
} as const;

/** `renderer`, answering a layout query nothing was queued for (its
 *  `commandResults`) as a screen with no layout would: a measurement is an
 *  empty box at the origin, and nothing scrolls. A popover or quick open
 *  places itself by measuring, and a program's `focus()` reveals the control
 *  through both; with no answer they would fail where the desktop's work. */
export function answeringMeasures<T>(renderer: RecordingRenderer<T>): RecordingRenderer<T> {
  const command = renderer.command.bind(renderer);
  renderer.command = (tree, request) => {
    const result = command(tree, request);
    if (result.type !== "none") return result;
    if (request.type === "measure" || request.type === "measure-layout")
      return { type: "rect", rect: NOWHERE };
    if (request.type === "scroll-metrics") return { type: "scroll-metrics", metrics: NO_SCROLL };
    if (request.type === "read-text-selection") return { type: "text-selection", selection: null };
    return result;
  };
  return renderer;
}

/** A window shown in a sandbox: mounted on a recording renderer of its own,
 *  so a test can read its tree and send it input. */
export interface SandboxWindow {
  readonly window: Window;
  readonly request: WindowShowRequest;
  readonly renderer: RecordingRenderer;
}

export interface SandboxEnvironmentOptions {
  /** The files its widgets read (`Image.file`, FileList, FolderList).
   *  Absent: none — they show nothing. */
  readonly files?: FileHost;
  /** Where its widgets keep their state. Absent: in memory, for its life. */
  readonly widgetState?: WidgetStateStore;
  /** Hears each window as it is shown. */
  readonly onWindow?: (shown: SandboxWindow) => void;
}

/**
 * A headless run's own UI environment. Its host services: windows shown in
 * it are mounted in it (each on its own recording renderer) and kept, with
 * their titlebar menus; widget state is in memory; files are the given
 * ones. There is no float host (a DockLayout there offers no Float) and no
 * engine, web or PDF sessions (those widgets report unavailable). Disposing
 * it unmounts its windows and every root it mounted; a window shown after
 * that throws.
 */
export function createSandboxEnvironment(options: SandboxEnvironmentOptions = {}) {
  const made = screenlessEnvironment();
  const { environment } = made;
  answeringMeasures(made.renderer);
  /** Every window shown, in order. */
  const windows: SandboxWindow[] = [];
  attachHostServices(environment, {
    windows: {
      present(window, request) {
        if (environment.disposed) throw new Error("the sandbox has ended: there is no window host");
        const renderer = answeringMeasures(new RecordingRenderer());
        environment.ownMount(window, widgetKernel(window).mount(renderer, "window", environment));
        // Shown, as the window system shows it (a hidden window takes no input).
        windowSystem(window).setVisibility(true);
        const shown = { window, request, renderer };
        windows.push(shown);
        options.onWindow?.(shown);
      },
    },
    widgetState: options.widgetState ?? memoryWidgetState(),
    ...(options.files ? { files: options.files } : {}),
  });
  return { ...made, windows };
}
