// guest-services.js — the desktop's built-in host services on the virtual LAN.
//
// Whenever the virtual network is up, the gateway offers more than DHCP/DNS:
//   • :564  — the 9P VFS export (js/ninep-tcp.js): a guest mounts pc's real
//             filesystem with the stock tcp transport —
//             mount -t 9p -o trans=tcp,port=564,version=9p2000.L <gateway> /mnt/pc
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

import { serveCtlTcp } from "./guest-ctl/tcp.js";
import { serveNinePTcp } from "./ninep-tcp.js";
import { openApp, APPS } from "./app-registry.js";
import { openEntry } from "./file-opener.js";
import { copyText, getClipboardText } from "./clipboard.js";
import { notify } from "./notify.js";
import * as vfs from "./vfs/index.js";

let registered = false;

/** /Ctl seams for LAN guests — same contract as the Linux app's vsock seams
 *  (js/guest-ctl/protocol.js CtlSeams), branded "Guest" since any VM on the
 *  bridge may be the caller. */
function buildSeams() {
  return {
    openApp: (id) => openApp(id),
    openPath: async (p) => {
      // Guests typically mount the 9P export at /mnt/pc; accept both that
      // prefix and a bare pc VFS path.
      const path = p.startsWith("/mnt/pc/") ? p.slice("/mnt/pc".length) : p === "/mnt/pc" ? "/" : p;
      const entry = await vfs.stat(path);
      if (entry) await openEntry(entry);
      else notify(`Can't open "${p}" — not found`, { title: "Guest" });
    },
    isAppId: (s) => Object.hasOwn(APPS, s),
    getClipboard: () => getClipboardText(),
    setClipboard: (s) => copyText(s),
    notify: (s) => notify(s, { title: "Guest" }),
  };
}

/**
 * Register the built-in LAN services (idempotent). Listeners actually start
 * when vnet attaches them to a live stack.
 */
export function ensureGuestServices() {
  if (registered) return;
  registered = true;

  serveCtlTcp(buildSeams());

  // The 9P server is created on the first connection (it's ~1k lines of
  // protocol code a LAN with no 9P client never needs), then shared by every
  // connection — createNinePServer isolates per-connection state by cid.
  /** @type {Promise<{ handle: (b: Uint8Array, cid: number) => Promise<Uint8Array> }> | null} */
  let serverPromise = null;
  const lazyServer = {
    /** @param {Uint8Array} bytes @param {number} cid */
    async handle(bytes, cid) {
      serverPromise ||= import("../vendor/linux-wasm/runtime/ninep/server.js").then(
        ({ createNinePServer }) => createNinePServer({ vfs, msize: 512 * 1024 }),
      );
      return (await serverPromise).handle(bytes, cid);
    },
  };
  serveNinePTcp(lazyServer);
}
