// Browser realization of the renderer-neutral window-effects contract.
// Window policy supplies handles and value rectangles; native lookup,
// snapshots, transforms, and compositor handoff stay inside the DOM renderer.

import { captureWindow, setWindowHostAlpha, windowEffectsCompositor } from "../compositor.ts";
import type { WindowHandle } from "../window.ts";
import { runBurn } from "./window-effects-burn.ts";
import type {
  WindowCloseEffect,
  WindowEffectRect,
  WindowEffectsHost,
} from "./window-effects-contract.ts";
import { runFade } from "./window-effects-fade.ts";
import { runGenie } from "./window-effects-genie.ts";
import { runDust } from "./window-effects-dust.ts";
import { beginWobble, cancelWobble } from "./window-effects-wobbly.ts";
import { registerWindowEffects } from "./window-effects.ts";

const SHRINK_MS = 300;
const MAXIMIZE_MS = 230;
/** A window's arrival: the fade's tilt in reverse, at the fade-in's pace. */
const REVEAL_MS = 500;

type WindowSnapshot = NonNullable<Awaited<ReturnType<typeof captureWindow>>>;

const widgetIds = new WeakMap<WindowHandle, string>();
const minimizeTargets = new WeakMap<WindowHandle, HTMLElement>();
const genieSnapshots = new WeakMap<WindowHandle, WindowSnapshot>();

function native(window: WindowHandle): HTMLElement {
  return window._platformElement();
}

function rect(element: Element): WindowEffectRect {
  const value = element.getBoundingClientRect();
  return {
    left: value.left,
    top: value.top,
    width: value.width,
    height: value.height,
  };
}

function targetElement(window: WindowHandle): HTMLElement | null {
  const widgetId = widgetIds.get(window);
  const taskButton = widgetId ? document.getElementById(`yore-task-button-${widgetId}`) : null;
  if (taskButton) return taskButton;
  const trayId = native(window).dataset.trayId;
  return trayId ? document.getElementById(trayId) : null;
}

function minimizeTarget(window: WindowHandle): WindowEffectRect | null {
  const target = targetElement(window);
  if (!target) return null;
  minimizeTargets.set(window, target);
  target.setAttribute("morphing", "");
  return rect(target);
}

function clearMinimizeTarget(window: WindowHandle): void {
  minimizeTargets.get(window)?.removeAttribute("morphing");
  minimizeTargets.delete(window);
}

function flip(
  windows: readonly WindowHandle[],
  target: WindowEffectRect,
  direction: "minimize" | "restore",
  onComplete: () => void,
): void {
  for (const window of windows) window.setFlags({ animating: true });
  void Promise.all(
    windows.map((window) =>
      window.runFrameAnimation({
        target,
        direction,
        durationMs: windowEffectsCompositor.animationDuration(SHRINK_MS),
      }),
    ),
  ).then(() => {
    for (const window of windows) window.setFlags({ animating: false });
    onComplete();
  });
}

async function genieMinimize(
  lead: WindowHandle,
  target: WindowEffectRect,
  members: readonly WindowHandle[],
  onComplete: () => void,
): Promise<boolean> {
  const frame = lead.screenRect();
  const snapshot = await captureWindow(native(lead), { rect: frame });
  if (!snapshot) return false;
  genieSnapshots.set(lead, snapshot);
  const warped = await runGenie(native(lead), target, "minimize", {
    snapshot,
    rect: frame,
    onPrimed: () => {
      for (const member of members) {
        native(member).style.visibility = "hidden";
        windowEffectsCompositor.skip(member, true);
      }
    },
  }).catch(() => false);
  if (!warped) return false;
  for (const member of members) {
    native(member).style.visibility = "";
    windowEffectsCompositor.skip(member, false);
  }
  onComplete();
  return true;
}

async function genieRestore(
  lead: WindowHandle,
  target: WindowEffectRect,
  members: readonly WindowHandle[],
  onComplete: () => void,
): Promise<boolean> {
  const snapshot = genieSnapshots.get(lead);
  if (!snapshot) return false;
  for (const member of members) {
    native(member).style.visibility = "hidden";
    windowEffectsCompositor.skip(member, true);
  }
  const liveRect = () => {
    const frame = lead.screenRect();
    return frame.width > 0 && frame.height > 0 ? frame : snapshot.rect;
  };
  const warped = await runGenie(native(lead), target, "restore", {
    snapshot,
    rect: liveRect,
    onFinish: () => {
      for (const member of members) {
        native(member).style.visibility = "";
        windowEffectsCompositor.skip(member, false);
      }
    },
  }).catch(() => false);
  if (!warped) {
    for (const member of members) {
      native(member).style.visibility = "";
      windowEffectsCompositor.skip(member, false);
    }
    return false;
  }
  genieSnapshots.delete(lead);
  onComplete();
  return true;
}

const dissolveRuns: Record<WindowCloseEffect, typeof runBurn> = {
  fade: runFade,
  burn: runBurn,
  dust: runDust,
};

function dissolve(
  style: WindowCloseEffect,
  members: readonly WindowHandle[],
  origin?: WindowEffectRect | null,
): void {
  if (!windowEffectsCompositor.hostsEnabled()) return;
  const run = dissolveRuns[style];
  const pending = members
    .filter((member) => !member.flag("minimized") && native(member).style.visibility !== "hidden")
    .map(async (member) => {
      const frame = member.screenRect();
      if (!(frame.width > 0) || !(frame.height > 0)) return null;
      const snapshot = await captureWindow(native(member), { rect: frame, fresh: false });
      return snapshot ? { member, snapshot } : null;
    });
  void Promise.all(pending).then((shots) => {
    for (const shot of shots) {
      if (!shot) continue;
      cancelWobble(native(shot.member), false);
      windowEffectsCompositor.skip(shot.member, true);
      void run(shot.snapshot.canvas, shot.snapshot.rect, { origin });
    }
  });
}

async function reveal(members: readonly WindowHandle[]): Promise<boolean> {
  if (!windowEffectsCompositor.hostsEnabled()) return false;
  const arriving = members.filter(
    (member) => !member.flag("minimized") && native(member).style.visibility !== "hidden",
  );
  // Omit the live windows from the composite BEFORE anything awaits, so no
  // frame shows them un-tilted; `hide: false` keeps the host paintable for
  // the capture (a hidden host blanks drawElementImage).
  for (const member of arriving) windowEffectsCompositor.skip(member, true, { hide: false });
  const release = (member: WindowHandle) => {
    // The composite's own fade-in ran (unseen) on the skipped host; pin it
    // at full so the live window doesn't fade in a second time.
    setWindowHostAlpha(native(member), 1);
    windowEffectsCompositor.skip(member, false);
  };
  const runs = arriving.map(async (member) => {
    const frame = member.screenRect();
    const snapshot =
      frame.width > 0 && frame.height > 0
        ? await captureWindow(native(member), { rect: frame })
        : null;
    if (!snapshot) {
      release(member);
      return false;
    }
    const ok = await runFade(snapshot.canvas, snapshot.rect, {
      reverse: true,
      duration: windowEffectsCompositor.animationDuration(REVEAL_MS),
    }).catch(() => false);
    release(member);
    return ok;
  });
  return (await Promise.all(runs)).some(Boolean);
}

async function morphResize(window: WindowHandle, apply: () => void): Promise<void> {
  const from = window.screenRect();
  const snapshot = await captureWindow(native(window), { rect: from });
  if (!snapshot) {
    apply();
    return;
  }
  const element = native(window);
  window.setFlags({ animating: true });
  element.style.visibility = "hidden";
  windowEffectsCompositor.skip(window, true);
  apply();
  const to = window.styleRect();
  const canvas = snapshot.canvas;
  canvas.style.cssText =
    `position:fixed;left:${from.left}px;top:${from.top}px;` +
    `width:${from.width}px;height:${from.height}px;` +
    "transform-origin:top left;pointer-events:none;z-index:90000;margin:0";
  document.body.append(canvas);
  const dx = to.left - from.left;
  const dy = to.top - from.top;
  const sx = to.width / (from.width || 1);
  const sy = to.height / (from.height || 1);
  const duration = windowEffectsCompositor.animationDuration(MAXIMIZE_MS);
  await new Promise<void>((resolve) => {
    requestAnimationFrame(() => {
      canvas.style.transition = `transform ${duration}ms ease`;
      canvas.style.transform = `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`;
      setTimeout(resolve, duration);
    });
  });
  element.style.visibility = "";
  windowEffectsCompositor.skip(window, false);
  window.setFlags({ animating: false });
  canvas.remove();
}

function wobble(window: WindowHandle, grab: { readonly x: number; readonly y: number } | null) {
  return beginWobble(native(window), grab);
}

const domWindowEffects: WindowEffectsHost = {
  hostsEnabled: windowEffectsCompositor.hostsEnabled,
  minimizeTarget,
  clearMinimizeTarget,
  flip,
  genieMinimize,
  genieRestore,
  dissolve,
  reveal,
  morphResize,
  wobble,
  compositor: windowEffectsCompositor,
};

/** Install the browser realization when the DOM renderer is loaded. */
export function installDomWindowEffects(): void {
  registerWindowEffects(domWindowEffects);
}

/** Associate a native frame handle with its semantic task-button identity. */
export function registerDomWindowEffectIdentity(window: WindowHandle, widgetId: string): void {
  widgetIds.set(window, widgetId);
}
