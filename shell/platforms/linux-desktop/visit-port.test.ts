import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CastPixels } from "../../../sdk/platform/native/linux/cast.ts";
import { inYoreNetUnit } from "../../../sdk/platform/native/linux/yorenet-bus.ts";
import { readVisits, sendVisit } from "../../../sdk/platform/native/linux/visit-wire.ts";
import { openDesktopLine, type DesktopLine } from "../linux-netd/desktop-line.ts";
import { createRemoteInput, type RemoteInput } from "./remote-input.ts";
import type { PictureSource } from "./screen-pixels.ts";
import { openVisitPort, type VisitPort } from "./visit-port.ts";
import { createVisitorGate, type VisitorGate } from "./visitor-gate.ts";

const NONE = { shift: false, alt: false, ctrl: false, meta: false };
let folder: string;
let path: string;
let away: boolean;
let gate: VisitorGate;
let remote: RemoteInput;
let port: VisitPort;
let lines: DesktopLine[];
/** What the lines of this test heard: one of the last test may end late. */
let heard: { ended: number; closed: number };
/** The desktop draws a frame, which whoever looks hears. */
let frame: (() => void) | null;
/** The pictures asked for, each waiting for a frame. */
let stills: { source: PictureSource; done(pixels: CastPixels | null): void }[];

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), "yore-visit-"));
  path = join(folder, "yore/visit.sock");
  away = false;
  heard = { ended: 0, closed: 0 };
  lines = [];
  stills = [];
  frame = null;
  gate = createVisitorGate({ away: () => away });
  const area = () => ({ left: 0, top: 0, width: 4, height: 2 });
  remote = createRemoteInput({
    gate,
    area,
    wake() {},
    ended() {
      port.ended();
    },
  });
  port = await openVisitPort({
    path,
    gate,
    remote,
    area,
    pixels: { still: (source) => new Promise((done) => void stills.push({ source, done })) },
    onFrame(listener) {
      frame = listener;
      return () => {
        frame = null;
      };
    },
  });
});
afterEach(() => {
  jest.useRealTimers();
  for (const line of lines) line.close();
  port.dispose();
  remote.dispose();
  rmSync(folder, { recursive: true, force: true });
});

const claim = (secret: string) => Promise.resolve(port.claim(secret));
async function open(claims = claim): Promise<DesktopLine> {
  const mine = heard;
  const line = await openDesktopLine({
    path,
    claim: claims,
    encodePng: () => Promise.resolve(new Uint8Array()),
    ended: () => void mine.ended++,
    closed: () => void mine.closed++,
  });
  lines.push(line);
  return line;
}
async function until(done: () => boolean) {
  for (let i = 0; i < 200 && !done(); i++) await Bun.sleep(5);
  expect(done()).toBe(true);
}
/** Long enough for anything on its way to have come. */
const quiet = () => Bun.sleep(40);
const pixels = (fill: number): CastPixels => ({
  width: 8,
  height: 4,
  data: new Uint8Array(8 * 4 * 4).fill(fill),
});
/** The desktop draws, for the picture asked for. */
const draw = (fill = 1) => {
  const still = stills.shift();
  if (!still) throw new Error("No picture was asked for");
  const area = still.source.kind === "area" ? still.source.area() : null;
  still.done(area && pixels(fill));
};

test("messages come whole, however the line cuts them, and one too long ends it", () => {
  const sent: number[] = [];
  const socket = {
    write(bytes: Uint8Array) {
      sent.push(...bytes);
    },
  };
  sendVisit(socket, { type: "changed" });
  sendVisit(socket, { type: "no-picture" }, Uint8Array.of(1, 2, 3));
  sendVisit(socket, { type: "changed" });
  for (const size of [1, 7, sent.length]) {
    const heard: unknown[] = [];
    const read = readVisits(3, (message, bytes) => heard.push([message, bytes.length]));
    for (let at = 0; at < sent.length; at += size) read(Uint8Array.from(sent.slice(at, at + size)));
    expect(heard).toEqual([
      [{ type: "changed" }, 0],
      [{ type: "no-picture" }, 3],
      [{ type: "changed" }, 0],
    ]);
  }
  const nothing = (most: number, bytes: Uint8Array) => () => {
    readVisits(most, () => {})(bytes);
  };
  expect(nothing(2, Uint8Array.from(sent))).toThrow("too long");
  expect(nothing(0, new TextEncoder().encode("GET / HTTP/1.1"))).toThrow("too long");
});

test("a visitor's picture and keys go over the line", async () => {
  const line = await open();
  expect(line.capture.available()).toBe(true);
  const picture = line.capture.snapshot();
  await until(() => stills.length === 1);
  draw(7);
  expect(await picture).toMatchObject({
    width: 8,
    height: 4,
    logicalWidth: 4,
    logicalHeight: 2,
    pixels: { width: 8, height: 4, data: new Uint8ClampedArray(128).fill(7) },
  });
  // Without control nothing is heard.
  line.input.text("before");
  line.control(true);
  line.input.text("after");
  line.input.pointer({ type: "move", x: 1, y: 1 });
  line.input.wheel({ x: 1, y: 1, deltaX: 0, deltaY: 100, unit: "pixel", modifiers: NONE });
  await quiet();
  const kinds = Array.from(remote.events(), (event) => [event?.values[0], event?.text]);
  expect(kinds).toEqual([
    [8, "after"],
    [2, ""],
    [5, ""],
  ]);
});

test("two who look at once get one picture, and are told once that it changed", async () => {
  const line = await open();
  let changes = 0;
  const stop = line.capture.onChanged(() => void changes++);
  await until(() => frame !== null);
  frame?.();
  frame?.();
  await quiet();
  expect(changes).toBe(1);
  const both = Promise.all([line.capture.snapshot(), line.capture.snapshot()]);
  await until(() => stills.length === 1);
  // The frame drawn for the picture is no change.
  frame?.();
  draw();
  expect((await both).map((each) => each?.width)).toEqual([8, 8]);
  await quiet();
  expect([changes, stills.length]).toEqual([1, 0]);
  frame?.();
  await until(() => changes === 2);
  stop();
  await until(() => frame === null);
});

test("a caller that is not known gets nothing, and one that speaks first is gone", async () => {
  const refused = await open(() => Promise.resolve(false)).catch(String);
  expect(refused).toContain("does not take");
  expect(port.claim("made up")).toBe(false);
  const stranger = createConnection(path);
  let said = "";
  let gone = false;
  stranger.on("data", (bytes) => {
    said += bytes.toString();
  });
  stranger.on("close", () => {
    gone = true;
  });
  await until(() => said.includes("secret"));
  sendVisit(stranger, { type: "picture" });
  await until(() => gone);
  expect([stills.length, said.includes("admitted")]).toEqual([0, false]);
  // The folder, and the line in it, are the user's alone.
  expect([statSync(path).mode & 0o777, statSync(join(folder, "yore")).mode & 0o777]).toEqual([
    0o600, 0o700,
  ]);
});

test("the caller is the one that says its secret on the bus, not who hears it there", async () => {
  // Another program is on the line too, and hears everything on the bus.
  const other = createConnection(path);
  let said = "";
  other.on("data", (bytes) => {
    said += bytes.toString();
  });
  await until(() => said.includes("secret"));
  await open();
  await quiet();
  expect(said).not.toContain("admitted");
  other.destroy();
});

test("a question for a password holds the picture back until it is answered", async () => {
  const line = await open();
  const release = gate.keepPrivate();
  await quiet();
  const picture = line.capture.snapshot();
  await quiet();
  expect([line.capture.available(), stills.length]).toEqual([true, 0]);
  jest.useFakeTimers();
  release();
  jest.advanceTimersByTime(5000);
  jest.useRealTimers();
  await until(() => stills.length === 1);
  draw(3);
  expect((await picture)?.width).toBe(8);
});

test("a picture on its way when the question comes is not taken", async () => {
  const line = await open();
  const picture = line.capture.snapshot();
  await until(() => stills.length === 1);
  const release = gate.keepPrivate();
  draw();
  await quiet();
  expect(stills).toHaveLength(0);
  jest.useFakeTimers();
  release();
  jest.advanceTimersByTime(5000);
  jest.useRealTimers();
  await until(() => stills.length === 1);
  draw();
  expect((await picture)?.width).toBe(8);
});

test("the lock ends it, with whatever was asked for", async () => {
  const line = await open();
  line.control(true);
  const picture = line.capture.snapshot();
  await until(() => stills.length === 1 && remote.active());
  away = true;
  gate.changed();
  draw();
  expect(await picture).toBeNull();
  await until(() => heard.ended === 1);
  expect([line.capture.available(), remote.active()]).toEqual([false, false]);
  // It cannot be begun again behind the lock.
  line.control(true);
  await until(() => heard.ended === 2);
  expect(await line.capture.snapshot()).toBeNull();
  expect(stills).toHaveLength(0);
});

test("what is held is let go when YoreNet's process ends, and a new one takes its place", async () => {
  const first = await open();
  first.control(true);
  first.input.key({
    kind: "down",
    code: "KeyA",
    key: "a",
    keyCode: 65,
    location: 0,
    repeat: false,
    composing: false,
    modifiers: NONE,
  });
  await quiet();
  expect(Array.from(remote.events(), (event) => event?.values[0])).toEqual([6]);
  const second = await open();
  await until(() => heard.closed === 1);
  expect(Array.from(remote.events(), (event) => event?.values[0])).toEqual([7]);
  expect([first.capture.available(), second.capture.available()]).toEqual([false, true]);
  expect(await first.capture.snapshot()).toBeNull();
  port.dispose();
  await until(() => heard.closed === 2);
  expect(existsSync(path)).toBe(false);
});

test("YoreNet's process is told by the unit it runs in", () => {
  const inside = "/user.slice/user-1000.slice/user@1000.service/session.slice";
  expect(inYoreNetUnit(`0::${inside}/yore-netd.service\n`)).toBe(true);
  expect(inYoreNetUnit(`0::${inside}/app-text.scope\n`)).toBe(false);
  expect(inYoreNetUnit("0::/")).toBe(false);
});
