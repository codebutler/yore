import { describe, expect, test } from "bun:test";
import { applyWaylandBodySize, type WaylandBodySizeRecord } from "./window-body-size.ts";

type Identity = { readonly name: string };

function fixture() {
  const win: Identity = { name: "current" };
  const record: WaylandBodySizeRecord<Identity> = { win };
  const calls: string[] = [];
  let maximized = false;
  let resizing = false;
  let succeeds = true;
  let thrown: Error | null = null;
  let reenter: (() => void) | null = null;
  const host = {
    setBodySize(target: Identity, width: number, height: number) {
      calls.push(`${target.name}:${width}x${height}`);
      const outcome = thrown ?? succeeds;
      const callback = reenter;
      reenter = null;
      callback?.();
      if (outcome instanceof Error) throw outcome;
      return outcome;
    },
    isMaximized: () => maximized,
    isResizing: () => resizing,
  };
  const apply = (width: number, height: number) =>
    applyWaylandBodySize(record, width, height, host);
  return {
    win,
    record,
    calls,
    apply,
    maximize: () => (maximized = true),
    resize: () => (resizing = true),
    fail: () => (succeeds = false),
    accept: () => (succeeds = true),
    recover: () => {
      succeeds = true;
      thrown = null;
    },
    throw: (error: Error) => (thrown = error),
    reenter: (callback: () => void) => (reenter = callback),
  };
}

describe("Wayland body-size realization", () => {
  test("deduplicates only an accepted current size", () => {
    const value = fixture();
    value.apply(320, 240);
    value.apply(320, 240);
    expect(value.calls).toEqual(["current:320x240"]);
    expect(value.record._framedSize).toEqual({ win: value.win, framed: "320x240" });
  });

  test("does not carry size dedup across a replacement window", () => {
    const value = fixture();
    value.apply(640, 480);
    value.record.win = { name: "replacement" };
    value.apply(640, 480);
    expect(value.calls).toEqual(["current:640x480", "replacement:640x480"]);
    expect(value.record._framedSize).toEqual({
      win: value.record.win,
      framed: "640x480",
    });
  });

  test("keeps a rejected size retryable", () => {
    const value = fixture();
    value.fail();
    value.apply(320, 240);
    expect(value.record._framedSize).toBeUndefined();
    value.accept();
    value.apply(320, 240);
    expect(value.calls).toEqual(["current:320x240", "current:320x240"]);
    expect(value.record._framedSize).toEqual({ win: value.win, framed: "320x240" });
  });

  test("invalidates an old accepted size when nested work fails", () => {
    for (const innerFailure of [
      (value: ReturnType<typeof fixture>) => value.fail(),
      (value: ReturnType<typeof fixture>) => value.throw(new Error("nested failure")),
    ]) {
      const value = fixture();
      value.record._framedSize = { win: value.win, framed: "160x120" };
      value.reenter(() => {
        innerFailure(value);
        try {
          value.apply(640, 480);
        } catch {
          // The nested throw is deliberately contained by the synchronous host callback.
        }
      });
      value.apply(320, 240);
      expect(value.record._framedSize).toBeUndefined();
      value.recover();
      value.apply(160, 120);
      expect(value.calls.at(-1)).toBe("current:160x120");
      expect(value.record._framedSize).toEqual({ win: value.win, framed: "160x120" });
    }
  });

  test("does not overwrite a newer size applied by synchronous reentry", () => {
    const value = fixture();
    value.record._framedSize = { win: value.win, framed: "160x120" };
    value.reenter(() => value.apply(640, 480));
    value.apply(320, 240);
    expect(value.calls).toEqual(["current:320x240", "current:640x480"]);
    expect(value.record._framedSize).toEqual({ win: value.win, framed: "640x480" });
    expect(value.record._bodySizeRequest).toBeUndefined();
  });

  test("tracks exact request identity through synchronous A-B-A reentry", () => {
    const value = fixture();
    value.record._framedSize = { win: value.win, framed: "160x120" };
    value.reenter(() => {
      value.reenter(() => value.apply(320, 240));
      value.apply(640, 480);
    });
    value.apply(320, 240);
    expect(value.calls).toEqual(["current:320x240", "current:640x480", "current:320x240"]);
    expect(value.record._framedSize).toEqual({ win: value.win, framed: "320x240" });
    expect(value.record._bodySizeRequest).toBeUndefined();
  });

  test("lets reentry restore the previously accepted size", () => {
    const value = fixture();
    value.record._framedSize = { win: value.win, framed: "160x120" };
    value.reenter(() => value.apply(160, 120));
    value.apply(320, 240);
    expect(value.calls).toEqual(["current:320x240", "current:160x120"]);
    expect(value.record._framedSize).toEqual({ win: value.win, framed: "160x120" });
    expect(value.record._bodySizeRequest).toBeUndefined();
  });

  test("preserves host failures and invalidates their request", () => {
    const value = fixture();
    value.throw(new Error("renderer failed"));
    expect(() => value.apply(320, 240)).toThrow("renderer failed");
    expect(value.record._framedSize).toBeUndefined();
    expect(value.record._bodySizeRequest).toBeUndefined();
  });

  test("does not commit when synchronous dispatch starts maximize or resize", () => {
    for (const invalidate of [
      (value: ReturnType<typeof fixture>) => value.maximize(),
      (value: ReturnType<typeof fixture>) => value.resize(),
    ]) {
      const value = fixture();
      value.reenter(() => invalidate(value));
      value.apply(320, 240);
      expect(value.record._framedSize).toBeUndefined();
    }
  });

  test("does not commit after synchronous replacement or teardown", () => {
    for (const invalidate of [
      (value: ReturnType<typeof fixture>) => (value.record.win = { name: "replacement" }),
      (value: ReturnType<typeof fixture>) => (value.record.destroying = true),
    ]) {
      const value = fixture();
      value.reenter(() => invalidate(value));
      value.apply(320, 240);
      expect(value.calls).toEqual(["current:320x240"]);
      expect(value.record._framedSize).toBeUndefined();
    }
  });
});
