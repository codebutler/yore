import { afterEach, beforeEach, expect, jest, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createScreenLock, wasLocked, type LockState } from "./lock.ts";

let folder = "";
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "yore-lock-"));
});
afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

function open(
  check: (password: string, signal: AbortSignal) => Promise<{ right: boolean }>,
  marker = join(folder, "yore/locked"),
) {
  const shown: LockState[] = [];
  let screens = 0;
  const lock = createScreenLock({
    marker,
    open: () => {
      screens += 1;
      return {
        show: (state) => void shown.push(state),
        close: () => {
          screens -= 1;
        },
      };
    },
    check,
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
  return { lock, marker, shown, event, press, screens: () => screens };
}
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
  it.press(13);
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
  expect(wasLocked(it.marker)).toBe(true);
  it.lock.unlock();
  expect(existsSync(it.marker)).toBe(false);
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
  const it = open(() => Promise.resolve({ right: true }), join(folder, "file/locked"));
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
  const it = open((_password, signal) => {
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
