import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { registerWindowEffects, windowEffects } from "./window-effects.ts";
import { windowEffectsCompositor } from "./dom/compositor.ts";

describe("window-effects platform seam", () => {
  test("scoped host installation restores only its exact registration", () => {
    const first = { ...windowEffects(), hostsEnabled: () => true };
    const second = { ...windowEffects(), hostsEnabled: () => false };
    const restoreFirst = registerWindowEffects(first);
    const restoreSecond = registerWindowEffects(second);
    restoreFirst();
    expect(windowEffects()).toBe(second);
    restoreSecond();
    expect(windowEffects().hostsEnabled()).toBe(false);
    restoreSecond();
    expect(windowEffects().hostsEnabled()).toBe(false);
  });

  test("the fallback keeps native compositor realization behind the closed host", () => {
    const host = windowEffects();
    expect(host.hostsEnabled()).toBe(false);
    expect(typeof host.wobble).toBe("function");
    expect(host.wobble({} as never, null)).toBeNull();
    expect(windowEffectsCompositor.hostsEnabled()).toBe(false);
    expect(typeof windowEffectsCompositor.windowHost).toBe("function");
  });

  test("the browser bootstrap owns the real effects host lifetime", () => {
    const renderer = readFileSync(new URL("./dom/dom-renderer.ts", import.meta.url), "utf8");
    expect(renderer).not.toContain("installDomWindowEffects();");
    expect(renderer).toContain("registerDomWindowEffectIdentity(");
    const bootstrap = readFileSync(new URL("./dom-bootstrap.ts", import.meta.url), "utf8");
    expect(bootstrap).toContain("const restoreWindowEffects = installDomWindowEffects();");
    expect(bootstrap).toContain("restoreWindowEffects();");
  });

  test("reveal only pins composite alpha after the reverse fade actually ran", () => {
    const effects = readFileSync(new URL("./dom/dom-window-effects.ts", import.meta.url), "utf8");
    expect(effects).toContain("reverse: true");
    expect(effects).toContain("if (played) setWindowHostAlpha(native(member), 1)");
    expect(effects).toContain("revealRect");
    expect(effects).toContain("revealPlacement");
    expect(effects).toContain("stats.opaque === 0");
    expect(effects).toContain("primeWindowHost");
    expect(effects).toContain("shadow: true");
    const reveal = effects.slice(effects.indexOf("async function reveal"));
    const revealBody = reveal.slice(0, reveal.indexOf("async function morphResize"));
    expect(revealBody).toContain("stampHostShadow");
    const stamp = revealBody.indexOf("stampHostShadow");
    expect(stamp).toBeGreaterThan(revealBody.indexOf("stats.opaque === 0"));
    expect(stamp).toBeLessThan(revealBody.indexOf("runFade"));
    expect(stamp).toBeLessThan(revealBody.indexOf("runInterlace"));
    expect(revealBody.slice(0, stamp)).not.toContain("shadow: true");
    const actions = readFileSync(
      new URL("../../system/windows/internal/window-actions.ts", import.meta.url),
      "utf8",
    );
    const start = actions.indexOf("function showSingleWindow");
    expect(start).toBeGreaterThan(-1);
    const showSingle = actions.slice(start, actions.indexOf("function minimizeWindow", start));
    const show = showSingle.indexOf("if (!windowSystem.showMember(win)) return;");
    const play = showSingle.indexOf("playRevealEffect([win]");
    expect(show).toBeGreaterThan(-1);
    expect(play).toBeGreaterThan(show);
  });

  test("the panel build holds controls before the arrival capture and always plays", () => {
    const effects = readFileSync(new URL("./dom/dom-window-effects.ts", import.meta.url), "utf8");
    const reveal = effects.slice(effects.indexOf("async function reveal"));
    const revealBody = reveal.slice(0, reveal.indexOf("async function morphResize"));
    const hold = revealBody.indexOf("flicker.hold()");
    expect(hold).toBeGreaterThan(revealBody.indexOf("await nextFrame()"));
    expect(hold).toBeLessThan(revealBody.lastIndexOf("await nextFrame();\n  for (const member"));
    expect(hold).toBeLessThan(revealBody.indexOf("captureWindow"));
    // The flicker plays from a finally, so a failed capture still brings the controls back.
    expect(revealBody).toMatch(/finally \{\s*void flickers\.get\(member\)\?\.play\(\);/);
    // Hosts off still runs the stagger (after the frame's own CSS fade-in).
    expect(revealBody).toContain("if (stagger) staggerPlain(members, builds)");
    const actions = readFileSync(
      new URL("../../system/windows/internal/window-actions.ts", import.meta.url),
      "utf8",
    );
    expect(actions).toContain('style === "interlace" && !prefersReducedMotion()');
    // Which controls and in what order is shared policy, not a renderer's.
    expect(actions).toContain("panelBuildFor(win)");
    const flicker = readFileSync(
      new URL("./dom/window-effects-flicker.ts", import.meta.url),
      "utf8",
    );
    expect(flicker).not.toContain("querySelector");
    expect(flicker).not.toContain("matches(");
    expect(flicker).toContain("build.units()");
    expect(flicker).toContain("build.steps()");
    // Skia realizes the same plan: held before the capture, swept after the arrival.
    const skia = readFileSync(new URL("./skia-window-effects.ts", import.meta.url), "utf8");
    const skiaReveal = skia.slice(skia.indexOf('reveal: WindowEffectsHost["reveal"]'));
    expect(skiaReveal.indexOf("this.#hold(tree, build)")).toBeLessThan(
      skiaReveal.indexOf("this.#queue(ids"),
    );
    expect(skiaReveal).toContain("this.#sweep(tree)");
    expect(skia).toContain("flickerOpacity(");
    // Arrival is read before the show writes the frame state.
    const start = actions.indexOf("function showSingleWindow");
    const showSingle = actions.slice(start, actions.indexOf("function minimizeWindow", start));
    expect(showSingle.indexOf("isArrival(win)")).toBeGreaterThan(-1);
    expect(showSingle.indexOf("isArrival(win)")).toBeLessThan(
      showSingle.indexOf("windowSystem.showMember(win)"),
    );
  });

  test("window-manager policy starts wobble on drag and resize", () => {
    const wm = readFileSync(
      new URL("../../system/windows/internal/index.ts", import.meta.url),
      "utf8",
    );
    expect(wm).toContain('fxEnabled("wobbly")');
    expect(wm).toContain("windowEffects().wobble");
    expect(wm).toContain('"drag-start"');
    expect(wm).toContain('"resize-start"');
    // Wobble is physics, not a timed animation: shared policy skips it under reduced motion.
    expect(wm).toContain('fxEnabled("wobbly") && !prefersReducedMotion()');
  });
});
