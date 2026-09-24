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
      new URL("../../../js/taskbar/window-identity.ts", import.meta.url),
      "utf8",
    );
    expect(identity).toContain("`yore-task-button-${win.frameId()}`");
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
    const actions = readFileSync(new URL("../../../js/window-actions.ts", import.meta.url), "utf8");
    const showSingle = actions.slice(actions.indexOf("export function showSingleWindow"));
    expect(showSingle.indexOf("playRevealEffect([win]")).toBeGreaterThan(-1);
    expect(showSingle.indexOf("playRevealEffect([win]")).toBeLessThan(
      showSingle.indexOf("bringToFront(win)"),
    );
  });

  test("the panel build holds controls before the arrival capture and always plays", () => {
    const effects = readFileSync(new URL("./dom-window-effects.ts", import.meta.url), "utf8");
    const reveal = effects.slice(effects.indexOf("async function reveal"));
    const revealBody = reveal.slice(0, reveal.indexOf("async function morphResize"));
    const hold = revealBody.indexOf("flicker.hold()");
    expect(hold).toBeGreaterThan(revealBody.indexOf("await nextFrame()"));
    expect(hold).toBeLessThan(revealBody.lastIndexOf("await nextFrame();\n  for (const member"));
    expect(hold).toBeLessThan(revealBody.indexOf("captureWindow"));
    // The flicker plays from a finally, so a failed capture still brings the controls back.
    expect(revealBody).toMatch(/finally \{\s*void flickers\.get\(member\)\?\.play\(\);/);
    // Hosts off still runs the stagger (after the frame's own CSS fade-in).
    expect(revealBody).toContain("if (stagger) staggerPlain(members)");
    const actions = readFileSync(new URL("../../../js/window-actions.ts", import.meta.url), "utf8");
    expect(actions).toContain("cyberFx() && !prefersReducedMotion()");
    expect(actions).toContain("{ staggerContents: true }");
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
