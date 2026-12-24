import { afterEach, beforeEach, expect, jest, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LockControl, LockState } from "./lock-state.ts";
import type { KeyInput } from "../../../sdk/platform/keyboard.ts";
import { createScreenLock, isLockKey, type LockHelp } from "./lock.ts";
import { openLogin } from "./own-login.ts";

let folder = "";
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "yore-lock-"));
});
afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

function open(
  check: (password: string, help: LockHelp) => Promise<{ right: boolean }>,
  {
    runtime = folder,
    sleep,
    keyboard,
  }: {
    runtime?: string;
    sleep?: { offered(): boolean; act(): Promise<void> };
    keyboard?: { inUse(): string | null; next(): void; look(): void };
  } = {},
) {
  const shown: LockState[] = [];
  let screens = 0;
  const { lock: mark } = openLogin(runtime, undefined);
  const lock = createScreenLock({
    mark,
    open: () => {
      screens += 1;
      return {
        root: 1,
        control: () => null,
        show: (state) => void shown.push(state),
        // Sleep is at 10, OK at 20, the keyboard's layout at 30.
        at: (x) =>
          (x === 10
            ? "sleep"
            : x === 20
              ? "ok"
              : x === 30
                ? "keyboard"
                : null) satisfies LockControl | null,
        close: () => {
          screens -= 1;
        },
      };
    },
    check,
    ...(sleep ? { sleep } : {}),
    ...(keyboard ? { keyboard } : {}),
  });
  const event = (kind: number, at: Record<number, number> = {}, text = "") =>
    lock.take({
      values: Object.assign(
        Array.from({ length: 16 }, () => 0),
        { 0: kind },
        at,
      ),
      text,
    } as unknown as Parameters<typeof lock.take>[0]);
  const press = (code: number, scan = code) => [
    event(6, { 6: code, 7: scan }),
    event(7, { 6: code, 7: scan }),
  ];
  return { lock, mark, shown, event, press, screens: () => screens };
}
/** As the key events have them (yore-native's input.rs). */
const [ALT, CTRL, CAPS_LOCK] = [1 << 1, 1 << 2, 1 << 4];
const settle = () => Bun.sleep(1);

test("every press and key is the lock's while it is up, and nobody's else", () => {
  const it = open(() => Promise.resolve({ right: false }));
  for (const kind of [2, 3, 4, 5, 6, 7, 8, 9]) expect(it.event(kind)).toBe(false);
  it.lock.lock();
  for (const kind of [2, 3, 5, 6, 8, 9]) expect(it.event(kind, { 7: 40 }, "x")).toBe(true);
  // A window or a screen that changes is still the desktop's to hear.
  for (const kind of [1, 10, 11, 37]) expect(it.event(kind)).toBe(false);
});

test("only the right password opens it, and a wrong one is said to be", async () => {
  const given: string[] = [];
  const it = open((password) => {
    given.push(password);
    return Promise.resolve({ right: password === "sesame" });
  });
  it.lock.lock();
  it.event(8, {}, "sésamé");
  it.press(8);
  it.press(13);
  await settle();
  expect(it.lock.locked()).toBe(true);
  expect(it.shown.at(-1)).toMatchObject({ mode: "refused", typed: 0 });
  expect(given).toEqual(["sésam"]);
  it.event(8, {}, "zzz");
  it.press(27);
  it.event(8, {}, "sesame");
  expect(it.event(6, { 6: 13, 7: 40 })).toBe(true);
  await settle();
  expect(it.lock.locked()).toBe(false);
  expect(it.screens()).toBe(0);
  // The Enter that opened it is let go of now, and no program hears that.
  expect(it.event(7, { 6: 13, 7: 40 })).toBe(true);
  expect(it.event(6, { 6: 97, 7: 4 })).toBe(false);
});

test("a key held when it closes is let go of where it was pressed", () => {
  const it = open(() => Promise.resolve({ right: false }));
  it.event(6, { 6: 0x400000e3, 7: 227 });
  it.lock.lock();
  expect(it.event(7, { 6: 0x400000e3, 7: 227 })).toBe(false);
});

test("a check that fails keeps it shut, and a desktop started again is locked", async () => {
  const it = open(() => Promise.reject(new Error("no helper")));
  it.lock.lock();
  it.event(8, {}, "sesame");
  it.press(13);
  await settle();
  expect(it.lock.locked()).toBe(true);
  expect(it.shown.at(-1)).toMatchObject({ mode: "failed", message: "no helper" });
  it.lock.dispose();
  expect(it.mark.wasLocked()).toBe(true);
  it.lock.unlock();
  expect(it.mark.wasLocked()).toBe(false);
});

test("a finger put down on a locked screen is the lock's until it is lifted", () => {
  const it = open(() => Promise.resolve({ right: false }));
  const finger = (phase: number, id: number) => it.event(39, { 4: phase, 5: id });
  expect(finger(1, 1)).toBe(false);
  it.lock.lock();
  expect(finger(1, 2)).toBe(true);
  // One that was down before moves nothing more, and its window hears it go.
  expect(finger(2, 1)).toBe(true);
  expect(finger(3, 1)).toBe(false);
  it.lock.unlock();
  expect(finger(2, 2)).toBe(true);
  expect(finger(3, 2)).toBe(true);
  expect(finger(1, 2)).toBe(false);
});

test("it locks though the file that says so cannot be written", () => {
  const warned = spyOn(console, "warn").mockImplementation(() => {});
  writeFileSync(join(folder, "file"), "");
  const it = open(() => Promise.resolve({ right: true }), {
    runtime: join(folder, "file"),
  });
  it.lock.lock();
  expect(it.lock.locked()).toBe(true);
  expect(it.screens()).toBe(1);
  expect(it.event(6, { 7: 4 })).toBe(true);
  expect(warned).toHaveBeenCalled();
  it.lock.unlock();
  expect(it.lock.locked()).toBe(false);
  warned.mockRestore();
});

test("Escape gives up only a check that hangs, and its answer no longer counts", async () => {
  jest.useFakeTimers();
  let late: (answer: { right: boolean }) => void = () => {};
  let given: AbortSignal | undefined;
  const it = open((_password, { signal }) => {
    given = signal;
    return new Promise((resolve) => (late = resolve));
  });
  it.lock.lock();
  it.event(8, {}, "sesame");
  it.press(13);
  // A wrong password's wait, and its count, are not to be skipped.
  jest.advanceTimersByTime(9000);
  it.press(27);
  expect(given?.aborted).toBe(false);
  expect(it.shown.at(-1)?.mode).toBe("checking");
  jest.advanceTimersByTime(1000);
  expect(it.shown.at(-1)?.message).toContain("Escape");
  it.press(27);
  jest.useRealTimers();
  expect(given?.aborted).toBe(true);
  expect(it.shown.at(-1)).toMatchObject({ mode: "waiting", typed: 0 });
  late({ right: true });
  await settle();
  expect(it.lock.locked()).toBe(true);
});

test("what the system asks beside the password is answered here, and Escape goes back", async () => {
  const asked: (string | null)[] = [];
  let signal: AbortSignal | undefined;
  const it = open(async (password, help) => {
    signal = help.signal;
    help.say("Look at the reader");
    const code = await help.ask("Code: ", false);
    asked.push(code, await help.ask("PIN: ", true));
    return { right: password === "sesame" && code === "42" };
  });
  it.lock.lock();
  it.event(8, {}, "sesame");
  it.press(13);
  expect(it.shown.at(-1)).toMatchObject({
    mode: "waiting",
    typed: 0,
    message: "Look at the reader",
    question: { text: "Code: ", secret: false },
  });
  it.event(8, {}, "42");
  // Only what is no secret is shown as it is typed.
  expect(it.shown.at(-1)?.answer).toBe("42");
  it.press(13);
  await settle();
  it.event(8, {}, "9");
  expect(it.shown.at(-1)).toMatchObject({ answer: "", typed: 1, question: { secret: true } });
  it.press(27);
  await settle();
  expect(asked).toEqual(["42", null]);
  expect(signal?.aborted).toBe(true);
  expect(it.shown.at(-1)).toMatchObject({ mode: "waiting", question: null, typed: 0 });
  expect(it.lock.locked()).toBe(true);
});

test("Enter alone lets a finger do, and sends no empty password", async () => {
  const given: (string | null)[] = [];
  const it = open(async (password, help) => {
    given.push(password, await help.ask("Password: ", true));
    return { right: false };
  });
  it.lock.lock();
  it.press(13);
  it.press(13);
  it.event(6, { 6: 13, 7: 40, 9: 1 });
  await settle();
  expect(given).toEqual([]);
  it.event(8, {}, "sesame");
  it.press(13);
  await settle();
  expect(given).toEqual(["", "sesame"]);
});

test("what is typed before the password is asked for is not lost, nor shown to others", async () => {
  let ask = (_secret: boolean) => {};
  const given: (string | null)[] = [];
  const it = open((_password, help) => {
    ask = (secret) => {
      void help.ask("It: ", secret).then((answer) => given.push(answer));
    };
    return new Promise(() => {});
  });
  it.lock.lock();
  it.press(13);
  it.event(8, {}, "sesamex");
  it.press(8);
  expect(it.shown.at(-1)).toMatchObject({ mode: "checking", typed: 6, answer: "" });
  ask(true);
  it.press(13);
  await settle();
  expect(given).toEqual(["sesame"]);
  // Nothing is taken while a password is being looked at.
  it.event(8, {}, "x");
  expect(it.shown.at(-1)).toMatchObject({ mode: "checking", typed: 0 });
  it.lock.unlock();
  it.lock.lock();
  it.press(13);
  it.event(8, {}, "sesame");
  ask(false);
  expect(it.shown.at(-1)).toMatchObject({ mode: "waiting", typed: 0, answer: "" });
});

test("a question takes no time from a check, and the wait after it does", () => {
  jest.useFakeTimers();
  const it = open(async (_password, help) => {
    await help.ask("Code: ", false);
    return new Promise(() => {});
  });
  it.lock.lock();
  it.event(8, {}, "sesame");
  it.press(13);
  jest.advanceTimersByTime(60_000);
  expect(it.shown.at(-1)?.message).toBe("");
  it.press(13);
  jest.advanceTimersByTime(10_000);
  expect(it.shown.at(-1)?.message).toContain("Escape");
  jest.useRealTimers();
});

test("its buttons are the pointer's, a finger's and Tab's, and Space is no letter on them", async () => {
  let slept = 0;
  let checked = 0;
  const it = open(
    () => {
      checked += 1;
      return Promise.resolve({ right: false });
    },
    {
      sleep: {
        offered: () => true,
        act: () => {
          slept += 1;
          return Promise.reject(new Error("Not now."));
        },
      },
    },
  );
  it.lock.lock();
  const mouse = (kind: number, x: number, button = 1) => it.event(kind, { 2: x, 4: button });
  mouse(3, 10);
  expect(it.shown.at(-1)).toMatchObject({ focus: "sleep", pressed: "sleep" });
  // Let go somewhere else, it was not meant.
  mouse(4, 0);
  mouse(3, 10, 3);
  mouse(4, 10, 3);
  expect(slept).toBe(0);
  mouse(3, 10);
  mouse(4, 10);
  expect(slept).toBe(1);
  await settle();
  expect(it.shown.at(-1)?.message).toBe("The computer did not go to sleep. Not now.");
  it.event(39, { 2: 20, 4: 1, 5: 7 });
  it.event(39, { 2: 20, 4: 3, 5: 7 });
  await settle();
  expect(checked).toBe(1);
  it.press(9);
  it.press(32, 44);
  it.event(8, {}, " ");
  expect(slept).toBe(2);
  expect(it.shown.at(-1)?.typed).toBe(0);
  it.press(9);
  expect(it.shown.at(-1)?.focus).toBe("ok");
  it.event(8, {}, "a b");
  expect(it.shown.at(-1)).toMatchObject({ focus: "answer", typed: 3 });
  it.event(6, { 6: 9, 7: 43, 8: 1 });
  expect(it.shown.at(-1)?.focus).toBe("ok");
});

test("locked under Russian, it is switched to type a Latin password", async () => {
  let layout = "Russian";
  const given: string[] = [];
  const it = open(
    (password) => {
      given.push(password);
      return Promise.resolve({ right: password === "sesame" });
    },
    {
      keyboard: {
        inUse: () => layout,
        next: () => void (layout = layout === "Russian" ? "English (US)" : "Russian"),
        look: () => {},
      },
    },
  );
  it.lock.lock();
  expect(it.shown.at(-1)).toMatchObject({ keyboard: "Russian" });
  // Ctrl+Alt+Space, held a while.
  for (const repeat of [0, 1])
    expect(it.event(6, { 6: 32, 7: 44, 8: CTRL | ALT, 9: repeat })).toBe(true);
  expect(it.shown.at(-1)).toMatchObject({ keyboard: "English (US)", typed: 0 });
  // Caps Lock is said as well.
  it.event(6, { 6: 65, 7: 4, 8: CAPS_LOCK });
  expect(it.shown.at(-1)).toMatchObject({ capsLock: true, typed: 0 });
  // By the pointer, and back again.
  for (let times = 0; times < 2; times++) {
    it.event(3, { 2: 30, 4: 1 });
    it.event(4, { 2: 30, 4: 1 });
  }
  expect(it.shown.at(-1)).toMatchObject({ keyboard: "English (US)", focus: "answer" });
  // Tab goes there too.
  it.press(9);
  expect(it.shown.at(-1)?.focus).toBe("keyboard");
  it.press(27);
  it.event(8, {}, "sesame");
  it.press(13);
  await settle();
  expect([given, it.lock.locked()]).toEqual([["sesame"], false]);
});

test("the password is edited as in any field, and what was selected is replaced", async () => {
  const given: string[] = [];
  const it = open((password) => {
    given.push(password);
    return Promise.resolve({ right: false });
  });
  const [DELETE, HOME, LEFT, KEY_A] = [127, 0x4000004a, 0x40000050, 4];
  it.lock.lock();
  it.event(8, {}, "xsesamee");
  it.press(HOME);
  it.press(DELETE);
  expect(it.shown.at(-1)).toMatchObject({ typed: 7, caret: 0, selected: [0, 0] });
  it.press(0x4000004d);
  it.press(LEFT);
  it.press(DELETE);
  it.press(13);
  await settle();
  expect(it.shown.at(-1)).toMatchObject({ mode: "refused", typed: 0, caret: 0 });
  // To move in it does not take away what is said of the last one.
  it.press(HOME);
  expect(it.shown.at(-1)).toMatchObject({ mode: "refused" });
  it.event(8, {}, "wrong");
  it.event(6, { 6: 97, 7: KEY_A, 8: CTRL });
  expect(it.shown.at(-1)).toMatchObject({ mode: "waiting", caret: 5, selected: [0, 5] });
  it.event(8, {}, "good");
  // In a layout with no Latin letters Ctrl+A is the same key; no other is.
  it.event(6, { 6: 0x44f, 7: 29, 8: CTRL });
  expect(it.shown.at(-1)).toMatchObject({ typed: 4, selected: [4, 4] });
  it.event(6, { 6: 0x444, 7: KEY_A, 8: CTRL });
  expect(it.shown.at(-1)).toMatchObject({ typed: 4, selected: [0, 4] });
  it.event(8, {}, "sesame");
  it.press(13);
  await settle();
  expect(given).toEqual(["sesame", "sesame"]);
});

test("Super+L locks, and no other key with an L in it", () => {
  const key = (of: Partial<KeyInput>) =>
    isLockKey({ kind: "down", key: "l", code: "KeyL", meta: true, ...of } as KeyInput);
  expect([key({}), key({ key: "L" })]).toEqual([true, true]);
  for (const other of [
    { meta: false },
    { ctrl: true },
    { alt: true },
    { shift: true },
    { repeat: true },
    { kind: "up" },
    { key: "n" },
  ] as const)
    expect(key(other)).toBe(false);
});
