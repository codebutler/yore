import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CameraReader } from "./camera-graph.ts";
import {
  followCameraUse,
  mountDevices,
  openingsOf,
  parseEvents,
  type OpenEvent,
  type Use,
} from "./camera-use.ts";

let root: string;
let events: OpenEvent[];
let said: readonly string[] | null;
let stop: () => void;
/** The openings that several processes share, by their processes. */
let shared: readonly number[];
const video = (name = "video0") => join(root, "dev", name);

/** A process that has `file` open; one that hides cannot be looked into. */
function runs(
  pid: number,
  name: string,
  file: string | null,
  { flags = 0o2, mount = 24, ino = file === null ? 0 : statSync(file).ino } = {},
) {
  const folder = join(root, "proc", String(pid));
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "status"), `Name:\t${name}\nPPid:\t1\n`);
  // Its own file system at /dev has a number of its own.
  writeFileSync(
    join(folder, "mountinfo"),
    [
      "24 1 0:5 / /dev rw,nosuid shared:2 - devtmpfs devtmpfs rw",
      "77 24 0:99 / /dev rw - fuse theirs rw",
      "",
    ].join("\n"),
  );
  if (file === null) return;
  mkdirSync(join(folder, "fd"));
  symlinkSync(file, join(folder, "fd", "3"));
  mkdirSync(join(folder, "fdinfo"));
  writeFileSync(
    join(folder, "fdinfo", "3"),
    `pos:\t0\nflags:\t0${flags.toString(8)}\nmnt_id:\t${String(mount)}\nino:\t${String(ino)}\n`,
  );
}
const ends = (pid: number) => {
  rmSync(join(root, "proc", String(pid)), { recursive: true });
};
const did = (kind: "opened" | "closed", path = video()) => {
  events.push({ kind, path });
};
/** Waits for what is said to be `programs`. */
async function says(...programs: string[]) {
  for (let tries = 0; tries < 200 && !Bun.deepEquals(said, programs); tries++) await Bun.sleep(10);
  expect(said).toEqual(programs);
}

function follow(
  shownMs: number,
  readers: (pid: number) => readonly CameraReader[] | null = () => null,
) {
  stop = followCameraUse(
    (programs) => {
      said = programs;
    },
    (pid) => (pid === 7 ? "Meeting" : null),
    {
      lookMs: 5,
      unreadMs: 400,
      shownMs,
      againMs: 20,
      nodeOf: async (path) => {
        // A file of a program's may never answer.
        if (!path.startsWith(join(root, "dev"))) return new Promise(() => {});
        return { ino: (await stat(path)).ino, dev: 5 };
      },
      readers: (pid) => Promise.resolve(readers(pid)),
      nameOf: (app) => (app === "org.example.Studio" ? "Studio" : app),
      same: (one, other) => shared.includes(one.pid) && shared.includes(other.pid),
      roots: {
        dev: join(root, "dev"),
        udev: join(root, "udev"),
        proc: join(root, "proc"),
        sys: join(root, "sys"),
      },
      opens: () => ({ add() {}, heard: () => events.splice(0), close() {} }),
    },
  );
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "camera-")));
  shared = [];
  for (const each of ["dev", "udev", "proc", "sys"]) mkdirSync(join(root, each));
  writeFileSync(video(), "");
  writeFileSync(join(root, "udev", "c0:0"), "E:ID_V4L_CAPABILITIES=:capture:\n");
  events = [];
  said = null;
});
afterEach(() => {
  stop();
  rmSync(root, { recursive: true });
});

test("a program that uses the camera is named, until it lets go", async () => {
  runs(7, "helper", video());
  follow(0);
  // It was there before the desktop was.
  await says("Meeting");
  runs(8, "cheese", video());
  did("opened");
  await says("Meeting", "cheese");
  ends(8);
  did("closed");
  await says("Meeting");
});

test("those that PipeWire has the camera open for are named, and it is not", async () => {
  runs(5, "pipewire", video());
  runs(7, "helper", null);
  runs(8, "cheese", null);
  let readers: readonly CameraReader[] | null = [{ pid: 7 }];
  follow(0, (pid) => (pid === 5 ? readers : null));
  await says("Meeting");
  // Nothing is opened for another.
  readers = [{ pid: 7 }, { pid: 8 }, { app: "org.example.Studio" }];
  await says("Meeting", "cheese", "Studio");
  readers = [{ pid: 7 }, null];
  await says("Meeting", "A program");
  // Open for a moment longer than anybody looks, and then for somebody.
  readers = [];
  await says();
  await says("A program");
  readers = [{ pid: 8 }];
  await says("cheese");
  readers = null;
  await says("pipewire");
});

test("of two that have a camera open for others, one was not asked", async () => {
  runs(5, "pipewire", video());
  runs(6, "pipewire", video());
  runs(8, "cheese", null);
  follow(0, (pid) => (pid === 8 ? null : [{ pid: 8 }]));
  await says("cheese", "A program");
});

test("one that is not found is still said to be there, beside one that is", async () => {
  follow(0);
  runs(9, "spy", null);
  did("opened");
  await says("A program");
  runs(8, "cheese", video());
  did("opened");
  await says("cheese", "A program");
  did("closed");
  await says("cheese");
});

/** The camera's driver as a module that `count` openings and another module
 *  hold; its media node is held by whoever looks after cameras. */
function held(count: number) {
  const module = join(root, "sys/module/uvc");
  const device = join(root, "sys/devices/usb1");
  mkdirSync(join(module, "holders", "builds-on-it"), { recursive: true });
  writeFileSync(join(module, "refcnt"), `${String(count + 1)}\n`);
  if (Bun.file(join(device, "made")).size) return;
  for (const each of ["video4linux/video0", "media0", "driver"])
    mkdirSync(join(device, each), { recursive: true });
  writeFileSync(join(device, "made"), "x");
  symlinkSync(module, join(device, "driver/module"));
  symlinkSync(device, join(device, "video4linux/video0/device"));
  for (const [folder, name, at] of [
    ["class/video4linux", "video0", "video4linux/video0"],
    ["bus/media/devices", "media0", "media0"],
  ] as const) {
    mkdirSync(join(root, "sys", folder), { recursive: true });
    symlinkSync(join(device, at), join(root, "sys", folder, name));
  }
}

test("the driver says whether somebody was not found, whatever was heard", async () => {
  held(1);
  writeFileSync(video("media0"), "");
  runs(5, "wireplumber", video("media0"));
  follow(0);
  await says();
  // Two openings were heard as one, and one closing.
  held(3);
  did("opened");
  await says("A program");
  held(2);
  did("closed");
  await Bun.sleep(60);
  expect(said).toEqual(["A program"]);
  // It is seen to be free, though nothing more is heard.
  held(1);
  await says();
  held(2);
  events.push({ kind: "lost" });
  await says("A program");
});

test("nobody covers for one that hides", async () => {
  writeFileSync(video("media0"), "");
  held(2);
  runs(5, "wireplumber", video("media0"));
  // It names the node and has not opened it.
  runs(6, "helper", video("media0"), { flags: 0o10000000 });
  // A file of that name, and of that number, in a /dev of its own.
  runs(8, "other", video("media0"), { mount: 77 });
  follow(0);
  await says("A program");
});

test("a camera has its user under any name", async () => {
  symlinkSync(video(), join(root, "elsewhere"));
  runs(7, "helper", realpathSync(join(root, "elsewhere")));
  const link = join(root, "proc/7/fd/3");
  rmSync(link);
  symlinkSync(join(root, "elsewhere"), link);
  follow(0);
  await says("Meeting");
});

test("a program that starts another has opened the camera once", async () => {
  held(1);
  runs(7, "helper", video());
  runs(8, "cheese", video());
  shared = [7, 8];
  follow(0);
  await says("Meeting", "cheese");
  held(2);
  did("opened");
  await says("Meeting", "cheese", "A program");
  const use = (pid: number, fd: number): Use => ({ pid, fd, file: "/dev/video0" });
  const same = (one: Use, other: Use) => one.fd === other.fd;
  expect(openingsOf([use(7, 3), use(8, 3), use(8, 4)], same)).toBe(2);
});

test("where nothing tells, what was lost is taken for a use until a closing", async () => {
  follow(0);
  did("opened");
  await says("A program");
  events.push({ kind: "lost" });
  await Bun.sleep(60);
  expect(said).toEqual(["A program"]);
  did("closed");
  await says();
});

test("a quick use is shown for a while", async () => {
  follow(300);
  did("opened");
  did("closed");
  await says("A program");
  await says();
});

test("a look that takes too long says that there may be somebody, and does not stop the next", async () => {
  runs(7, "helper", video());
  let isStuck = true;
  stop = followCameraUse(
    (programs) => {
      said = programs;
    },
    () => null,
    {
      lookMs: 5,
      shownMs: 0,
      againMs: 20,
      limitMs: 30,
      nodeOf: async (path) =>
        isStuck ? new Promise(() => {}) : { ino: (await stat(path)).ino, dev: 5 },
      same: () => false,
      roots: {
        dev: join(root, "dev"),
        udev: join(root, "udev"),
        proc: join(root, "proc"),
        sys: join(root, "sys"),
      },
      opens: () => ({ add() {}, heard: () => events.splice(0), close() {} }),
    },
  );
  await says("A program");
  isStuck = false;
  await says("helper");
});

test("a mount's file system has the number that stat gives", () => {
  const devices = mountDevices(
    "36 35 98:0 /mnt1 /mnt2 rw - ext3 /dev/root rw\n40 1 259:300 / / rw\n",
  );
  expect(devices.get("36")).toBe(98 * 256);
  expect(devices.get("40")).toBe(259 * 256 + 0x100000 + 44);
});

test("what the kernel gives is read event by event", () => {
  const event = (watch: number, mask: number, name = 0) => {
    const words = new Int32Array([watch, mask, 0, name]);
    return [...new Uint8Array(words.buffer), ...new Uint8Array(name)];
  };
  const bytes = new Uint8Array([
    ...event(1, 0x20),
    ...event(2, 0x20, 16),
    ...event(1, 0x10),
    ...event(3, 0x20),
    ...event(-1, 0x4000),
  ]);
  const paths = new Map([
    [1, "/dev/video0"],
    [2, "/dev/video2"],
  ]);
  expect(parseEvents(bytes, paths)).toEqual([
    { kind: "opened", path: "/dev/video0" },
    { kind: "opened", path: "/dev/video2" },
    { kind: "closed", path: "/dev/video0" },
    { kind: "lost" },
  ]);
});
