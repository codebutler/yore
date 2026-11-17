import type { mount } from "../../../system/files/internal/mount-table.ts";
import type { unmount } from "../../../system/files.ts";
// guest-fs.js — mount the RUNNING Linux guest's filesystem at /Linux
// (issue #472), the mirror image of the host→guest 9P mount at /mnt/yore.
//
// Transport is the /Ctl reverse-connection trick: the guest runs a tiny
// read-only 9P file server (`ninepd`, nix-wasm) that connects OUT over
// AF_VSOCK to GUEST_FS_PORT and holds the stream — no host-initiated vsock
// needed. We listen on the port; when the guest's server dials in, we run the
// 9P2000.L client handshake (sdk/system/files/internal/backends/guest-9p.js) and mount the
// backend at /Linux as a removable volume. The mount lives exactly as long as
// the connection: guest boot (ninepd from inittab) → /Linux appears; guest
// shutdown / connection drop → /Linux ejects. Images published before ninepd
// simply never connect — no mount, no launcher entries, no error.
//
// Dependency-injected (vsock device + mount surface handed in), so the whole
// accept→handshake→mount→drop→unmount lifecycle runs headless under
// `bun test` with a fake device looped to the vendored ninep server.

import {
  createNinePClient,
  createGuest9pFs,
} from "../../../system/files/internal/backends/guest-9p.ts";

// The well-known vsock port the guest's ninepd dials (CTL_PORT is 1024; this
// is the next system port up). Guest side pins the same number.
export const GUEST_FS_PORT = 1025;
export const GUEST_FS_MOUNT = "/Linux";

// The connection handed to `device.listen`'s callback — same shape
// `createNinePClient` expects, so a fake test device and the real vsock
// device both type-check against one definition.
export type GuestFsConn = Parameters<typeof createNinePClient>[0];

export interface GuestFsDevice {
  listen: (port: number, cb: (conn: GuestFsConn) => void) => void;
  unlisten?: (port: number) => void;
}

/**
 * Listen for the guest's 9P server connection on `device` and keep /Linux
 * mounted while it lives. Returns a teardown fn (unlisten + unmount) for the
 * kernel service's shutdown path.
 *
 * @param {GuestFsDevice} device
 * @param {{ vfs: { mount: Function, unmount: Function },
 *           mountPath?: string, port?: number,
 *           onMount?: (path: string) => void, onUnmount?: (path: string) => void }} opts
 * @returns {() => void}
 */
export function serveGuestFs(
  device: GuestFsDevice,
  opts: {
    vfs: { mount: typeof mount; unmount: typeof unmount };
    mountPath?: string;
    port?: number;
    onMount?: (path: string) => void;
    onUnmount?: (path: string) => void;
  },
): () => void {
  const { vfs, onMount, onUnmount } = opts;
  const mountPath = opts.mountPath || GUEST_FS_MOUNT;
  const port = opts.port ?? GUEST_FS_PORT;
  /** @type {ReturnType<typeof createNinePClient> | null} */
  let activeClient: ReturnType<typeof createNinePClient> | null = null;
  let mounted = false;
  let stopped = false;

  function unmountIfMounted() {
    if (!mounted) return;
    mounted = false;
    try {
      vfs.unmount(mountPath);
    } catch {
      /* user already ejected it in Filer — fine */
    }
    onUnmount?.(mountPath);
  }

  device.listen(port, (conn) => {
    (async () => {
      const client = createNinePClient(conn);
      await client.start(); // version + attach — proves it's really a 9P server
      if (stopped) {
        client.close();
        return;
      }
      // A reconnect (ninepd restarted in the guest) replaces the stale mount.
      if (activeClient) activeClient.close();
      unmountIfMounted();
      activeClient = client;
      client.onDead(() => {
        if (activeClient !== client) return;
        activeClient = null;
        unmountIfMounted();
      });
      const backend = createGuest9pFs({ client });
      vfs.mount(mountPath, backend, { removable: true });
      mounted = true;
      onMount?.(mountPath);
    })().catch((e: unknown) => {
      console.warn("[linux] guest fs mount failed:", e);
    });
  });

  return () => {
    stopped = true;
    device.unlisten?.(port);
    const c = activeClient;
    activeClient = null;
    c?.close();
    unmountIfMounted();
  };
}
