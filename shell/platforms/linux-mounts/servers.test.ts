import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { FileVolume } from "../../../sdk/platform/native/linux/fuse/files.ts";
import { fileDevices } from "../../../sdk/platform/native/linux/usb/devices.ts";
import { createServers, type PluggedDevice, type RemoteFolder } from "./servers.ts";

const folders: string[] = [];
const temporary = () => {
  const made = mkdtempSync(join(tmpdir(), "yore-servers-"));
  folders.push(made);
  return made;
};
afterEach(() => {
  for (const each of folders.splice(0)) rmSync(each, { recursive: true, force: true });
});

function plug(...devices: PluggedDevice[]) {
  let list = devices;
  const mounted: string[] = [];
  const said: string[] = [];
  const nothing = () => Promise.reject(new Error("no protocol is asked"));
  const remote: RemoteFolder = {
    volume: {} as FileVolume,
    check: () => Promise.resolve(),
    close: () => {
      said.push("closed");
      return closing;
    },
  };
  const protocol = { open: () => remote, folders: nothing };
  const folder = temporary();
  const kept: unknown[] = [];
  /** What the files that are open wait for when their folder goes. */
  let sending = Promise.resolve();
  let closing = Promise.resolve();
  const servers = createServers({
    devices: { list: () => list, open: () => remote },
    protocols: { smb: protocol, sftp: protocol, davs: protocol, dav: protocol },
    passwords: {
      find: () => Promise.resolve(null),
      keep: () => Promise.resolve(),
      forget: () => Promise.resolve(),
    },
    folder,
    mount: (path) => {
      mounted.push(path);
      let end = () => {};
      const ended = new Promise<void>((resolve) => (end = resolve));
      return Promise.resolve({
        ended,
        finish: () => {
          said.push("finished");
          return sending;
        },
        unmount: () => {
          said.push("unmounted");
          end();
          return Promise.resolve();
        },
      });
    },
    readKept: () => [],
    writeKept: (all) => kept.push(all),
    changed: () => {},
  });
  return {
    servers,
    folder,
    mounted,
    said,
    kept,
    /** Holds what is still being sent until the returned function runs. */
    hold: () => {
      let sent = () => {};
      sending = new Promise((done) => (sent = done));
      return sent;
    },
    /** The same for its session, which is being ended. */
    holdSession: () => {
      let ended = () => {};
      closing = new Promise((done) => (ended = done));
      return ended;
    },
    unplug: () => {
      list = [];
      return servers.lookForDevices();
    },
  };
}

test("a phone is there while it is plugged in, and no longer", async () => {
  const { servers, mounted, kept, unplug } = plug({ id: "1:2:x", name: "Pixel" });
  expect(servers.read()).toMatchObject([
    { id: "1:2:x", what: "device", label: "Pixel", state: "off", path: null },
  ]);
  expect(servers.isIdle()).toBe(false);
  const [one, two] = await Promise.all([
    servers.connect("1:2:x", null),
    servers.connect("1:2:x", null),
  ]);
  expect(one).toBe(two);
  expect(mounted).toEqual([one]);
  expect(servers.read()).toMatchObject([{ state: "on", path: one }]);
  await unplug();
  expect(servers.read()).toEqual([]);
  expect(servers.isIdle()).toBe(true);
  // Only servers are kept.
  expect(kept).toEqual([]);
});

test("what is open in a folder that goes is sent before its server is let go", async () => {
  const { servers, said } = plug({ id: "x", name: "Pixel" });
  await servers.connect("x", null);
  await servers.dispose();
  expect(said).toEqual(["unmounted", "finished", "closed"]);
});

test("one whose files are still being sent says so, and is not let go", async () => {
  const { servers, mounted, said, hold } = plug({ id: "x", name: "Pixel" });
  await servers.connect("x", null);
  const sent = hold();
  const leaving = servers.disconnect("x");
  await new Promise((done) => setTimeout(done, 0));
  expect(servers.read()).toMatchObject([{ id: "x", state: "closing", path: null }]);
  expect(servers.isIdle()).toBe(false);
  // Whoever wants it again waits for that.
  const again = servers.connect("x", null);
  await new Promise((done) => setTimeout(done, 0));
  expect(mounted).toHaveLength(1);
  expect(said).not.toContain("closed");
  sent();
  await leaving;
  expect(await again).toBe(mounted[1] ?? "none");
  expect(servers.read()).toMatchObject([{ state: "on" }]);
});

test("a phone is asked for a session again only when it has ended the last", async () => {
  const { servers, mounted, said, holdSession } = plug({ id: "x", name: "Pixel" });
  await servers.connect("x", null);
  const ended = holdSession();
  const leaving = servers.disconnect("x");
  await new Promise((done) => setTimeout(done, 0));
  const again = servers.connect("x", null);
  await new Promise((done) => setTimeout(done, 0));
  expect(said).toContain("closed");
  expect(mounted).toHaveLength(1);
  ended();
  await leaving;
  expect(await again).toBe(mounted[1] ?? "none");
});

test("two who log in to a server that is there get the one folder", async () => {
  const { servers, mounted } = plug();
  const login = { user: "ada", password: "secret", remember: false };
  await servers.connect("smb://nas/photos", login);
  const [one, two] = await Promise.all([
    servers.connect("smb://nas/photos", login),
    servers.connect("smb://nas/photos", login),
  ]);
  expect(one).toBe(two);
  // The first one, which went, and the one that both have.
  expect(mounted).toHaveLength(2);
  expect(servers.read()).toMatchObject([{ state: "on", path: one }]);
});

test("no name a device gives itself leads out of the folder for them", async () => {
  for (const name of ["..", "/../", ". .", "../../etc", " ", "a/b", "\n..\n", ""]) {
    const { servers, folder } = plug({ id: "x", name });
    const path = await servers.connect("x", null);
    expect(dirname(path)).toBe(folder);
    expect(path).not.toEndWith("/.");
    expect(path).not.toEndWith("/..");
    expect(path).not.toBe(`${folder}/`);
  }
});

test("phones and cameras are found among the USB devices", () => {
  const list = temporary();
  const write = (path: string, files: Readonly<Record<string, string>>) => {
    mkdirSync(join(list, path), { recursive: true });
    for (const [name, text] of Object.entries(files)) writeFileSync(join(list, path, name), text);
  };
  const device = (name: string, says: Readonly<Record<string, string>>, kind: string) => {
    write(name, { busnum: "1\n", devnum: "5\n", idVendor: "18d1\n", idProduct: "4ee1\n", ...says });
    const at = `${name}/${name}:1.0`;
    write(at, {
      bInterfaceClass: kind.slice(0, 2),
      bInterfaceSubClass: kind.slice(2, 4),
      bInterfaceProtocol: kind.slice(4),
      bInterfaceNumber: "00\n",
      interface: "MTP\n",
    });
    write(`${at}/ep_81`, { type: "Bulk\n", bEndpointAddress: "81\n" });
    write(`${at}/ep_01`, { type: "Bulk\n", bEndpointAddress: "01\n" });
    write(`${at}/ep_82`, { type: "Interrupt\n", bEndpointAddress: "82\n" });
  };
  device("1-1", { manufacturer: "Google\n", product: "Pixel 8\n", serial: "AB\n" }, "060101");
  device("1-2", { product: "Camera\u202e X\n" }, "060101");
  device("1-3", {}, "ffff00");
  device("1-4", { product: "Disk" }, "080650");
  expect(fileDevices(list)).toMatchObject([
    {
      id: "18d1:4ee1:AB",
      name: "Google Pixel 8",
      node: "/dev/bus/usb/001/005",
      interface: 0,
      in: 0x81,
      out: 1,
    },
    { id: "18d1:4ee1:1-2", name: "Camera X" },
    { name: "Camera" },
  ]);
});
