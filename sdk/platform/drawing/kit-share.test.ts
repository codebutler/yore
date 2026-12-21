// The page's compiled CanvasKit (kit-module.ts) belongs to drawing workers
// that run CanvasKit, and joins an attach only at their send boundary
// (post-surface-wire.ts). A host whose workers draw with their own Skia —
// the packaged and iOS executables, whose worker_threads guard refuses an
// attach that carries one — must never be sent it. Before #2894's fix the
// shared painter host added it to every attach once the compile had
// settled, so the first canvas drew and every later one was refused: Atlas
// stayed blank after Amp on the iOS desktop, or took the desktop down.

import { afterEach, expect, spyOn, test } from "bun:test";
import { spawnPainterWorker } from "./painter-worker-host.ts";
import { painterWorkers, type PainterWorkerInput } from "./painter-worker-factory.ts";
import { postSurfaceAttachment } from "./post-surface-wire.ts";
import type { SurfaceRequest } from "./thread.ts";
import { themePalette } from "../theme-palette.ts";

const size = { width: 20, height: 10, density: 1 };
const appearance = { colorScheme: "light", palette: themePalette("light") } as const;
const events = { picture() {}, committed() {}, idle() {} };
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

const restores: (() => void)[] = [];
afterEach(() => {
  for (const restore of restores.splice(0)) restore();
});

/** Counts CanvasKit compiles. A compile would be the bug, so it never
 *  settles to a module: a fake left in kit-module.ts's cache would reach the
 *  real CanvasKit workers of every later test in this process. */
function countCompiles() {
  const compile = spyOn(WebAssembly, "compileStreaming").mockImplementation(() =>
    Promise.reject(new Error("CanvasKit compiled for a host that does not use it")),
  );
  restores.push(() => {
    compile.mockRestore();
  });
  return compile;
}

test("a host whose painter workers draw with their own Skia is never sent CanvasKit (#2894)", async () => {
  const compile = countCompiles();
  const attaches: Record<string, unknown>[] = [];
  // The packaged host's painter factory: a worker_threads worker that draws
  // with the executable's Skia and refuses an attach carrying a kit, as
  // bun-launcher.ts's guard did.
  const create = spyOn(painterWorkers, "create").mockImplementation(() => {
    const controller = new AbortController();
    return {
      signal: controller.signal,
      dispose: () => {
        controller.abort();
        return Promise.resolve();
      },
      worker: {
        postMessage(message: PainterWorkerInput) {
          if (message.type !== "surface" || message.op !== "attach") return;
          const fields = { ...message } as Record<string, unknown>;
          attaches.push(fields);
          if ("kitModule" in fields) throw new Error("Native painter workers take no CanvasKit");
        },
        onMessage: () => () => {},
        onError: () => () => {},
        onExit: () => () => {},
        terminate: () => Promise.resolve(),
      },
    };
  });
  restores.push(() => {
    create.mockRestore();
  });
  const host = spawnPainterWorker("painter-program.ts");
  const errors: string[] = [];
  host.onError((message) => errors.push(message));
  try {
    const target = { type: "drawing-command-stream", displayPaced: true } as const;
    host.thread.attach(target, size, appearance, events);
    // The first attach used to start the compile; let it settle, as it had
    // by the time a second app opened.
    await settle();
    host.thread.attach(target, size, appearance, events);
    host.thread.attach(target, size, appearance, events);
    expect(attaches.map((attach) => "kitModule" in attach)).toEqual([false, false, false]);
    expect(errors).toEqual([]);
    expect(compile).not.toHaveBeenCalled();
  } finally {
    host.terminate();
  }
});

test("a painter host whose worker refuses a surface stops it instead of throwing", () => {
  const create = spyOn(painterWorkers, "create").mockImplementation(() => {
    const controller = new AbortController();
    return {
      signal: controller.signal,
      dispose: () => {
        controller.abort();
        return Promise.resolve();
      },
      worker: {
        postMessage(message: PainterWorkerInput) {
          if (message.type === "surface" && message.op === "attach")
            throw new Error("this host refuses the surface");
        },
        onMessage: () => () => {},
        onError: () => () => {},
        onExit: () => () => {},
        terminate: () => Promise.resolve(),
      },
    };
  });
  restores.push(() => {
    create.mockRestore();
  });
  const host = spawnPainterWorker("painter-program.ts");
  const errors: string[] = [];
  host.onError((message) => errors.push(message));
  let idled = 0;
  try {
    expect(() =>
      host.thread.attach({ type: "drawing-command-stream", displayPaced: true }, size, appearance, {
        ...events,
        idle: () => idled++,
      }),
    ).not.toThrow();
    expect(errors).toEqual(["this host refuses the surface"]);
    expect(idled).toBe(1);
  } finally {
    host.terminate();
  }
});

test("a CanvasKit worker's attach carries the page's compiled CanvasKit once it has one", async () => {
  // The real compile, from the checkout's vendor/canvaskit.
  const posted: Record<string, unknown>[] = [];
  const worker = {
    postMessage(message: object) {
      posted.push({ ...message } as Record<string, unknown>);
    },
  };
  const attach: Extract<SurfaceRequest, { op: "attach" }> = {
    type: "surface",
    op: "attach",
    surface: 1,
    target: { type: "drawing-command-stream", displayPaced: true },
    size,
    appearance,
    root: new URL("../../../", import.meta.url).href,
  };
  postSurfaceAttachment(worker, attach, []);
  for (let surface = 2; !(posted.at(-1)?.["kitModule"] instanceof WebAssembly.Module); surface++) {
    if (surface > 500) throw new Error("CanvasKit never compiled");
    await settle();
    postSurfaceAttachment(worker, { ...attach, surface }, []);
  }
  expect(posted.at(-1)?.["kitModule"]).toBeInstanceOf(WebAssembly.Module);
  expect(posted.every((message) => !("target" in message))).toBe(true);
}, 30_000);
