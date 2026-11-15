// guest-fs.test.js — the /Linux mount lifecycle (issue #472): accept the
// guest ninepd's reverse vsock connection, handshake, mount; drop → unmount;
// stop → unlisten + unmount. Headless with a fake vsock device looped to the
// vendored 9P server.

import { afterEach, describe, expect, test } from "bun:test";
import { createNinePServer } from "../../../../vendor/linux-wasm/runtime/ninep/server.ts";
import { MemVfs } from "../../../../vendor/linux-wasm/runtime/ninep/mem-vfs.ts";
import type { createGuest9pFs } from "../../../system/files/internal/backends/guest-9p.ts";
import { serveGuestFs, GUEST_FS_PORT, type GuestFsConn, type GuestFsDevice } from "./guest-fs.ts";

const pendingReplies: Promise<void>[] = [];
const replyFailures: unknown[] = [];
afterEach(async () => {
  while (pendingReplies.length > 0) await Promise.all(pendingReplies.splice(0));
  if (replyFailures.length > 0) throw replyFailures.shift();
});

function fakeWorld() {
  const guestFs = MemVfs.from({ etc: { "os-release": "ID=nix-wasm\n" } });
  const server = createNinePServer({ vfs: guestFs });
  const listeners: Map<number, (conn: GuestFsConn) => void> = new Map();
  const device: GuestFsDevice = {
    listen: (port: number, cb: (conn: GuestFsConn) => void) => {
      listeners.set(port, cb);
    },
    unlisten: (port: number) => {
      listeners.delete(port);
    },
  };
  /** Simulate the guest's ninepd dialing in; returns a guest-side hangup fn. */
  function dial(port = GUEST_FS_PORT) {
    const cb = listeners.get(port);
    if (!cb) throw new Error("no listener on " + String(port));
    let onData = (_b: Uint8Array) => {};
    let onClose = () => {};
    const conn: GuestFsConn = {
      onData: (fn: (_b: Uint8Array) => void) => {
        onData = fn;
      },
      onClose: (fn: () => void) => {
        onClose = fn;
      },
      write: (bytes: Uint8Array) => {
        pendingReplies.push(
          server.handle(bytes).then(
            (reply) => {
              onData(reply);
            },
            (error: unknown) => {
              replyFailures.push(error);
              onClose();
            },
          ),
        );
      },
      close: () => {},
    };
    cb(conn);
    return () => {
      onClose();
    };
  }
  /** @type {string[]} */
  const events: string[] = [];
  const mounts = new Map<string, ReturnType<typeof createGuest9pFs>>();
  const vfs = {
    mount: (path: string, fs: ReturnType<typeof createGuest9pFs>) => {
      if (mounts.has(path)) throw new Error("EEXIST: " + path);
      mounts.set(path, fs);
      events.push("mount:" + path);
    },
    unmount: (path: string) => {
      if (!mounts.delete(path)) throw new Error("EINVAL: " + path);
      events.push("unmount:" + path);
    },
  };
  return { device, dial, vfs, events, mounts, listeners };
}

const tick = () => new Promise((r) => setTimeout(r, 10));

describe("serveGuestFs", () => {
  test("guest dial-in mounts /Linux; the mount serves the guest tree", async () => {
    const { device, dial, vfs, events, mounts } = fakeWorld();
    serveGuestFs(device, { vfs });
    dial();
    await tick();
    expect(events).toEqual(["mount:/Linux"]);
    const backend = mounts.get("/Linux");
    const rec = await backend.stat("/etc/os-release");
    expect(rec?.type).toBe("file");
    expect(await (await backend.readBlob("/etc/os-release")).text()).toBe("ID=nix-wasm\n");
  });

  test("connection drop unmounts", async () => {
    const { device, dial, vfs, events } = fakeWorld();
    serveGuestFs(device, { vfs });
    const hangup = dial();
    await tick();
    hangup();
    expect(events).toEqual(["mount:/Linux", "unmount:/Linux"]);
  });

  test("reconnect (ninepd restart) replaces the mount", async () => {
    const { device, dial, vfs, events } = fakeWorld();
    serveGuestFs(device, { vfs });
    dial();
    await tick();
    dial();
    await tick();
    expect(events).toEqual(["mount:/Linux", "unmount:/Linux", "mount:/Linux"]);
  });

  test("stop() unlistens and unmounts", async () => {
    const { device, dial, vfs, events, listeners } = fakeWorld();
    const stop = serveGuestFs(device, { vfs });
    dial();
    await tick();
    stop();
    expect(events).toEqual(["mount:/Linux", "unmount:/Linux"]);
    expect(listeners.has(GUEST_FS_PORT)).toBe(false);
  });

  test("user eject before drop doesn't double-throw", async () => {
    const { device, dial, vfs, events } = fakeWorld();
    serveGuestFs(device, { vfs });
    const hangup = dial();
    await tick();
    vfs.unmount("/Linux"); // user hit Eject in Filer
    hangup(); // then the guest went away — must not throw
    expect(events).toEqual(["mount:/Linux", "unmount:/Linux"]);
  });
});
