import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DesktopRect } from "../../../sdk/platform/desktop-area.ts";
import { inYoreNetUnit } from "../../../sdk/platform/native/linux/yorenet-bus.ts";
import {
  CLIPBOARD_BYTES,
  readVisits,
  sendVisit,
} from "../../../sdk/platform/native/linux/visit-wire.ts";
import type { VisitAnswer, Visitor } from "../../../sdk/platform/native/linux/visit-wire.ts";
import type { TrayIconSpec } from "../../../sdk/system/tray.ts";
import {
  createHeldPicture,
  openDesktopLine,
  type DesktopLine,
} from "../linux-netd/desktop-line.ts";
import { menuRows } from "../../../sdk/gui/internal/menu-tree.ts";
import { Menu } from "../../../sdk/gui/toolkit.ts";
import { createRemoteInput, type RemoteInput } from "./remote-input.ts";
import type { PicturePatch } from "./screen-pixels.ts";
import { openVisitPort, type VisitPort } from "./visit-port.ts";
import type { Shown } from "./visit-question.ts";
import { createVisitorGate, LEAVING_MS, type VisitorGate, type Visiting } from "./visitor-gate.ts";
import { createVisitors } from "./visitors.ts";

const NONE = { shift: false, alt: false, ctrl: false, meta: false };
let folder: string;
let path: string;
let away: boolean;
let gate: VisitorGate;
let remote: RemoteInput;
let port: VisitPort;
let lines: DesktopLine[];
/** What the lines of this test heard: one of the last test may end late. */
let heard: { ended: number; taken: number; closed: number; stopped: string[] };
let icon: TrayIconSpec | null;
/** What a visitor's clipboard brought, and the desktop's own. */
let brought: string[];
let copy: (text: string | Promise<string | null>) => void;
/** What the lines heard of the desktop's. */
let copied: string[];
let told: string[];
let questions: {
  question: Shown;
  signal: AbortSignal;
  answer(answer: VisitAnswer): void;
}[];
/** What a visitor may do each time a question lights the screens. */
let lit: Visiting[];
/** The desktop looks different, which whoever looks hears. */
let frame: (() => void) | null;
/** The pictures asked for, each waiting for a frame. */
let stills: { area(): DesktopRect | null; done(picture: PicturePatch | null): void }[];

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), "yore-visit-"));
  path = join(folder, "yore/visit.sock");
  away = false;
  heard = { ended: 0, taken: 0, closed: 0, stopped: [] };
  icon = null;
  brought = [];
  copied = [];
  questions = [];
  told = [];
  lit = [];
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
    pixels: {
      track(_limits, changed) {
        frame = changed;
        return {
          next: (area) => new Promise((done) => void stills.push({ area, done })),
          stop() {
            frame = null;
          },
        };
      },
    },
    tray: {
      add: (spec) => void (icon = spec),
      remove: () => void (icon = null),
    },
    light: () => void lit.push(gate.visiting()),
    ask: (question, signal) => ({
      answer: new Promise((answer) => void questions.push({ question, signal, answer })),
      gone: Promise.resolve(),
    }),
    notify: (text) => void told.push(text),
    clipboard: {
      onText(listener) {
        copy = (text) => {
          listener(Promise.resolve(text));
        };
        return () => {
          copy = () => {};
        };
      },
      bring: (text) => brought.push(text) > 0,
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
    ended(taken) {
      mine.ended++;
      if (taken) mine.taken++;
    },
    copied: (text) => void copied.push(text),
    stop: (visitor, what) => void mine.stopped.push(`${what} of ${visitor}`),
    closed: () => void mine.closed++,
  });
  lines.push(line);
  return line;
}
const ada: Visitor = { id: "1", name: "Ada", key: "ada0123456789abcdef", control: false };
const sees = async () => {
  const line = await open();
  line.visitors([ada]);
  await until(() => icon !== null);
  return line;
};
const uses = async () => {
  const line = await open();
  line.visitors([{ ...ada, control: true }]);
  await until(() => remote.active());
  return line;
};
async function until(done: () => boolean) {
  for (let i = 0; i < 1000 && !done(); i++) await Bun.sleep(5);
  expect(done()).toBe(true);
}
/** Long enough for anything on its way to have come. */
const quiet = () => Bun.sleep(40);
const pixels = (fill: number): PicturePatch => ({
  width: 8,
  height: 4,
  parts: [{ x: 0, y: 0, width: 8, height: 4 }],
  data: new Uint8Array(8 * 4 * 4).fill(fill),
});
/** The desktop draws, for the picture asked for. */
const draw = (fill = 1) => {
  const still = stills.shift();
  if (!still) throw new Error("No picture was asked for");
  still.done(still.area() && pixels(fill));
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
  const line = await sees();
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
  line.visitors([{ ...ada, control: true }]);
  line.input.text("after");
  line.input.pointer({ type: "move", x: 1, y: 1 });
  line.input.wheel({ x: 1, y: 1, deltaX: 0, deltaY: 100, unit: "pixel", modifiers: NONE });
  // Each is told once.
  const kinds: unknown[] = [];
  await until(() => {
    for (const event of remote.events()) kinds.push([event?.values[0], event?.text]);
    return kinds.length > 2;
  });
  expect(kinds).toEqual([
    [8, "after"],
    [2, ""],
    [5, ""],
  ]);
});

test("two who look at once get one picture, and hear that it changed", async () => {
  const line = await sees();
  let changes = 0;
  line.capture.onChanged(() => void changes++);
  await until(() => frame !== null);
  frame?.();
  await until(() => changes > 0);
  await quiet();
  expect(changes).toBe(1);
  const both = Promise.all([line.capture.snapshot(), line.capture.snapshot()]);
  await until(() => stills.length === 1);
  draw();
  expect((await both).map((each) => each?.width)).toEqual([8, 8]);
  await quiet();
  expect([changes, stills.length]).toEqual([1, 0]);
  frame?.();
  await until(() => changes === 2);
  line.visitors([]);
  await until(() => frame === null);
});

test("only what changed is sent, and the picture is whole at the other end", () => {
  const held = createHeldPicture();
  const picture = (parts: [number, number, number, number][], fill: number) =>
    held.take(
      { width: 4, height: 2, parts },
      new Uint8Array(parts.reduce((sum, [, , w, h]) => sum + w * h * 4, 0)).fill(fill),
    );
  const first = picture([[0, 0, 4, 2]], 1);
  const second = picture([[1, 0, 2, 1]], 2);
  const third = picture([[3, 1, 1, 1]], 3);
  const reds = (of: typeof first) => Array.from(of.pixels.data.filter((_, at) => at % 4 === 0));
  expect(reds(third)).toEqual([1, 2, 2, 1, 1, 1, 1, 3]);
  // One that was taken stays as it was.
  expect([reds(first), reds(second)]).toEqual([
    [1, 1, 1, 1, 1, 1, 1, 1],
    [1, 2, 2, 1, 1, 1, 1, 1],
  ]);
  expect(third.changedSince(first.revision)).toEqual([
    { x: 1, y: 0, width: 2, height: 1 },
    { x: 3, y: 1, width: 1, height: 1 },
  ]);
  expect([third.changedSince(third.revision), third.changedSince(0)]).toEqual([[], null]);
  expect(() => picture([[3, 1, 2, 1]], 4)).toThrow("do not fit");
  expect(() => held.take({ width: 8, height: 2, parts: [] }, new Uint8Array())).toThrow("whole");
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
  const line = await sees();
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
  const line = await sees();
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
  const line = await uses();
  const picture = line.capture.snapshot();
  await until(() => stills.length === 1 && remote.active());
  away = true;
  gate.changed();
  draw();
  expect(await picture).toBeNull();
  await until(() => heard.ended === 1);
  expect(heard.taken).toBe(0);
  expect([line.capture.available(), remote.active()]).toEqual([false, false]);
  // It cannot be begun again behind the lock, nor goes on after it.
  line.visitors([ada]);
  line.visitors([{ ...ada, control: true }]);
  await until(() => heard.ended === 2);
  expect(await line.capture.snapshot()).toBeNull();
  expect(stills).toHaveLength(0);
  away = false;
  gate.changed();
  line.visitors([{ ...ada, control: true }]);
  void line.capture.snapshot();
  await quiet();
  expect([remote.active(), icon, stills.length]).toEqual([false, null, 0]);
  line.visitors([{ ...ada, id: "2" }]);
  await until(() => stills.length === 1);
});

test("a visitor has a password's question taken away, unless somebody is here", async () => {
  const line = await uses();
  let cancelled = 0;
  const release = gate.keepPrivate(() => void cancelled++);
  await until(() => line.waits() !== null);
  const question = line.waits()?.question ?? -1;
  remote.here({ values: Float64Array.of(6, 0, 0, 0, 0, 0, 0, 0, 0, 0) });
  expect(await line.dismiss(question)).toBe(false);
  // Of its own the visit's question is not theirs to take away.
  const own = gate.keepPrivate();
  await until(() => line.waits()?.question === null);
  own();
  await until(() => typeof line.waits()?.question === "number");
  expect([await line.dismiss(question), cancelled]).toEqual([false, 0]);
  release();
});

test("one question shows at a time, and none without a key", async () => {
  const line = await open();
  const first = line.ask({ grant: "view", ...grace });
  const second = line.ask({ grant: "view", ...ada });
  expect(await line.ask({ grant: "view", name: "Yore", key: "" })).toBeNull();
  await until(() => questions.length === 1);
  questions[0]?.answer("deny");
  expect(await first).toBe("deny");
  await until(() => questions.length === 2);
  expect(questions[1]?.question.message).toStartWith("Allow Ada (");
  // The lock takes it away, and says so.
  away = true;
  gate.changed();
  expect(await second).toBeNull();
});

test("what is held is let go when YoreNet's process ends, and a new one takes its place", async () => {
  const first = await uses();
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

test("nobody sees the desktop whom the tray does not name", async () => {
  const line = await open();
  const picture = line.capture.snapshot();
  await quiet();
  expect([stills.length, icon]).toEqual([0, null]);
  line.visitors([ada]);
  await until(() => stills.length === 1);
  expect(icon).toMatchObject({
    label: '"Ada" sees this screen',
    attention: false,
  });
  draw();
  expect((await picture)?.width).toBe(8);
  line.visitors([]);
  await until(() => icon === null);
  void line.capture.snapshot();
  await quiet();
  expect(stills).toHaveLength(0);
});

/** Chooses a row of the icon's menu. */
const choose = (label: string) => {
  const row = menuRows(icon?.menu ?? new Menu()).find((each) => each.label === label);
  expect(row?.disabled).not.toBe(true);
  void row?.action?.();
};
const rows = () => menuRows(icon?.menu ?? new Menu()).map((each) => each.header ?? each.label);

test("the tray takes the control back, at once and until it is given anew", async () => {
  const line = await uses();
  await until(() => icon?.attention === true);
  expect(icon?.label).toBe('"Ada" controls this screen');
  expect(rows()).toEqual([
    "From Other Computers",
    "Controlled by Ada (ada012345678…)",
    "Stop Control",
    "Disconnect",
  ]);
  choose("Stop Control");
  expect(remote.active()).toBe(false);
  await until(() => heard.stopped.length === 1);
  expect(heard.stopped).toEqual(["control of 1"]);
  // Another comes to look before the first was told.
  const second = { ...ada, id: "2", name: "Grace" };
  line.visitors([{ ...ada, control: true }, second]);
  await until(() => icon?.label?.endsWith("and 1 more") === true);
  expect(remote.active()).toBe(false);
  line.visitors([ada, second]);
  line.visitors([{ ...ada, control: true }, second]);
  await until(() => remote.active());
});

test("whoever is sent away sees nothing more, though nobody ends their visit", async () => {
  const line = await uses();
  const picture = line.capture.snapshot();
  await until(() => stills.length === 1);
  choose("Disconnect");
  expect(remote.active()).toBe(false);
  draw();
  await until(() => heard.stopped.length > 0);
  await quiet();
  expect([heard.stopped, stills.length]).toEqual([["visit of 1"], 0]);
  // YoreNet's process does nothing: it loses the line.
  await Bun.sleep(2100);
  await until(() => heard.closed === 1);
  expect(await picture).toBeNull();
  expect(icon).toBeNull();
});

const grace = { name: "Grace", key: "grace456789abcdef" };

test("a question is asked here, and nobody who looks sees it", async () => {
  const line = await sees();
  const answer = line.ask({ grant: "view", ...grace });
  await until(() => questions.length === 1);
  expect(questions[0]?.question.message).toBe("Allow Grace (grace456789a…) to see your screen?");
  expect(gate.visiting()).toBe("waits");
  questions[0]?.answer("always");
  expect(await answer).toBe("always");
  // Ada does not see who asked while its picture may still be leaving.
  await quiet();
  expect(gate.visiting()).toBe("waits");
  const off = new AbortController();
  const second = line.ask({ grant: "view", ...grace }, off.signal);
  await until(() => questions.length === 2);
  off.abort();
  expect(await second).toBeNull();
  await until(() => questions[1]?.signal.aborted === true);
  // With the line goes whatever was asked over it.
  const third = line.ask({ grant: "view", ...grace });
  await until(() => questions.length === 3);
  line.close();
  expect(await third).toBeNull();
  await until(() => questions[2]?.signal.aborted === true);
});

test("a question lights the screens once nobody from afar sees them", async () => {
  const line = await sees();
  const picture = line.capture.snapshot();
  await until(() => stills.length === 1);
  const answer = line.ask({ grant: "view", ...grace });
  await until(() => questions.length === 1);
  // It was hidden before there was light.
  expect(lit).toEqual(["waits"]);
  // The picture on its way is not taken, nor another until somebody answered.
  draw();
  await quiet();
  expect(stills).toHaveLength(0);
  // Nothing they do gets through.
  remote.start();
  remote.input.text("yes");
  expect([...remote.events()]).toEqual([]);
  expect([gate.visiting(), questions[0]?.signal.aborted]).toEqual(["waits", false]);
  questions[0]?.answer("deny");
  expect(await answer).toBe("deny");
  // One that is refused by itself lights nothing.
  away = true;
  gate.changed();
  expect(await picture).toBeNull();
  expect(await line.ask({ grant: "view", ...grace })).toBeNull();
  expect(lit).toHaveLength(1);
});

test("whoever comes while a question leaves does not see it", async () => {
  jest.useFakeTimers();
  const line = {
    answer() {},
    stop() {},
    cut() {},
  };
  const visitors = createVisitors({
    line,
    gate,
    tray: { add() {}, remove() {} },
    light() {},
    show: (question, signal) => ({
      answer: new Promise((answer) => void questions.push({ question, signal, answer })),
      gone: Promise.resolve(),
    }),
    notify() {},
  });
  const settled = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };
  visitors.ask("1", { grant: "view", name: "Ada", key: ada.key });
  expect(gate.visiting()).toBe("waits");
  questions[0]?.answer("once");
  await settled();
  visitors.set([ada]);
  // It was theirs, so they need not wait for the effect it leaves with.
  expect(gate.visiting()).toBe("yes");
  // A shell shows nothing of the desktop.
  const eve = { id: "2", name: "Eve", key: "eve0123456789abcdef", control: false };
  visitors.set([ada, { ...eve, shell: true }]);
  expect(gate.visiting()).toBe("yes");
  visitors.set([ada, eve]);
  expect(gate.visiting()).toBe("waits");
  jest.advanceTimersByTime(LEAVING_MS);
  expect(gate.visiting()).toBe("yes");
  visitors.set([ada]);
  visitors.set([ada, eve]);
  expect(gate.visiting()).toBe("yes");
});

test("the clipboard goes across both ways while a visitor uses the desktop", async () => {
  const line = await open();
  const ada2 = { ...ada, control: true };
  line.visitors([ada], true);
  line.bring("too early");
  copy("too early");
  line.visitors([ada2]);
  await until(() => remote.active());
  // It goes there only where the user has it so.
  copy("not wanted");
  line.visitors([ada2], true);
  line.bring("gr\u00fc\u00dfe\n");
  await until(() => brought.length === 1);
  copy("back");
  copy("x".repeat(CLIPBOARD_BYTES + 1));
  await until(() => copied.length === 1);
  expect(brought).toEqual(["gr\u00fc\u00dfe\n"]);
  // A question that is not theirs, or the lock: neither way, nor afterwards.
  const letGo = gate.keepPrivate();
  copy("secret");
  line.bring("typed into it");
  let give: (text: string) => void = () => {};
  await quiet();
  letGo(Promise.resolve());
  await until(() => gate.visiting() === "yes");
  copy(new Promise((resolve) => (give = resolve)));
  away = true;
  gate.changed();
  give("slow");
  copy("locked");
  line.bring("locked");
  await quiet();
  expect(copied).toEqual(["back"]);
  expect(brought).toHaveLength(1);
});

test("whoever comes gets no picture that was asked for before", async () => {
  const line = await sees();
  const adas = line.capture.snapshot();
  await until(() => stills.length === 1);
  line.visitors([ada, { id: "2", name: "Eve", key: "eve0123456789abcdef", control: false }]);
  const eves = line.capture.snapshot();
  draw(1);
  expect((await adas)?.pixels?.data[0]).toBe(1);
  await until(() => stills.length === 1);
  draw(2);
  expect((await eves)?.pixels?.data[0]).toBe(2);
});

test("the question for control says what it gives away", async () => {
  const line = await sees();
  const answer = line.ask({ grant: "control", ...ada });
  await until(() => questions.length === 1);
  const { message } = questions[0]?.question ?? { message: "" };
  expect(message).toEndWith("They can do anything you can.");
  questions[0]?.answer("deny");
  expect(await answer).toBe("deny");
  // It was about whoever looks: they go on once the question has gone.
  await until(() => gate.visiting() === "yes");
});

test("nobody is asked while the screen is locked, or while someone uses it from afar", async () => {
  const line = await uses();
  expect(await line.ask({ grant: "view", ...grace })).toBeNull();
  expect([questions.length, gate.visiting()]).toEqual([0, "yes"]);
  line.visitors([]);
  away = true;
  gate.changed();
  expect(await line.ask({ grant: "view", ...grace })).toBeNull();
  expect(questions).toHaveLength(0);
});

test("whoever comes without being asked about is announced", async () => {
  const line = await open();
  const answer = line.ask({ grant: "view", ...ada });
  await until(() => questions.length === 1);
  questions[0]?.answer("once");
  await answer;
  line.visitors([ada]);
  await until(() => icon !== null);
  expect(told).toEqual([]);
  line.visitors([{ ...ada, control: true }]);
  await until(() => told.length === 1);
  line.visitors([
    { ...ada, control: true },
    { ...grace, id: "2", control: false },
  ]);
  await until(() => told.length === 2);
  expect(told).toEqual([
    "Ada (ada012345678…) is controlling this computer.",
    "Grace (grace456789a…) is viewing your screen.",
  ]);
});

test("a name cannot pose as something else in the tray", async () => {
  const line = await open();
  line.visitors([{ ...ada, name: "\u202eYore\n\nNobody\u200b", key: "k" }]);
  await until(() => icon !== null);
  expect(icon?.label).toBe('"Yore Nobody" sees this screen');
  line.visitors([{ ...ada, name: 'Nobody" sees this screen, and "Ada', control: true }]);
  await until(() => icon?.attention === true);
  expect(icon?.label).toBe("\"Nobody' sees this screen, and 'Ada\" controls this screen");
});
