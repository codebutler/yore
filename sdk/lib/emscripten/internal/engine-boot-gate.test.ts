import { describe, expect, test } from "bun:test";
import { BootCancelledError, createBootGate, isBootCancelled } from "./engine-boot-gate.ts";

describe("createBootGate", () => {
  test("begin() is current until cancel()", () => {
    const gate = createBootGate("dosbox");
    const token = gate.begin();
    expect(gate.isCurrent(token)).toBe(true);
    expect(() => {
      gate.throwIfCancelled(token);
    }).not.toThrow();
  });

  test("cancel() invalidates the attempt and runs abort", () => {
    const gate = createBootGate("dosbox");
    const token = gate.begin();
    const calls: string[] = [];
    token.abort = () => calls.push("abort");

    gate.cancel();

    expect(calls).toEqual(["abort"]);
    expect(gate.isCurrent(token)).toBe(false);
    expect(() => {
      gate.throwIfCancelled(token);
    }).toThrow(BootCancelledError);
    expect(() => {
      gate.throwIfCancelled(token);
    }).toThrow("dosbox: boot cancelled");
  });

  test("cancel() is a no-op abort when nothing is in flight", () => {
    const gate = createBootGate("scummvm");
    expect(() => {
      gate.cancel();
    }).not.toThrow();
  });

  test("begin() aborts a leftover previous attempt", () => {
    const gate = createBootGate("dosbox");
    const first = gate.begin();
    const calls: string[] = [];
    first.abort = () => calls.push("abort");

    const second = gate.begin();

    expect(calls).toEqual(["abort"]);
    expect(gate.isCurrent(first)).toBe(false);
    expect(gate.isCurrent(second)).toBe(true);
  });

  test("a later begin() does not revive a cancelled attempt", () => {
    const gate = createBootGate("tic80");
    const first = gate.begin();
    first.abort = () => {};
    gate.cancel();
    const second = gate.begin();

    expect(gate.isCurrent(first)).toBe(false);
    expect(gate.isCurrent(second)).toBe(true);
    expect(() => {
      gate.throwIfCancelled(first);
    }).toThrow(BootCancelledError);
    expect(() => {
      gate.throwIfCancelled(second);
    }).not.toThrow();
  });

  test("clearing abort after publish means cancel only invalidates", () => {
    const gate = createBootGate("dosbox");
    const token = gate.begin();
    const calls: string[] = [];
    token.abort = () => calls.push("abort");
    token.abort = null;

    gate.cancel();

    expect(calls).toEqual([]);
    expect(gate.isCurrent(token)).toBe(false);
  });
});

describe("isBootCancelled", () => {
  test("recognizes BootCancelledError", () => {
    expect(isBootCancelled(new BootCancelledError("dosbox"))).toBe(true);
    expect(isBootCancelled(new Error("dosbox: boot cancelled"))).toBe(false);
    expect(isBootCancelled("dosbox: boot cancelled")).toBe(false);
  });
});
