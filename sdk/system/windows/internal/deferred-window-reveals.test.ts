import { describe, expect, test } from "bun:test";
import { RecordingRenderer } from "../../../gui/widget-kernel.ts";
import { effect } from "../../../std/signal.ts";
import { Window } from "../../../gui/toolkit.ts";
import { drainPendingWindowReveals, type PendingWindowReveal } from "./deferred-window-reveals.ts";
import { windowSystem } from "../../../gui/internal/widgets/window.ts";

function pending(reveal: (sheet: boolean) => boolean, sheet = false): PendingWindowReveal {
  return { reveal: { reveal }, sheet };
}

describe("deferred Window reveal draining", () => {
  test("continues through a real Window publication failure", () => {
    const renderer = new RecordingRenderer();
    const first = new Window({ frame: { name: "first-deferred-window" } });
    const second = new Window({ frame: { name: "second-deferred-window" } });
    const firstMount = first.mount(renderer, "first");
    const secondMount = second.mount(renderer, "second");
    const sentinel = new Error("first visibility publication");
    const stop = effect(() => {
      if (first.isShowing()) throw sentinel;
    });
    const entries = new Map([
      [first, { reveal: windowSystem(first).deferReveal(), sheet: false }],
      [second, { reveal: windowSystem(second).deferReveal(), sheet: false }],
    ]);

    expect(() => drainPendingWindowReveals(entries)).toThrow(sentinel);
    expect(windowSystem(first).frameState().visible).toBe(true);
    expect(windowSystem(second).frameState().visible).toBe(true);
    expect(renderer.windowFrameProjections.at(-1)).toMatchObject({
      state: { visible: true },
    });

    stop();
    firstMount.dispose();
    secondMount.dispose();
  });

  test("attempts later entry-live reveals and preserves one arbitrary failure", () => {
    const first = {};
    const second = {};
    const calls: string[] = [];
    const entries = new Map<object, PendingWindowReveal>([
      [
        first,
        pending(() => {
          calls.push("first");
          throw undefined;
        }),
      ],
      [
        second,
        pending((sheet) => {
          calls.push(`second:${sheet}`);
          return true;
        }, true),
      ],
    ]);

    let caught = false;
    let failure: unknown = "not thrown";
    try {
      drainPendingWindowReveals(entries);
    } catch (error) {
      caught = true;
      failure = error;
    }

    expect(caught).toBe(true);
    expect(failure).toBeUndefined();
    expect(calls).toEqual(["first", "second:true"]);
    expect(entries.size).toBe(0);
  });

  test("aggregates multiple arbitrary failures after attempting the batch", () => {
    const firstFailure = null;
    const secondFailure = { failure: "second" };
    const entries = new Map<object, PendingWindowReveal>([
      [
        {},
        pending(() => {
          throw firstFailure;
        }),
      ],
      [
        {},
        pending(() => {
          throw secondFailure;
        }),
      ],
    ]);

    let failure: unknown;
    try {
      drainPendingWindowReveals(entries);
    } catch (error) {
      failure = error;
    }

    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).errors).toEqual([firstFailure, secondFailure]);
    expect(entries.size).toBe(0);
  });

  test("leaves callback replacements and new work for the next drain", () => {
    const first = {};
    const second = {};
    const added = {};
    const calls: string[] = [];
    const replacement = pending(() => {
      calls.push("replacement");
      return true;
    });
    const addedPending = pending(() => {
      calls.push("added");
      return true;
    });
    const entries = new Map<object, PendingWindowReveal>();

    entries.set(
      first,
      pending(() => {
        calls.push("first");
        entries.set(first, replacement);
        entries.set(second, replacement);
        entries.set(added, addedPending);
        return false;
      }),
    );
    entries.set(
      second,
      pending(() => {
        calls.push("stale-second");
        return true;
      }),
    );

    drainPendingWindowReveals(entries);

    expect(calls).toEqual(["first"]);
    expect(entries.get(first)).toBe(replacement);
    expect(entries.get(second)).toBe(replacement);
    expect(entries.get(added)).toBe(addedPending);

    drainPendingWindowReveals(entries);
    expect(calls).toEqual(["first", "replacement", "replacement", "added"]);
    expect(entries.size).toBe(0);
  });

  test("starts renderer presentation only after an accepted reveal", () => {
    const calls: string[] = [];
    const entries = new Map<object, PendingWindowReveal>([
      [
        {},
        {
          reveal: { reveal: () => false },
          sheet: true,
          onRevealed: () => calls.push("rejected"),
        },
      ],
      [
        {},
        {
          reveal: { reveal: () => true },
          sheet: true,
          onRevealed: () => calls.push("accepted"),
        },
      ],
    ]);

    drainPendingWindowReveals(entries);

    expect(calls).toEqual(["accepted"]);
  });
});
