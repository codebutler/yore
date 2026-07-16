// guest-fs.test.js — the /Linux mount lifecycle (issue #472): accept the
// guest ninepd's reverse vsock connection, handshake, mount; drop → unmount;
// stop → unlisten + unmount. Headless with a fake vsock device looped to the
// vendored 9P server.

import { describe, expect, test } from "bun:test";
import { createNinePServer } from "../../vendor/linux-wasm/runtime/ninep/server.js";
import { MemVfs } from "../../vendor/linux-wasm/runtime/ninep/mem-vfs.js";
import { serveGuestFs, GUEST_FS_PORT } from "./guest-fs.ts";

function fakeWorld() {
  const guestFs = MemVfs.from({ etc: { "os-release": "ID=nix-wasm\n" } });
  const server = createNinePServer({ vfs: guestFs });
  /** @type {Map<number, (conn: any) => void>} */
  const listeners: Map<number, (conn: any) => void> = new Map();
  const device = {
    listen: (port: number, cb: (conn: any) => void) => listeners.set(port, cb),
    unlisten: (port: number) => listeners.delete(port),
  };
  /** Simulate the guest's ninepd dialing in; returns a guest-side hangup fn. */
  function dial(port = GUEST_FS_PORT) {
    const cb = listeners.get(port);
    if (!cb) throw new Error("no listener on " + port);
    let onData = (_b: Uint8Array<ArrayBufferLike>) => {};
    let onClose = () => {};
    const conn = {
      onData: (fn: (_b: any) => void) => {
        onData = fn;
      },
      onClose: (fn: () => void) => {
        onClose = fn;
      },
      write: (bytes: Uint8Array<ArrayBufferLike>) => {
        server.handle(bytes).then((reply) => onData(reply));
      },
      close: () => {},
    };
    cb(conn);
    return () => onClose();
  }
  /** @type {string[]} */
  const events: string[] = [];
  const mounts = new Map();
  const vfs = {
    mount: (path: string, fs: any) => {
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
