// boxed-driver.ts — main-thread shell for the BoxedWine worker.
// Phase 0: framed OffscreenCanvas. Phase 1 TCP: netSab → createSockServicer
// → vnet.hostConnect (same SAB codec as wine-assembly winsock).

import type { WineBootInput, WineCallbacks, WineDriver } from "../../wine-common.ts";
import {
  createSockSab,
  createSockServicer,
  type NetBackend,
  type SockServicer,
} from "../../worker/winsock.ts";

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

function makeHostBackend(): NetBackend {
  let seam: Promise<typeof import("../../../../vnet/index.ts")> | null = null;
  return {
    async connect(host, port) {
      seam ??= import("../../../../vnet/index.ts");
      const vnet = await seam;
      // Ensure the LAN stack is up so hostConnect can hairpin to shell-server
      // (10.0.2.1 / localhost). WAN uplink is optional for LAN destinations.
      if (!vnet.isEnabled()) {
        await vnet.enable({ persist: false });
      }
      return vnet.hostConnect(host, port);
    },
  };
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
  let netServicer: SockServicer | null = null;

  function teardown(): void {
    running = false;
    try {
      netServicer?.closeAll();
    } catch {
      /* ignore */
    }
    netServicer = null;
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

    const program = bootOpts.program || input.name;
    const appZip = bootOpts.appZip || "";
    if (!appZip && !bootOpts.program) {
      callbacks.onStatus("BoxedWine Phase 0: packaged demos only (try SkiFree).");
      throw new Error(
        "BoxedWine Phase 0 cannot mount arbitrary .exe yet — launch a packaged demo (SkiFree).",
      );
    }

    const netSab = createSockSab();
    netServicer = createSockServicer(netSab, makeHostBackend());

    const offscreen = canvas.transferControlToOffscreen();
    worker = new Worker(new URL("./boxed-worker.ts", import.meta.url));
    worker.onmessage = (ev: MessageEvent) => {
      const msg = ev.data || {};
      if (msg.type === "status") callbacks.onStatus(String(msg.message || ""));
      else if (msg.type === "ready") {
        running = true;
        callbacks.onAdopted();
        callbacks.setTitle(program);
      } else if (msg.type === "go" && msg.drive === "net") {
        void netServicer?.service().catch((err) => {
          console.error("[boxedwine] net servicer error", err);
        });
      } else if (msg.type === "heartbeat") {
        // Watchdog feed for long blocking recv — no-op for now (no hang detector).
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
        programArgs: input.args || "",
        resolution: bootOpts.resolution || "800x600",
        sound: bootOpts.sound === true,
        netSab,
        bwNetDebug: localStorage.getItem("cb.wine.bwNetDebug") === "1",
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
