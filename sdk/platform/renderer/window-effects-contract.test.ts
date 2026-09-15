import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { windowEffects } from "./window-effects.ts";
import { windowEffectsCompositor } from "../compositor.ts";

describe("window-effects platform seam", () => {
  test("the fallback keeps native compositor realization behind the closed host", () => {
    const host = windowEffects();
    expect(host.hostsEnabled()).toBe(false);
    expect(typeof host.minimizeTarget).toBe("function");
    expect(typeof host.wobble).toBe("function");
    expect(host.wobble({} as never, null)).toBeNull();
    expect(windowEffectsCompositor.hostsEnabled()).toBe(false);
    expect(typeof windowEffectsCompositor.windowHost).toBe("function");
  });

  test("the DOM renderer installs the real effects host", () => {
    const renderer = readFileSync(new URL("./dom-renderer.ts", import.meta.url), "utf8");
    expect(renderer).toContain("installDomWindowEffects();");
    expect(renderer).toContain("registerDomWindowEffectIdentity(");
  });

  test("window-manager policy starts wobble on drag and resize", () => {
    const wm = readFileSync(
      new URL("../../../js/window-manager/index.ts", import.meta.url),
      "utf8",
    );
    expect(wm).toContain('fxEnabled("wobbly")');
    expect(wm).toContain("windowEffects().wobble");
    expect(wm).toContain('"drag-start"');
    expect(wm).toContain('"resize-start"');
  });
});
