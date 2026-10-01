import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { windowEffects } from "./window-effects.ts";
import { windowEffectsCompositor } from "../compositor.ts";
import { installDomWindowEffects } from "./dom-window-effects.ts";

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

  test("the DOM host still declines wobble while compositor hosts are off", () => {
    // Importing the DOM renderer installs this host for the whole process, so
    // a later suite must not throw on a handle that was never realized.
    installDomWindowEffects();
    expect(windowEffects().hostsEnabled()).toBe(false);
    expect(windowEffects().wobble([{} as never], null)).toBeNull();
  });

  test("the DOM renderer installs the real effects host", () => {
    const renderer = readFileSync(new URL("./dom-renderer.ts", import.meta.url), "utf8");
    expect(renderer).toContain("installDomWindowEffects();");
    expect(renderer).toContain("registerDomWindowEffectIdentity(");
  });

  test("the minimize target's id is keyed on the frame identity at both ends", () => {
    // The renderer registers the effects identity from the FRAME snapshot's id,
    // so the taskbar must stamp its button with the frame id too — keying the
    // button on the window's content id gives every window a null minimize
    // target (no genie, instant minimize).
    const renderer = readFileSync(new URL("./dom-renderer.ts", import.meta.url), "utf8");
    expect(renderer).toContain(
      "registerDomWindowEffectIdentity(windowHandle(attachment.element), String(snapshot.id))",
    );
    const identity = readFileSync(
      new URL("../../../shell/taskbar/window-identity.ts", import.meta.url),
      "utf8",
    );
    expect(identity).toContain("`yore-task-button-${windowSystem(win).frameId()}`");
  });

  test("reveal only pins composite alpha after the reverse fade actually ran", () => {
    const effects = readFileSync(new URL("./dom-window-effects.ts", import.meta.url), "utf8");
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
    const actions = readFileSync(new URL("../../system/windows.ts", import.meta.url), "utf8");
    const showSingle = actions.slice(actions.indexOf("export function showSingleWindow"));
    expect(showSingle.indexOf("playRevealEffect([win])")).toBeGreaterThan(-1);
    expect(showSingle.indexOf("playRevealEffect([win])")).toBeLessThan(
      showSingle.indexOf("bringToFront(win)"),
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
  });
});
