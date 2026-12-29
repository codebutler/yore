import { expect, spyOn, test } from "bun:test";
import { recordingWindowEnvironment } from "../sdk/gui/test-environment.ts";
import type { KeySample } from "../sdk/platform/input.ts";
import { installDesktopEnvironment } from "../sdk/system/environment/internal/ui-environment.ts";
import { onRunKey } from "./run-key.ts";

test("F2 opens Run where nobody else has a use for it, and Alt+F2 in a field too", () => {
  const { environment } = recordingWindowEnvironment(800, 600);
  const uninstall = installDesktopEnvironment(environment);
  let press: (sample: KeySample) => boolean | undefined = () => undefined;
  const push = spyOn(environment.services.keyboard, "push").mockImplementation(
    (_name, handler, options) => {
      // Whatever has the focus hears it first.
      expect(options).toEqual({ tier: "global" });
      press = handler;
      return () => {};
    },
  );
  try {
    let runs = 0;
    onRunKey(() => void runs++);
    const key = (sample: Partial<KeySample>) => {
      const had = runs;
      const taken = press({ kind: "down", key: "F2", ...sample } as KeySample) === true;
      expect(taken).toBe(runs > had);
      return taken;
    };
    expect([
      key({}),
      key({ inText: true }),
      key({ inText: true, alt: true }),
      key({ shift: true }),
      key({ key: "F3" }),
    ]).toEqual([true, false, true, false, false]);
    // Held: taken, and nothing more is opened.
    const had = runs;
    expect(press({ kind: "down", key: "F2", repeat: true } as KeySample)).toBe(true);
    expect(runs).toBe(had);
  } finally {
    push.mockRestore();
    uninstall();
    environment.dispose();
  }
});
