import { expect, test } from "bun:test";
import { skiaKeyboardIngress } from "./skia-desktop-queries.ts";
import type { SkiaDesktopEnvironment } from "./skia-desktop-environment.ts";
import type { KeyInput, KeyDispatchResult } from "../keyboard.ts";

const sample = {
  kind: "down" as const,
  key: "a",
  code: "KeyA",
  keyCode: 65,
  location: 0,
  repeat: false,
  composing: false,
  modifiers: { shift: false, alt: false, ctrl: false, meta: false },
};

test("a key is in text exactly while a Skia editor holds focus", () => {
  let editing: { composing: boolean; caret: null } | null = null;
  const host = {
    renderer: { editingTarget: () => editing },
  } as unknown as SkiaDesktopEnvironment;
  const seen: KeyInput[] = [];
  const result: KeyDispatchResult = { nativeDefault: "allow", propagation: "continue" };
  const ingress = skiaKeyboardIngress(host, {
    dispatch: (input) => (seen.push(input), result),
    captureCancellation: () => ({ finish() {} }),
  });
  expect(ingress.dispatch(sample)).toBe(result);
  editing = { composing: false, caret: null };
  ingress.dispatch(sample);
  expect(seen.map((input) => input.inText)).toEqual([false, true]);
  expect(seen[0]).toMatchObject({ key: "a", code: "KeyA", shift: false, ctrl: false });
});

test("a consumed key stops the event the host is delivering", () => {
  const host = {
    renderer: { editingTarget: () => null },
  } as unknown as SkiaDesktopEnvironment;
  const calls: string[] = [];
  const ingress = skiaKeyboardIngress(
    host,
    {
      dispatch(input) {
        input.consume();
        return { nativeDefault: "suppress", propagation: "stop" };
      },
      captureCancellation: () => ({ finish() {} }),
    },
    () => ({
      preventDefault: () => calls.push("preventDefault"),
      stopPropagation: () => calls.push("stopPropagation"),
    }),
  );
  ingress.dispatch(sample);
  expect(calls).toEqual(["preventDefault", "stopPropagation"]);
});
