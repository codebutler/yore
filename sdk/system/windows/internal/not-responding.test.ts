import { expect, spyOn, test } from "bun:test";
import { Window } from "../../../gui/internal/widgets/window.ts";
import { RecordingRenderer } from "../../../gui/widget-kernel.ts";
import { windowBudget } from "../../../platform/window-budget.ts";
import { watchWindowResponsiveness } from "./not-responding.ts";

test("mounted windows share one ledger subscription and the last disposal releases it", () => {
  const ledger = windowBudget();
  const wasActive = ledger.active;
  const subscribe = spyOn(ledger, "subscribe");
  const renderer = new RecordingRenderer();
  const a = new Window({ frame: { name: "one" } });
  const b = new Window({ frame: { name: "two" } });
  const mounts = [a.mount(renderer, "desktop"), b.mount(renderer, "desktop")];
  const scheduler = { delay: () => () => {} };
  const stops = [watchWindowResponsiveness(a, scheduler), watchWindowResponsiveness(b, scheduler)];
  try {
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(ledger.active).toBe(true);
    stops[0]!();
    expect(ledger.active).toBe(true);
    stops[1]!();
    expect(ledger.active).toBe(wasActive);
  } finally {
    for (const stop of stops) stop();
    for (const mount of mounts) mount.dispose();
    subscribe.mockRestore();
  }
});
