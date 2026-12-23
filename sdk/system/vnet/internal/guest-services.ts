// guest-services.js — the desktop's built-in host services on the virtual LAN.
//
// Whenever the virtual network is up, the gateway offers more than DHCP/DNS:
//   • :80   — Surf HTTP (sdk/system/web/internal/proxy.ts): directory + name-based vhosts
//             on IPv4/LAN ULA (yore6 :80 stays on the divert path)
//   • :564  — the 9P VFS export (sdk/system/vnet/internal/ninep-tcp.js): a guest mounts pc's real
//             filesystem with the stock tcp transport —
//             mount -t 9p -o trans=tcp,port=564,version=9p2000.L <gateway> /mnt/yore
//   • :1024 — the /Ctl desktop-control bridge (sdk/lib/emulator/internal/guest-ctl/tcp.js):
//             OPEN / NOTIFY / CLIPGET / CLIPSET, nc-able.
// This is what turns "guests have IP addresses" (issue #275) into full
// guest/host integration for the Machines app — any guest OS with a TCP stack
// gets the same VFS + desktop seams the wasm Linux guest reaches over
// virtio-9p/vsock, with no paravirtual device model.
//
// Called (dynamically imported) by sdk/system/vnet.js enable(); registration is
// idempotent. The 9P server + VFS load lazily on the first guest connection so
// bringing the LAN up doesn't pull them in.

import { promiseFrom } from "../../../std/promise.ts";
import { serveCtlTcp } from "./guest-ctl/tcp.ts";
import { CTL_PORT, type CtlSeams } from "./guest-ctl/protocol.ts";
import { serveNinePTcp, NINEP_TCP_PORT } from "./ninep-tcp.ts";
import { serveSocks5Tcp, SOCKS5_PORT } from "./socks5.ts";
import { APPS } from "../../apps.ts";
import { getClipboardText } from "../../clipboard.ts";
import { unregisterService } from "./services.ts";

let registered = false;
/** In-flight first registration — concurrent callers await the same promise. */
let registering: Promise<void> | null = null;

/** Test-only: undo ensureGuestServices so later files can re-register. */
export function resetGuestServicesForTests(): Promise<void> {
  return promiseFrom(() => {
    registered = false;
    registering = null;
    unregisterService(CTL_PORT);
    unregisterService(NINEP_TCP_PORT);
    unregisterService(SOCKS5_PORT);
  });
}

// ---- The shared 9P server + cid namespace -------------------------------
//
// ONE server instance (lazy — ~1k lines of protocol code a session with no 9P
// client never needs) backs every transport: the TCP :564 export below AND the
// Machines backend's virtio-9p mounts (apps/machines/backends/v86.ts, issue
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
    serverPromise ||= Promise.all([
      import("../../../../vendor/linux-wasm/runtime/ninep/server.ts"),
      import("../../files.ts"),
      import("../../files/internal/ninep-vfs.ts"),
    ]).then(async ([{ createNinePServer }, files, { ninePVfs }]) => {
      // Best-effort publish the per-profile Local CA PEM into YoreFS so guests
      // mounting the 9P share can read it as a plain file without HTTP or /Ctl.
      try {
        const { getLocalCaPem, LOCAL_CA_FILENAME } = await import("./proxy/local-ca.ts");
        const dir = files.appDataFolder("vnet");
        const caPath = `${dir}/${LOCAL_CA_FILENAME}`;
        const pem = await getLocalCaPem();
        const existing = await files.stat(caPath);
        const current = existing ? await files.readText(caPath).catch(() => "") : "";
        if (current !== pem) {
          await files.mkdir(dir).catch(() => {});
          await files.writeText(caPath, pem);
        }
      } catch {
        // VFS may be unbound or read-only in headless environments; ignore.
      }
      const { notify } = await import("../../notify.ts");
      const { openReadSource } = await import("../../files/internal/open-read-source.ts");
      const vfs = ninePVfs({ ...files, openReadSource }, (text) => {
        notify(text, { title: "Virtual computer", timeout: 8000 });
      });
      return createNinePServer({ vfs, msize: 512 * 1024 });
    });
    return (await serverPromise).handle(bytes, cid);
  },
};

/** /Ctl seams for LAN guests — same contract as the Linux app's vsock seams
 *  (sdk/lib/emulator/internal/guest-ctl/protocol.js CtlSeams), branded "Guest" since any VM on the
 *  bridge may be the caller. Exported as `buildGuestCtlSeams` so the Machines
 *  QEMU backend's vsock /Ctl transport (#644) binds the SAME desktop seams the
 *  TCP transport does — one behaviour, two transports. */
export function buildGuestCtlSeams(): CtlSeams {
  return buildSeams();
}

function buildSeams(): CtlSeams {
  return {
    // The LAN substrate remains headless-importable. Desktop actions cross
    // into the concrete browser composition only when a guest requests one.
    openApp: async (id: string) => (await import("../../apps.ts")).openApp(id),
    openPath: async (p: string) => {
      // Guests typically mount the 9P export at /mnt/yore; accept both that
      // prefix and a bare pc VFS path.
      const path = p.startsWith("/mnt/yore/")
        ? p.slice("/mnt/yore".length)
        : p === "/mnt/yore"
          ? "/"
          : p;
      const entry = await (await import("../../files.ts")).stat(path);
      if (entry) await (await import("../../files/internal/file-opener.ts")).openEntry(entry);
      else
        (await import("../../notify.ts")).notify(`Can't open "${p}" — not found`, {
          title: "Guest",
        });
    },
    isAppId: (s: string) => Object.hasOwn(APPS, s),
    // This is the already-owned desktop mirror, not a permission-gated OS read.
    // Keep it synchronous: a module-loading task can outlive a guest's TCP close.
    getClipboard: getClipboardText,
    setClipboard: async (s: string) => (await import("../../clipboard.ts")).copyText(s),
    notify: async (s: string) => (await import("../../notify.ts")).notify(s, { title: "Guest" }),
    getCaCert: async () => (await import("./proxy/local-ca.ts")).getLocalCaPem(),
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
  registering = (() => {
    return promiseFrom(() => {
      serveCtlTcp(buildSeams());

      // TCP transport over the shared server; cids come from the shared allocator
      // so they can never collide with a virtio-9p mount's cid.
      serveNinePTcp(lazyServer, { allocCid });

      // RFC 1928 SOCKS5 gateway proxy (M8.4) routed through vnet's hostConnect FIB.
      serveSocks5Tcp(async (host, port) => {
        const { hostConnect } = await import("../../vnet.ts");
        // Only guests reach the proxy (reach.ts), so it asks as one.
        return hostConnect(host, port, "guest");
      });

      registered = true;
    });
  })();
  await registering;
}
