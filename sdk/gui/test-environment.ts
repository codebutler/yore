import { promiseFrom } from "../std/promise.ts";
import type {
  WindowFrameAuthoredGeometry,
  WindowFrameLength,
} from "../platform/renderer/window-frame-contract.ts";
import { screenlessEnvironment } from "./internal/sandbox-environment.ts";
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
import type { FileEntry } from "./internal/file-rows.ts";
import type { EngineSessionFactory, WebContentSessionFactory } from "./internal/engine-sessions.ts";
import type { PdfEngine } from "../platform/pdf.ts";

/** A window host that keeps what it is asked to show, and shows nothing. */
export function recordingWindowHost() {
  /** Every window presented, in order, with what it asked for. */
  const presented: { window: Window; request: WindowShowRequest }[] = [];
  const host: WindowHost = {
    present: (window, request) => void presented.push({ window, request }),
  };
  return { host, presented };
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
  named: Readonly<Record<string, string>> = {},
): FileHost {
  return {
    listFolder: (path) => promiseFrom(() => folders[path] ?? []),
    fileUrl: (path) => promiseFrom(() => urls[path] ?? null),
    folder: (name) => {
      const path = named[name];
      if (path === undefined) throw new Error(`ENOTSUP: no folder named ${name}`);
      return path;
    },
  };
}

export interface RecordingEnvironmentOptions {
  /** The host services to attach. Absent: a sandbox's — in-memory widget
   *  state and recorded windows, nothing else. Null: none, so the test can
   *  attach its own. */
  readonly host?: UiHostServices | null;
  /** The host's reduced-motion preference (`recordingWindowEnvironment`
   *  only; default true, so motion settles at once). */
  readonly reducedMotion?: boolean;
}

/** Deterministic recording host for behavioral tests; never a runtime fallback. */
export function recordingEnvironment(
  width = 320,
  reducedMotion = true,
  options: RecordingEnvironmentOptions = {},
) {
  const made = screenlessEnvironment(width, reducedMotion);
  const windows = recordingWindowHost();
  const host =
    options.host === undefined
      ? { windows: windows.host, widgetState: memoryWidgetState() }
      : options.host;
  if (host) attachHostServices(made.environment, host);
  return { ...made, windows };
}

/** Recording host with explicit window geometry for lifecycle/composition tests.
 * This models geometry commands, not browser chrome or retained text layout. */
export function recordingWindowEnvironment(
  width = 320,
  height = 240,
  options: RecordingEnvironmentOptions = {},
) {
  const host = recordingEnvironment(width, options.reducedMotion ?? true, options);
  const original = host.renderer.command.bind(host.renderer);
  const geometry = new WeakMap<object, Map<number, WindowFrameAuthoredGeometry>>();
  const pixels = (value: WindowFrameLength, extent: number, initial: number): number =>
    value === null ? initial : typeof value === "number" ? value : (extent * value.value) / 100;
  host.renderer.command = (tree, command) => {
    const result = original(tree, command);
    if (command.type !== "window-frame" || result.type !== "none") return result;
    let windows = geometry.get(tree);
    if (!windows) geometry.set(tree, (windows = new Map<number, WindowFrameAuthoredGeometry>()));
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
