// boxed-driver.ts — main-thread shell for the BoxedWine worker (Phase 0 framed).
// One OffscreenCanvas transferred into the worker; pixels paint in a toolkit
// host element. Implements the WineDriver surface so index.ts can swap engines.

import type { WineBootInput, WineCallbacks, WineDriver } from "../../wine-common.ts";

const VENDOR = new URL("../../../../../vendor/boxedwine/", import.meta.url).href;

export interface BoxedBootOpts {
  /** Override root FS zip (default boxedwine.zip / Wine6). */
  rootZip?: string;
  /** App content zip mounted as C:\files (e.g. ski32.zip). */
  appZip?: string;
  /** Guest exe name inside the app zip / working dir. */
  program?: string;
  resolution?: string;
  sound?: boolean;
}

export function createBoxedWineDriver(
  hostEl: unknown,
  callbacks: WineCallbacks,
  bootOpts: BoxedBootOpts = {},
): WineDriver {
  const host = hostEl as HTMLElement;
  host.replaceChildren();
  host.style.cssText =
    "position:relative;width:100%;height:100%;min-height:400px;background:#000;overflow:hidden;";

  const canvas = document.createElement("canvas");
  canvas.width = 800;
  canvas.height = 600;
  canvas.style.cssText =
    "display:block;width:100%;height:100%;image-rendering:pixelated;background:#000;outline:0;";
  canvas.tabIndex = -1;
  canvas.oncontextmenu = (e) => e.preventDefault();
  host.appendChild(canvas);

  let worker: Worker | null = null;
  let running = false;
  let booted = false;

  function teardown(): void {
    running = false;
    if (worker) {
      try {
        worker.postMessage({ type: "quit" });
      } catch {
        /* ignore */
      }
      try {
        worker.terminate();
      } catch {
        /* ignore */
      }
      worker = null;
    }
  }

  async function boot(input: WineBootInput): Promise<void> {
    if (booted) return;
    booted = true;
    callbacks.onStatus("Starting BoxedWine…");

    // Phase 0: prefer explicit bootOpts (SkiFree spike). Fall back to wrapping
    // the caller's exe bytes as an in-memory app zip later (Phase 1).
    const program = bootOpts.program || input.name;
    const appZip = bootOpts.appZip || "";
    if (!appZip && !bootOpts.program) {
      // No app zip yet for arbitrary PE — Phase 0 only runs packaged demos.
      callbacks.onStatus("BoxedWine Phase 0: packaged demos only (try SkiFree).");
      throw new Error(
        "BoxedWine Phase 0 cannot mount arbitrary .exe yet — launch a packaged demo (SkiFree).",
      );
    }

    const offscreen = canvas.transferControlToOffscreen();
    worker = new Worker(new URL("./boxed-worker.ts", import.meta.url));
    worker.onmessage = (ev: MessageEvent) => {
      const msg = ev.data || {};
      if (msg.type === "status") callbacks.onStatus(String(msg.message || ""));
      else if (msg.type === "ready") {
        running = true;
        callbacks.onAdopted();
        callbacks.setTitle(program);
      } else if (msg.type === "fatal") {
        running = false;
        callbacks.onStatus("Fatal: " + msg.message);
        void import("../../../../dialog.ts").then(({ alertDialog }) =>
          alertDialog(String(msg.message || "BoxedWine crashed"), { title: "BoxedWine" }),
        );
      } else if (msg.type === "exited") {
        running = false;
      }
    };
    worker.onerror = (e) => {
      running = false;
      callbacks.onStatus("Worker error: " + (e.message || "unknown"));
    };

    worker.postMessage(
      {
        type: "boot",
        canvas: offscreen,
        vendorBase: VENDOR,
        rootZip: bootOpts.rootZip || "boxedwine.zip",
        appZip,
        program,
        resolution: bootOpts.resolution || "800x600",
        sound: bootOpts.sound === true,
      },
      [offscreen],
    );
  }

  return {
    boot,
    requestClose(): boolean {
      teardown();
      return false;
    },
    teardown,
    isRunning: () => running,
  };
}
