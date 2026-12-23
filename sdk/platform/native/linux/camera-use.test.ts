import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { followCameraUse, parseEvents, type OpenEvent } from "./camera-use.ts";

let root: string;
let events: OpenEvent[];
let said: readonly string[] | null;
let stop: () => void;
const video = (name = "video0") => join(root, "dev", name);

/** A process that has `file` open; one that hides cannot be looked into. */
function runs(pid: number, name: string, file: string | null) {
  const folder = join(root, "proc", String(pid));
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "status"), `Name:\t${name}\nPPid:\t1\n`);
  if (file === null) return;
  mkdirSync(join(folder, "fd"));
  symlinkSync(file, join(folder, "fd", "3"));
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

function follow(shownMs: number) {
  stop = followCameraUse(
    (programs) => {
      said = programs;
    },
    (pid) => (pid === 7 ? "Meeting" : null),
    {
      lookMs: 5,
      shownMs,
      roots: { dev: join(root, "dev"), udev: join(root, "udev"), proc: join(root, "proc") },
      opens: () => ({ add() {}, heard: () => events.splice(0), close() {} }),
    },
  );
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "camera-"));
  for (const each of ["dev", "udev", "proc"]) mkdirSync(join(root, each));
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

test("a quick use is shown for a while", async () => {
  follow(300);
  did("opened");
  did("closed");
  await says("A program");
  await says();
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
