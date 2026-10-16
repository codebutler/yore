import { registerDesktopEffects } from "../desktop-effects.ts";
import { captureDesktopHost } from "./compositor.ts";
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
} from "./compositor.ts";
import { readLocalStorage } from "../../storage.ts";
import type { WindowHandle } from "./window.ts";
import { runBurn } from "./window-effects-burn.ts";
import type {
  WindowCloseEffect,
  WindowEffectRect,
  WindowEffectsHost,
  WindowRevealEffect,
  PanelBuild,
} from "../window-effects-contract.ts";
import { runFade } from "../window-effects-fade.ts";
import { type ContentFlicker, windowContentFlicker } from "./window-effects-flicker.ts";
import { runGenie } from "./window-effects-genie.ts";
import { runDust } from "./window-effects-dust.ts";
import { runInterlace } from "../window-effects-interlace.ts";
import { runWipe } from "../window-effects-wipe.ts";
import { beginWobble, cancelWobble } from "./window-effects-wobbly.ts";
import { registerWindowEffects } from "../window-effects.ts";
import type { Dispose, WidgetId } from "../../../gui/widget-kernel.ts";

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

/** What each minimized window looked like, for the restore to play back
 *  (it is display:none by then, so there is nothing live to capture). */
const minimizeSnapshots = new WeakMap<WindowHandle, WindowSnapshot>();

function native(window: WindowHandle): HTMLElement {
  return window._platformElement();
}

function flip(
  windows: readonly WindowHandle[],
  target: WindowEffectRect,
  direction: "minimize" | "restore",
  onComplete: () => void,
): void {
  for (const window of windows) window.setFlags({ animating: true });
  const duration = windowEffectsCompositor.animationDuration(SHRINK_MS);
  const run = windowEffectsCompositor.hostsEnabled()
    ? scaleOverlay(windows, target, direction, duration)
    : Promise.all(
        windows.map((window) =>
          window.runFrameAnimation({ target, direction, durationMs: duration }),
        ),
      );
  void run.then(() => {
    for (const window of windows) window.setFlags({ animating: false });
    onComplete();
  });
}

function setHidden(windows: readonly WindowHandle[], hidden: boolean): void {
  for (const window of windows) {
    // The scale overlay owns these pixels now; a settling wobble must not
    // keep drawing them, nor hand the host back mid-animation.
    if (hidden) cancelWobble(native(window), false);
    native(window).style.visibility = hidden ? "hidden" : "";
    windowEffectsCompositor.skip(window, hidden);
  }
}

/**
 * Where a restore overlay must finish. `restoreWindow` has already laid the
 * live frame out — possibly somewhere other than the minimize-time snapshot —
 * so the identity transform has to land on that box. The snapshot rect is
 * only the fallback when the live frame has no geometry yet.
 */
export function restoreOverlayBox(
  live: WindowEffectRect | null,
  snapshot: WindowEffectRect,
): WindowEffectRect {
  if (live && live.width > 0 && live.height > 0) return live;
  return snapshot;
}

/** Shrink `from` onto the taskbar target. Identity on `from` is the other end. */
export function dockScaleTransform(from: WindowEffectRect, target: WindowEffectRect): string {
  const dx = target.left + target.width / 2 - (from.left + from.width / 2);
  const dy = target.top + target.height / 2 - (from.top + from.height / 2);
  const sx = from.width ? target.width / from.width : 0.1;
  const sy = from.height ? target.height / from.height : 0.1;
  return `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`;
}

/** Lead first, then every other cluster member, each once. */
export function minimizeSnapshotTargets<T>(lead: T, members: readonly T[]): T[] {
  const targets: T[] = [];
  const seen = new Set<T>();
  for (const member of [lead, ...members]) {
    if (seen.has(member)) continue;
    seen.add(member);
    targets.push(member);
  }
  return targets;
}

/**
 * Members with a stored snapshot animate; the rest stay on the live frame.
 * Hiding a companion that was never captured leaves it blank until the
 * overlay comes down.
 */
export function restoreAnimationMembers<T>(
  members: readonly T[],
  hasSnapshot: (member: T) => boolean,
): { animated: T[]; live: T[] } {
  const animated: T[] = [];
  const live: T[] = [];
  for (const member of members) {
    if (hasSnapshot(member)) animated.push(member);
    else live.push(member);
  }
  return { animated, live };
}

/** A finished restore drops every member's snapshot, companions included. */
export function forgetMinimizedSnapshots<T extends object>(
  store: { delete(key: T): boolean },
  members: readonly T[],
): void {
  for (const member of members) store.delete(member);
}

/**
 * The plain (non-genie) minimize under the html-in-canvas hosts. The screen
 * composite draws every host untransformed and resets its CSS transform on
 * each paint, so `runFrameAnimation`'s transform never shows there — the
 * window sat still and then vanished. Scale a snapshot overlay instead, the
 * way `morphResize` does.
 */
function releaseOverlay(canvas: HTMLCanvasElement): void {
  canvas.remove();
  canvas.style.cssText = "";
}

async function captureMinimizeSnapshot(member: WindowHandle): Promise<WindowSnapshot | null> {
  const frame = revealRect(member);
  if (!frame) return null;
  const shot = await captureWindow(native(member), { rect: frame });
  if (shot) minimizeSnapshots.set(member, shot);
  return shot;
}

async function scaleOverlay(
  windows: readonly WindowHandle[],
  target: WindowEffectRect,
  direction: "minimize" | "restore",
  duration: number,
): Promise<void> {
  if (direction === "restore") {
    // Read live boxes before skip: a skipped host's screen rect parks at the
    // origin, and the overlay has to land on the rect restoreWindow laid out.
    const { animated } = restoreAnimationMembers(windows, (window) =>
      minimizeSnapshots.has(window),
    );
    const canvases = animated.map((window) => {
      const snapshot = minimizeSnapshots.get(window);
      if (!snapshot) return null;
      const destination = restoreOverlayBox(revealRect(window), snapshot.rect);
      return scaleSnapshot(snapshot, target, "restore", duration, destination);
    });
    // Companions with no snapshot stay on the live frame. Hiding them for
    // the whole scale would pop them in only when the overlay comes down.
    setHidden(animated, true);
    const shown = (await Promise.all(canvases)).filter(
      (canvas): canvas is HTMLCanvasElement => !!canvas,
    );
    // Unskip under the overlay, then wait a paint before removing it. Dropping
    // the canvas in the same turn leaves a blank frame — the screen composite
    // has not drawn the live host yet. runGenie waits the same way.
    setHidden(animated, false);
    await nextFrame();
    for (const canvas of shown) releaseOverlay(canvas);
    forgetMinimizedSnapshots(minimizeSnapshots, windows);
    return;
  }
  const shots = await Promise.all(windows.map((window) => captureMinimizeSnapshot(window)));
  setHidden(windows, true);
  await Promise.all(
    shots.map((shot) =>
      shot ? scaleSnapshot(shot, target, "minimize", duration, shot.rect) : null,
    ),
  );
  setHidden(windows, false);
}

function scaleSnapshot(
  snapshot: WindowSnapshot,
  target: WindowEffectRect,
  direction: "minimize" | "restore",
  duration: number,
  destination: WindowEffectRect,
): Promise<HTMLCanvasElement> {
  // Minimize starts on the captured box and shrinks toward the taskbar.
  // Restore starts shrunk and finishes at identity on the live box — the
  // snapshot rect is the old place, and landing there jumps.
  const from = direction === "restore" ? destination : snapshot.rect;
  const shrunk = dockScaleTransform(from, target);
  const canvas = snapshot.canvas;
  canvas.style.cssText =
    `position:fixed;left:${from.left}px;top:${from.top}px;` +
    `width:${from.width}px;height:${from.height}px;` +
    "transform-origin:center;pointer-events:none;z-index:90000;margin:0;" +
    `transform:${direction === "minimize" ? "none" : shrunk}`;
  document.body.append(canvas);
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      canvas.style.transition = `transform ${duration}ms ease`;
      canvas.style.transform = direction === "minimize" ? shrunk : "none";
      setTimeout(() => {
        // Restore keeps the canvas up; the caller removes it after the live
        // host has painted. Minimize has nothing live left to hand off to.
        if (direction === "minimize") releaseOverlay(canvas);
        resolve(canvas);
      }, duration);
    });
  });
}

async function genieMinimize(
  lead: WindowHandle,
  target: WindowEffectRect,
  members: readonly WindowHandle[],
  onComplete: () => void,
): Promise<boolean> {
  // The mesh only warps the lead, but a later plain-scale restore (genie
  // turned off while the cluster is minimized) reads a snapshot per member.
  const stored = await Promise.all(
    minimizeSnapshotTargets(lead, members).map((member) => captureMinimizeSnapshot(member)),
  );
  const snapshot = stored[0];
  if (!snapshot) return false;
  const warped = await runGenie(native(lead), target, "minimize", {
    snapshot,
    rect: snapshot.rect,
    onPrimed: () => {
      for (const member of members) {
        // Genie owns these pixels now; a settling wobble must not keep
        // drawing them, nor hand the host back mid-warp when it finishes.
        cancelWobble(native(member), false);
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
  const snapshot = minimizeSnapshots.get(lead);
  if (!snapshot) return false;
  for (const member of members) {
    native(member).style.visibility = "hidden";
    windowEffectsCompositor.skip(member, true);
  }
  const liveRect = () => restoreOverlayBox(revealRect(lead), snapshot.rect);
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
  forgetMinimizedSnapshots(minimizeSnapshots, members);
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
function contentFlicker(member: WindowHandle, build: PanelBuild): ContentFlicker | null {
  return windowContentFlicker(native(member), build, {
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
function staggerPlain(
  members: readonly WindowHandle[],
  builds: ReadonlyMap<WindowHandle, PanelBuild>,
): void {
  for (const member of members) {
    if (member.flag("minimized")) continue;
    const frame = native(member);
    requestAnimationFrame(() => {
      const build = builds.get(member);
      const flicker = build ? contentFlicker(member, build) : null;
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
  builds: ReadonlyMap<WindowHandle, PanelBuild> = new Map(),
): Promise<boolean> {
  const stagger = builds.size > 0;
  if (!windowEffectsCompositor.hostsEnabled()) {
    revealDbg("abort", { reason: "hosts-off", n: members.length, stagger });
    if (stagger) staggerPlain(members, builds);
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
      const build = builds.get(member);
      const flicker = build ? contentFlicker(member, build) : null;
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
  cancelWobble(native(window), false);
  window.setFlags({ animating: true });
  const duration = windowEffectsCompositor.animationDuration(MAXIMIZE_MS);
  try {
    await window.runFrameResizeAnimation(apply, duration);
  } finally {
    window.setFlags({ animating: false });
  }
}

function wobble(
  windows: readonly WindowHandle[],
  grab: { readonly x: number; readonly y: number } | null,
) {
  // beginWobble answers null when hosts are off, but only once it has the
  // elements. A closed host has nothing to look up, and a handle that was
  // never realized has no element — so decline before native().
  if (!windowEffectsCompositor.hostsEnabled()) return null;
  return beginWobble(windows.map(native), grab);
}

const effectFrames = new Map<WidgetId, WindowHandle>();
function frame(id: WidgetId): WindowHandle {
  const value = effectFrames.get(id);
  if (!value) throw new Error(`Window effect frame is unavailable: ${id}`);
  return value;
}
const domWindowEffects: WindowEffectsHost = {
  sheet: (id, target, direction, onFrame) =>
    runGenie(native(frame(id)), target, direction, { neck: "top", onFrame }).then(Boolean),
  hostsEnabled: windowEffectsCompositor.hostsEnabled,
  flip: (ids, target, direction, done) => flip(ids.map(frame), target, direction, done),
  genieMinimize: (id, target, ids, done) => genieMinimize(frame(id), target, ids.map(frame), done),
  genieRestore: (id, target, ids, done) => genieRestore(frame(id), target, ids.map(frame), done),
  dissolve: (style, ids, origin) => dissolve(style, ids.map(frame), origin),
  reveal: (ids, style, options) => {
    const builds = new Map<WindowHandle, PanelBuild>();
    for (const id of ids) {
      const build = options?.panelBuild?.(id);
      if (build) builds.set(frame(id), build);
    }
    return reveal(ids.map(frame), style, builds);
  },
  morphResize: (id, apply) => morphResize(frame(id), apply),
  wobble: (ids, grab) => wobble(ids.map(frame), grab),
};

/** Install the browser realization when the DOM renderer is loaded. */
export function installDomWindowEffects(): Dispose {
  let active = true;
  let warmed = false;
  let cancelCube: (() => void) | undefined;
  const stopWindows = registerWindowEffects(domWindowEffects);
  const stopDesktop = registerDesktopEffects({
    enabled: windowEffectsCompositor.hostsEnabled,
    warm: () => {
      if (warmed || !active) return;
      warmed = true;
      void import("./window-effects-cube.ts").then((m) => {
        if (active) m.warmCube();
      });
    },
    cube: async (steps, advance) => {
      const module = await import("./window-effects-cube.ts");
      if (!active) return false;
      const { primeCube, runCube } = module;
      cancelCube = module.cancelCube;
      const from = await captureDesktopHost();
      if (!active || !from || !primeCube(from)) return false;
      try {
        const faces = [{ canvas: from, phi: 0 }];
        const sign = Math.sign(steps);
        for (let j = 1; j <= Math.abs(steps); j++) {
          if (!active) return false;
          advance();
          const face = await captureDesktopHost({ settleBar: true });
          faces.push({ canvas: face ?? from, phi: (j * sign * Math.PI) / 2 });
        }
        if (!active) return false;
        await runCube(faces, steps);
        return active;
      } finally {
        module.cancelCube();
      }
    },
  });
  return () => {
    active = false;
    cancelCube?.();
    stopDesktop();
    stopWindows();
  };
}

/** Associate a native frame handle with its semantic frame identity. */
export function registerDomWindowEffectIdentity(window: WindowHandle, widgetId: WidgetId): void {
  effectFrames.set(widgetId, window);
  window.onDisconnect(() => {
    if (effectFrames.get(widgetId) === window) effectFrames.delete(widgetId);
    minimizeSnapshots.delete(window);
  });
}
