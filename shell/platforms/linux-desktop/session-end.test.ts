import { expect, test } from "bun:test";
import type { SavingProgram } from "../../../sdk/platform/native/linux/still-saving.ts";
import type { ReadSignal } from "../../../sdk/std/signal.ts";
import { sayEach } from "./say-each.ts";
import { createSessionEnd, type OpenWindow } from "./session-end.ts";

const window = (id: number, label: string, more: Partial<OpenWindow> = {}): OpenWindow => ({
  id,
  pid: id * 100,
  label,
  own: false,
  child: false,
  ...more,
});

function setUp(
  open: OpenWindow[],
  options: {
    readonly graceMs?: number;
    readonly cleared?: boolean | "despite";
    readonly refused?: boolean;
  } = {},
) {
  const log: string[] = [];
  const running = new Set(open.map((each) => each.pid));
  const saving: SavingProgram[] = [];
  const asked: {
    readonly programs: ReadSignal<readonly string[]>;
    readonly gone: AbortSignal;
    answer(go: boolean): void;
  }[] = [];
  /** A window goes, and its program with it. */
  const shut = (id: number) => {
    const at = open.findIndex((each) => each.id === id);
    const [gone] = open.splice(at, 1);
    if (gone) running.delete(gone.pid);
  };
  const end = createSessionEnd({
    windows: () => [...open],
    saving: () => [...saving],
    close: (id) => void log.push(`close ${String(id)}`),
    quit: (pid) => void log.push(`quit ${String(pid)}`),
    isRunning: (pid) => running.has(pid),
    stopPrograms() {
      log.push("stop");
      return Promise.resolve();
    },
    ask: (purpose, programs, gone) =>
      new Promise((answer) => {
        log.push(`ask ${purpose}`);
        asked.push({ programs, gone, answer });
      }),
    computer: {
      cleared(purpose) {
        log.push(`clear ${purpose}`);
        return Promise.resolve(options.cleared ?? true);
      },
      turnOff(purpose, despite) {
        log.push(`${purpose}${despite ? " despite" : ""}`);
        return options.refused ? Promise.reject(new Error("Not authorized")) : Promise.resolve();
      },
    },
    end: (how) => void log.push(`end ${how}`),
    graceMs: options.graceMs ?? 20,
    lookMs: 1,
  });
  return { log, asked, shut, open, running, saving, end };
}

const until = async (done: () => boolean) => {
  for (let i = 0; i < 400 && !done(); i++) await Bun.sleep(5);
  expect(done()).toBe(true);
};

test("every program is asked to close, and the session ends once they have", async () => {
  const rig = setUp(
    [
      window(1, "Text", { own: true, pid: 100 }),
      window(2, "Text", { own: true, pid: 100 }),
      window(3, "Firefox"),
      window(4, "Firefox", { child: true, pid: 300 }),
    ],
    { graceMs: 5000 },
  );
  const done = rig.end.ask("logoff");
  // Yore's quits as a whole; a dialog is not closed for its program.
  expect(rig.log).toEqual(["close 3", "quit 100"]);
  expect(rig.end.ending()).toBe(true);
  rig.shut(3);
  rig.shut(4);
  rig.open.length = 0;
  await Bun.sleep(20);
  // Text's windows are gone, but it still writes.
  expect(rig.log).not.toContain("stop");
  rig.running.clear();
  await done;
  expect(rig.log.slice(2)).toEqual(["stop", "end logoff"]);
});

test("those that stay open are named, and the user may do without them", async () => {
  const { end, asked, shut, log } = setUp([
    window(1, "Text", { own: true }),
    window(2, "Gimp"),
    window(3, "Gimp"),
  ]);
  const done = end.ask("restart");
  await until(() => asked.length === 1);
  const [question] = asked;
  expect(question?.programs.get()).toEqual(["Text", "Gimp"]);
  shut(1);
  await until(() => question?.programs.get().length === 1);
  expect(log).not.toContain("stop");
  question?.answer(true);
  await done;
  expect(log.slice(-3)).toEqual(["ask restart", "stop", "end restart"]);
});

test("a program that is still saving is waited for, with a window or without", async () => {
  const { end, asked, saving, running, log } = setUp([]);
  saving.push(
    { pid: 100, label: "Machines", file: "“letter”", isApp: true },
    { pid: 200, label: "File Sharing", file: "“budget”", isApp: false },
  );
  running.add(100);
  const done = end.ask("logoff");
  // Of the two only the app is told to end: the session may stay after all.
  expect(log).toEqual(["quit 100"]);
  await until(() => asked.length === 1);
  const names = () => asked[0]?.programs.get();
  expect(names()).toEqual([
    "Machines: still saving “letter”",
    "File Sharing: still saving “budget”",
  ]);
  saving.shift();
  running.clear();
  await until(() => names()?.length === 1);
  expect(log).not.toContain("stop");
  saving.length = 0;
  await done;
  expect(asked[0]?.gone.aborted).toBe(true);
  expect(log.slice(-2)).toEqual(["stop", "end logoff"]);
});

test("a disk that never answers holds the session no longer than the user wants", async () => {
  const { end, asked, open, saving, log } = setUp([window(1, "Machines", { own: true })]);
  saving.push({ pid: 100, label: "Machines", file: "“letter”", isApp: true });
  const done = end.ask("shutdown");
  await until(() => asked.length === 1);
  // Its window says no more than that.
  expect(asked[0]?.programs.get()).toEqual(["Machines: still saving “letter”"]);
  open.length = 0;
  await Bun.sleep(50);
  expect(log).not.toContain("stop");
  asked[0]?.answer(true);
  await done;
  expect(log.slice(-3)).toEqual(["shutdown", "stop", "end logoff"]);
});

test("one of Yore's with no window that saves nothing gets its moment and no more", async () => {
  const { end, asked, open, running, log } = setUp([window(1, "Text", { own: true })]);
  const done = end.ask("logoff");
  open.length = 0;
  await done;
  expect(running.size).toBe(1);
  expect(asked).toEqual([]);
  expect(log).toEqual(["quit 100", "stop", "end logoff"]);
});

test("the question goes away when the last program closes", async () => {
  const { end, asked, shut, log } = setUp([window(1, "Gimp")]);
  const done = end.ask("logoff");
  await until(() => asked.length === 1);
  shut(1);
  await done;
  expect(asked[0]?.gone.aborted).toBe(true);
  expect(log.at(-1)).toBe("end logoff");
});

test("Cancel leaves the session, and what is open in it, as it is", async () => {
  const { end, asked, log } = setUp([window(1, "Gimp")]);
  const done = end.ask("logoff");
  await until(() => asked.length === 1);
  asked[0]?.answer(false);
  await done;
  expect(log).toEqual(["close 1", "ask logoff"]);
  expect(end.ending()).toBe(false);
  // It may be asked again.
  const again = end.ask("restart");
  await until(() => asked.length === 2);
  asked[1]?.answer(true);
  await again;
  expect(log.at(-1)).toBe("end restart");
});

test("an end nobody asked for asks nobody, and does not wait for an answer", async () => {
  const { end, asked, log } = setUp([window(1, "Gimp")]);
  const waiting = end.ask("restart");
  await until(() => asked.length === 1);
  await end.now("logoff");
  await waiting;
  expect(asked[0]?.gone.aborted).toBe(true);
  expect(log).toEqual(["close 1", "ask restart", "stop", "end logoff"]);
  await end.now("fault");
  expect(log).toHaveLength(4);
});

test("the computer goes off once every program closed, and the desktop as at a log off", async () => {
  const { end, log, shut } = setUp([window(1, "Gimp")], { graceMs: 5000 });
  const done = end.ask("shutdown");
  await until(() => log.includes("close 1"));
  expect(log).toEqual(["clear shutdown", "close 1"]);
  shut(1);
  await done;
  expect(log.slice(2)).toEqual(["shutdown", "stop", "end logoff"]);
});

test("nothing closes while the user would rather wait for what stands against it", async () => {
  const waits = setUp([window(1, "Gimp")], { cleared: false });
  await waits.end.ask("reboot");
  expect(waits.log).toEqual(["clear reboot"]);
  expect(waits.end.ending()).toBe(false);
  const goes = setUp([], { cleared: "despite" });
  await goes.end.ask("reboot");
  expect(goes.log).toEqual(["clear reboot", "reboot despite", "stop", "end logoff"]);
});

test("the session goes on when the system refuses", async () => {
  const { end, log } = setUp([], { refused: true });
  expect(await end.ask("shutdown").catch(String)).toContain("Not authorized");
  expect(log).toEqual(["clear shutdown", "shutdown"]);
  expect(end.ending()).toBe(false);
});

test("the user is asked again when they turn to something else, and that is what happens", async () => {
  const { end, asked, log } = setUp([window(1, "Gimp")]);
  const first = end.ask("logoff");
  await until(() => asked.length === 1);
  const second = end.ask("shutdown");
  await until(() => asked.length === 2);
  expect(asked[0]?.gone.aborted).toBe(true);
  asked[1]?.answer(true);
  await Promise.all([first, second]);
  expect(log.slice(-4)).toEqual(["ask shutdown", "shutdown", "stop", "end logoff"]);
});

test("what programs say of themselves stays short", () => {
  expect(sayEach(["Backup:\n\n copies  files", "b"])).toBe("Backup: copies files\nb");
  expect(sayEach(["Rip\u202e: gnitirw", "\u2067x\u2069"])).toBe("Rip: gnitirw\nx");
  const long = sayEach(Array.from({ length: 300 }, () => "x".repeat(5000)));
  expect(long.split("\n")).toHaveLength(9);
  expect(long).toEndWith("and 292 more");
  expect(long.length).toBeLessThan(1000);
});

test("of three asked for in one breath the last is done", async () => {
  const { log, asked, end } = setUp([window(1, "Text", { own: true, pid: 100 })]);
  const first = end.ask("logoff");
  const others = [end.ask("shutdown"), end.ask("logoff")];
  await until(() => asked.length > 0);
  asked.at(-1)?.answer(true);
  await Promise.all([first, ...others]);
  expect(log).toContain("end logoff");
  expect(log.filter((each) => each.includes("shutdown"))).toEqual([]);
});
