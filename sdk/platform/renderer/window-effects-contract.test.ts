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
    expect(typeof host.minimizeTarget).toBe("function");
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

  test("the minimize target's id is keyed on the frame identity at both ends", () => {
    // The renderer registers the effects identity from the FRAME snapshot's id,
    // so the taskbar must stamp its button with the frame id too — keying the
    // button on the window's content id gives every window a null minimize
    // target (no genie, instant minimize).
    const renderer = readFileSync(new URL("./dom/dom-renderer.ts", import.meta.url), "utf8");
    expect(renderer).toContain(
      "registerDomWindowEffectIdentity(windowHandle(attachment.element), snapshot.id)",
    );
    const identity = readFileSync(
      new URL("../../../shell/taskbar/window-identity.ts", import.meta.url),
      "utf8",
    );
    expect(identity).toContain("`yore-task-button-${windowSystem(win).frameId()}`");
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
    const play = showSingle.indexOf("playRevealEffect([win])");
    expect(show).toBeGreaterThan(-1);
    expect(play).toBeGreaterThan(show);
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
  });
});
