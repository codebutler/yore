// Browser realization of the renderer-neutral window-effects contract.
// Window policy supplies handles and value rectangles; native lookup,
// snapshots, transforms, and compositor handoff stay inside the DOM renderer.

import {
  captureWindow,
  invalidateHostedDescendant,
  primeWindowHost,
  setWindowHostAlpha,
  stampHostShadow,
  windowEffectsCompositor,
  windowShadow,
} from "../compositor.ts";
import { readLocalStorage } from "../storage.ts";
import type { WindowHandle } from "../window.ts";
import { runBurn } from "./window-effects-burn.ts";
import type {
  WindowCloseEffect,
  WindowEffectRect,
  WindowEffectsHost,
  WindowRevealEffect,
  WindowRevealOptions,
} from "./window-effects-contract.ts";
import { runFade } from "./window-effects-fade.ts";
import { type ContentFlicker, windowContentFlicker } from "./window-effects-flicker.ts";
import { runGenie } from "./window-effects-genie.ts";
import { runDust } from "./window-effects-dust.ts";
import { runInterlace } from "./window-effects-interlace.ts";
import { runWipe } from "./window-effects-wipe.ts";
import { beginWobble, cancelWobble } from "./window-effects-wobbly.ts";
import { registerWindowEffects } from "./window-effects.ts";

const SHRINK_MS = 300;
const MAXIMIZE_MS = 230;
/** A window's arrival: the fade's tilt in reverse, at the fade-in's pace. */
const REVEAL_MS = 500;
/** The interlaced arrival is snappier than the tilt. */
const INTERLACE_MS = 350;

// `localStorage["yore.fx.revealDebug"]="1"` → every handoff on the arrival
// path (skip / rect / capture / fade / release). Second-report pops have
// already been three different holes; the log is how we tell them apart.
function revealDbg(...args: unknown[]): void {
  if (readLocalStorage("yore.fx.revealDebug") === "1") console.log("[fx-reveal]", ...args);
}

function snapshotStats(canvas: HTMLCanvasElement): { w: number; h: number; opaque: number } {
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext("2d");
  if (!ctx || !w || !h) return { w, h, opaque: 0 };
  const data = ctx.getImageData(0, 0, w, h).data;
  let opaque = 0;
  for (let i = 3; i < data.length; i += 16) if ((data[i] ?? 0) > 8) opaque++;
  return { w, h, opaque };
}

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
  wipe: runWipe,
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
      const snapshot = await captureWindow(native(member), {
        rect: frame,
        fresh: false,
        shadow: true,
      });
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

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

/**
 * Where to draw the reveal overlay. A skipped host has no hit-test
 * transform yet (`drawChild` only writes `style.transform` when the
 * screen composite paints it), so getBoundingClientRect is 0,0 with a
 * real size — using that plays the fade at the origin, then the live
 * window snaps into place. Prefer the authored style box whenever the
 * live box is still parked at the origin.
 */
export function revealPlacement(
  live: WindowEffectRect,
  authored: WindowEffectRect,
): WindowEffectRect | null {
  const liveOk = live.width > 0 && live.height > 0;
  const authoredOk = authored.width > 0 && authored.height > 0;
  if (liveOk && (live.left !== 0 || live.top !== 0)) return live;
  if (authoredOk && (authored.left !== 0 || authored.top !== 0)) return authored;
  if (liveOk) return live;
  if (authoredOk) return authored;
  return null;
}

function revealRect(member: WindowHandle): WindowEffectRect | null {
  return revealPlacement(member.screenRect(), member.styleRect());
}

/** The panel build for one arriving window, or null when it has no content
 *  to build (or a build of the same content is already running). */
function contentFlicker(member: WindowHandle): ContentFlicker | null {
  return windowContentFlicker(native(member), {
    scale: windowEffectsCompositor.animationDuration,
    onFrame: windowEffectsCompositor.hostsEnabled() ? invalidateHostedDescendant : undefined,
  });
}

/**
 * The panel build without hosts: the frame's own `.fade-in` transition draws
 * the arrival, so hold the controls while it runs and flicker them in once it
 * ends. Held in the next frame, not now — a fresh mount reveals its frame
 * before the app's view is built into it.
 */
function staggerPlain(members: readonly WindowHandle[]): void {
  for (const member of members) {
    if (member.flag("minimized")) continue;
    const frame = native(member);
    requestAnimationFrame(() => {
      const flicker = contentFlicker(member);
      if (!flicker) return;
      try {
        flicker.hold();
      } catch (err) {
        flicker.cancel();
        throw err;
      }
      let started = false;
      const start = () => {
        if (started) return;
        started = true;
        frame.removeEventListener("transitionend", onEnd);
        clearTimeout(fallback);
        void flicker.play();
      };
      const onEnd = (event: TransitionEvent) => {
        if (event.target === frame && event.propertyName === "opacity") start();
      };
      frame.addEventListener("transitionend", onEnd);
      // A re-shown window that was already opaque never transitions.
      const fallback = setTimeout(start, windowEffectsCompositor.animationDuration(REVEAL_MS) + 50);
    });
  }
}

async function reveal(
  members: readonly WindowHandle[],
  style: WindowRevealEffect = "fade",
  options: WindowRevealOptions = {},
): Promise<boolean> {
  const stagger = options.staggerContents === true;
  if (!windowEffectsCompositor.hostsEnabled()) {
    revealDbg("abort", { reason: "hosts-off", n: members.length, stagger });
    if (stagger) staggerPlain(members);
    return false;
  }
  const arriving = members.filter(
    (member) => !member.flag("minimized") && native(member).style.visibility !== "hidden",
  );
  revealDbg("start", {
    n: members.length,
    arriving: arriving.map((member) => ({
      name: member.name(),
      minimized: member.flag("minimized"),
      vis: native(member).style.visibility,
      classes: native(member).className,
      hosted: !!windowEffectsCompositor.windowHost(member),
    })),
  });
  if (!arriving.length) return false;
  // Omit the live windows from the composite BEFORE anything awaits, so no
  // frame shows them un-tilted; `hide: false` keeps the host paintable for
  // the capture (a hidden host blanks drawElementImage). skip() also puts a
  // just-unminimized host back in layout so the rect/capture below are real.
  for (const member of arriving) windowEffectsCompositor.skip(member, true, { hide: false });
  // drawElementImage throws "No cached paint record" until Chromium has
  // painted the DOM element at least once. A minimized mount is
  // display:none, so an immediate onpaint after unminimize is empty and
  // used to fade a transparent snapshot (the window then popped in). Two
  // frames is what produced a non-zero snapshot in the revealDebug log.
  await nextFrame();
  // The panel build holds the controls between the two frames: after the
  // first, a fresh mount's view has been built (setup runs after the frame
  // reveals); before the second, so the paint the capture reads is the
  // empty panel. Every run below plays its window's flicker on the way out.
  const flickers = new Map<WindowHandle, ContentFlicker>();
  if (stagger) {
    for (const member of arriving) {
      const flicker = contentFlicker(member);
      if (!flicker) continue;
      flickers.set(member, flicker);
      try {
        flicker.hold();
      } catch (err) {
        revealDbg("flicker-hold-throw", member.name(), err);
        flicker.cancel();
      }
    }
  }
  await nextFrame();
  for (const member of arriving) primeWindowHost(native(member));
  const release = (member: WindowHandle, played: boolean) => {
    // Only pin alpha when the tilt overlay actually ran. A failed capture
    // used to pin it at 1 and kill the compositor's own fade — the window
    // popped in instead of arriving as the fade's inverse.
    if (played) setWindowHostAlpha(native(member), 1);
    windowEffectsCompositor.skip(member, false);
  };
  const revealOne = async (member: WindowHandle): Promise<boolean> => {
    let frame = revealRect(member);
    if (!frame) {
      await nextFrame();
      frame = revealRect(member);
    }
    const host = windowEffectsCompositor.windowHost(member);
    revealDbg(
      "rect",
      member.name(),
      JSON.stringify({
        frame,
        live: member.screenRect(),
        authored: member.styleRect(),
        host: host
          ? {
              w: host.width,
              h: host.height,
              display: host.style.display,
              vis: host.style.visibility,
              box: {
                left: host.style.left,
                top: host.style.top,
                width: host.style.width,
                height: host.style.height,
              },
              gbc: (() => {
                const r = host.getBoundingClientRect();
                return { left: r.left, top: r.top, w: r.width, h: r.height };
              })(),
            }
          : null,
      }),
    );
    // Judge blankness on the unstamped host bitmap. Baking the drop-shadow
    // halo first puts sliver pixels above the opaque>8 threshold — a
    // still-empty host then skips the retry and the arrival overlay plays
    // a hollow frame.
    let snapshot = frame ? await captureWindow(native(member), { rect: frame }) : null;
    let stats = snapshot ? snapshotStats(snapshot.canvas) : { w: 0, h: 0, opaque: 0 };
    if (snapshot && stats.opaque === 0) {
      revealDbg("capture-blank", member.name(), { rect: snapshot.rect, ...stats });
      primeWindowHost(native(member));
      await nextFrame();
      primeWindowHost(native(member));
      snapshot = frame ? await captureWindow(native(member), { rect: frame, fresh: false }) : null;
      stats = snapshot ? snapshotStats(snapshot.canvas) : { w: 0, h: 0, opaque: 0 };
    }
    if (!snapshot || stats.opaque === 0) {
      revealDbg("capture-miss", member.name(), { frame, ...stats });
      release(member, false);
      return false;
    }
    const stamped = stampHostShadow(snapshot.canvas, snapshot.rect, windowShadow(native(member)));
    revealDbg("capture", member.name(), JSON.stringify({ rect: stamped.rect, ...stats }));
    const duration = windowEffectsCompositor.animationDuration(
      style === "interlace" ? INTERLACE_MS : REVEAL_MS,
    );
    const played =
      style === "interlace"
        ? runInterlace(stamped.canvas, stamped.rect, { duration })
        : runFade(stamped.canvas, stamped.rect, { reverse: true, duration });
    const ok = await played.catch((err: unknown) => {
      revealDbg(`${style}-throw`, member.name(), err);
      return false;
    });
    revealDbg(`${style}-done`, member.name(), { ok, duration });
    release(member, ok);
    return ok;
  };
  const runs = arriving.map(async (member) => {
    try {
      return await revealOne(member);
    } finally {
      void flickers.get(member)?.play();
    }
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
