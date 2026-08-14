// guest-services.js — the desktop's built-in host services on the virtual LAN.
//
// Whenever the virtual network is up, the gateway offers more than DHCP/DNS:
//   • :80   — Surf HTTP (js/net-web/proxy.ts): directory + name-based vhosts
//             on IPv4/LAN ULA (yore6 :80 stays on the divert path)
//   • :564  — the 9P VFS export (js/ninep-tcp.js): a guest mounts pc's real
//             filesystem with the stock tcp transport —
//             mount -t 9p -o trans=tcp,port=564,version=9p2000.L <gateway> /mnt/yore
//   • :1024 — the /Ctl desktop-control bridge (js/guest-ctl/tcp.js):
//             OPEN / NOTIFY / CLIPGET / CLIPSET, nc-able.
// This is what turns "guests have IP addresses" (issue #275) into full
// guest/host integration for the Machines app — any guest OS with a TCP stack
// gets the same VFS + desktop seams the wasm Linux guest reaches over
// virtio-9p/vsock, with no paravirtual device model.
//
// Called (dynamically imported) by js/vnet/index.js enable(); registration is
// idempotent. The 9P server + VFS load lazily on the first guest connection so
// bringing the LAN up doesn't pull them in.

import { serveCtlTcp } from "./guest-ctl/tcp.ts";
import { CTL_PORT, type CtlSeams } from "./guest-ctl/protocol.ts";
import { serveNinePTcp, NINEP_TCP_PORT } from "./ninep-tcp.ts";
import { openApp, APPS } from "./app-registry.ts";
import { openEntry } from "./file-opener.ts";
import { copyText, getClipboardText } from "./clipboard.ts";
import { notify } from "./notify.ts";
import * as vfs from "./vfs/index.ts";
import { unregisterService } from "./vnet/services.ts";

let registered = false;
/** In-flight first registration — concurrent callers await the same promise. */
let registering: Promise<void> | null = null;

/** Port claimed by ensureGatewayHttpListen (js/net-web/proxy.ts). */
const SURF_HTTP_PORT = 80;

/** Test-only: undo ensureGuestServices so later files can re-register. */
export async function resetGuestServicesForTests(): Promise<void> {
  registered = false;
  registering = null;
  unregisterService(CTL_PORT);
  unregisterService(NINEP_TCP_PORT);
  unregisterService(SURF_HTTP_PORT);
  // Clear the proxy module's listen memo (best-effort — may be unloaded).
  try {
    const { resetGatewayHttpListenForTests } = await import("./net-web/proxy.ts");
    resetGatewayHttpListenForTests();
  } catch {
    /* ignore */
  }
  try {
    const { resetGatewayBuzzListenForTests } = await import("./buzz/proxy/index.ts");
    resetGatewayBuzzListenForTests();
  } catch {
    /* ignore */
  }
}

// ---- The shared 9P server + cid namespace -------------------------------
//
// ONE server instance (lazy — ~1k lines of protocol code a session with no 9P
// client never needs) backs every transport: the TCP :564 export below AND the
// Machines backend's virtio-9p mounts (js/apps/machines/backends/v86.ts, issue
// #428-B). createNinePServer isolates per-connection state (negotiated msize +
// fid namespace) by cid, so every consumer MUST draw cids from the one
// allocator here — a transport that numbers its own connections from 1 would
// silently share fid namespaces with another transport's connection 1.

let nextCid = 1;

/** Allocate a connection id unique across ALL 9P transports this session. */
export function allocCid() {
  return nextCid++;
}

/** @type {Promise<{ handle: (b: Uint8Array, cid: number) => Promise<Uint8Array> }> | null} */
let serverPromise: Promise<{ handle: (b: Uint8Array, cid: number) => Promise<Uint8Array> }> | null =
  null;

/**
 * The lazily-constructed shared 9P server (bytes-in/bytes-out, cid-isolated).
 * Safe to call before any transport is up — construction happens on the first
 * handled frame.
 * @returns {{ handle: (b: Uint8Array, cid: number) => Promise<Uint8Array> }}
 */
export function getNinePServer(): { handle: (b: Uint8Array, cid: number) => Promise<Uint8Array> } {
  return lazyServer;
}

const lazyServer = {
  /** @param {Uint8Array} bytes @param {number} cid */
  async handle(bytes: Uint8Array, cid: number) {
    serverPromise ||= import("../vendor/linux-wasm/runtime/ninep/server.js").then(
      ({ createNinePServer }) => createNinePServer({ vfs, msize: 512 * 1024 }),
    );
    return (await serverPromise).handle(bytes, cid);
  },
};

/** /Ctl seams for LAN guests — same contract as the Linux app's vsock seams
 *  (js/guest-ctl/protocol.js CtlSeams), branded "Guest" since any VM on the
 *  bridge may be the caller. Exported as `buildGuestCtlSeams` so the Machines
 *  QEMU backend's vsock /Ctl transport (#644) binds the SAME desktop seams the
 *  TCP transport does — one behaviour, two transports. */
export function buildGuestCtlSeams(): CtlSeams {
  return buildSeams();
}

function buildSeams(): CtlSeams {
  return {
    openApp: (id: string) => openApp(id),
    openPath: async (p: string) => {
      // Guests typically mount the 9P export at /mnt/yore; accept both that
      // prefix and a bare pc VFS path.
      const path = p.startsWith("/mnt/yore/")
        ? p.slice("/mnt/yore".length)
        : p === "/mnt/yore"
          ? "/"
          : p;
      const entry = await vfs.stat(path);
      if (entry) await openEntry(entry);
      else notify(`Can't open "${p}" — not found`, { title: "Guest" });
    },
    isAppId: (s: string) => Object.hasOwn(APPS, s),
    getClipboard: () => getClipboardText(),
    setClipboard: (s: string) => copyText(s),
    notify: (s: string) => notify(s, { title: "Guest" }),
  };
}

/**
 * Register the built-in LAN services (idempotent). Listeners actually start
 * when vnet attaches them to a live stack. Async so the Surf HTTP :80
 * registration completes before attachAll runs.
 */
export async function ensureGuestServices() {
  if (registered) return;
  if (registering) return registering;
  registering = (async () => {
    serveCtlTcp(buildSeams());

    // TCP transport over the shared server; cids come from the shared allocator
    // so they can never collide with a virtio-9p mount's cid.
    serveNinePTcp(lazyServer, { allocCid });

    // Surf HTTP on gateway :80 (IPv4 + LAN ULA). Dynamic import keeps this
    // module free of a static net-web edge at load time — same pattern as
    // vnet → guest-services itself. Awaited so attachAll sees the registration.
    try {
      const { ensureGatewayHttpListen } = await import("./net-web/proxy.ts");
      ensureGatewayHttpListen();
    } catch (err) {
      console.warn("guest-services: Surf HTTP listen failed:", err);
    }
    try {
      const { ensureGatewayBuzzListen } = await import("./buzz/proxy/index.ts");
      ensureGatewayBuzzListen();
    } catch (err) {
      console.warn("guest-services: Buzz IRC/OSCAR listen failed:", err);
    }
    registered = true;
  })();
  await registering;
}
