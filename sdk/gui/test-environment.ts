import type {
  WindowFrameAuthoredGeometry,
  WindowFrameLength,
} from "../platform/renderer/window-frame-contract.ts";
import { RecordingRenderer } from "./widget-kernel.ts";
import { UiEnvironment } from "../platform/ui-environment.ts";
import { ManualUiScheduler } from "../platform/ui-scheduler.ts";
import { UiKeyboard } from "../platform/ui-keyboard.ts";
import { themePalette } from "../platform/theme-palette.ts";
import { widgetKernel } from "./internal/widget-kernel-access.ts";
import {
  attachHostServices,
  memoryWidgetState,
  type FileHost,
  type SessionHost,
  type UiHostServices,
  type WindowHost,
  type WindowShowRequest,
} from "./internal/host-services.ts";
import type { Window } from "./internal/widgets/window.ts";
import type { Menu } from "./internal/menu-tree.ts";
import type { FileEntry } from "./internal/file-rows.ts";
import type { EngineSessionFactory, WebContentSessionFactory } from "./internal/engine-sessions.ts";
import type { PdfEngine } from "../platform/pdf.ts";

/** A window host that keeps what it is asked to show, and shows nothing. */
export function recordingWindowHost() {
  /** Every window presented, in order, with what it asked for. */
  const presented: { window: Window; request: WindowShowRequest }[] = [];
  /** Each presented window's titlebar menu, as last set. */
  const menus = new Map<Window, Menu | null>();
  const host: WindowHost = {
    present: (window, request) => void presented.push({ window, request }),
    titleMenu: (window, menu) => void menus.set(window, menu),
  };
  return { host, presented, menus };
}

export interface TestSessionHostOptions {
  /** Engine session factories by identity. */
  readonly engines?: Readonly<Record<string, EngineSessionFactory>>;
  readonly webContent?: WebContentSessionFactory;
  readonly pdf?: PdfEngine;
}

/** A session host offering exactly the given engines; everything else none. */
export function testSessionHost(options: TestSessionHostOptions = {}): SessionHost {
  return {
    engine: (kind) => options.engines?.[kind] ?? null,
    webContent: () => options.webContent ?? null,
    pdf: () => options.pdf ?? null,
  };
}

/** A file host over a fixed tree of folders (path → entries) and file URLs
 *  (path → URL); a path in neither lists nothing and has no URL. */
export function testFileHost(
  folders: Readonly<Record<string, readonly FileEntry[]>> = {},
  urls: Readonly<Record<string, string>> = {},
): FileHost {
  return {
    listFolder: async (path) => folders[path] ?? [],
    fileUrl: async (path) => urls[path] ?? null,
  };
}

export interface RecordingEnvironmentOptions {
  /** The host services to attach. Absent: a sandbox's — in-memory widget
   *  state and recorded windows, nothing else. Null: none, so the test can
   *  attach its own. */
  readonly host?: UiHostServices | null;
}

/** Deterministic recording host for behavioral tests; never a runtime fallback. */
export function recordingEnvironment(
  width = 320,
  reducedMotion = true,
  options: RecordingEnvironmentOptions = {},
) {
  const renderer = new RecordingRenderer();
  const scheduler = new ManualUiScheduler();
  const keyboard = new UiKeyboard();
  /** Every href a widget opened through the environment, in order. */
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
        read: async () => {
          throw new Error("No recording host assets");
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
  const windows = recordingWindowHost();
  const host =
    options.host === undefined
      ? { windows: windows.host, widgetState: memoryWidgetState() }
      : options.host;
  if (host) attachHostServices(environment, host);
  return { environment, renderer, scheduler, keyboard, links, windows };
}

/** Recording host with explicit window geometry for lifecycle/composition tests.
 * This models geometry commands, not browser chrome or retained text layout. */
export function recordingWindowEnvironment(
  width = 320,
  height = 240,
  options: RecordingEnvironmentOptions = {},
) {
  const host = recordingEnvironment(width, true, options);
  const original = host.renderer.command.bind(host.renderer);
  const geometry = new WeakMap<object, Map<number, WindowFrameAuthoredGeometry>>();
  const pixels = (value: WindowFrameLength, extent: number, initial: number): number =>
    value === null ? initial : typeof value === "number" ? value : (extent * value.value) / 100;
  host.renderer.command = (tree, command) => {
    const result = original(tree, command);
    if (command.type !== "window-frame" || result.type !== "none") return result;
    let windows = geometry.get(tree);
    if (!windows) geometry.set(tree, (windows = new Map()));
    const current = windows.get(command.id) ?? {
      left: null,
      top: null,
      width: null,
      height: null,
      zIndex: null,
    };
    const operation = command.command;
    if (operation.type === "set-geometry")
      windows.set(command.id, { ...current, ...operation.geometry });
    if (operation.type === "set-body-size")
      windows.set(command.id, { ...current, width: operation.width, height: operation.height });
    if (operation.type === "read-authored-geometry")
      return { type: "window-frame", result: { type: "authored-geometry", geometry: current } };
    if (operation.type === "read-frame")
      return {
        type: "window-frame",
        result: {
          type: "frame",
          frame: {
            left: pixels(current.left, width, 0),
            top: pixels(current.top, height, 0),
            width: pixels(current.width, width, width),
            height: pixels(current.height, height, height),
          },
        },
      };
    return result;
  };
  return host;
}
