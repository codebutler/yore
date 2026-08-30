// Mouse (aim/fire/bomb + click-to-lock pointer capture) and the small
// "what does this key do" decision table (missile/order-panel/pause/escape),
// entirely on `sdk/platform/dom.ts` + `pointer-lock.ts`'s opaque handles
// (#627 Phase 3 capability-host port — no DOM type is named anywhere in this
// file, checked by tsconfig.nodom.json same as any other toolkit app).
//
// `attachInput(canvas)` returns `{ state, teardown, updateWorldAim, handleKey }`.
// `state` is a live snapshot the RAF loop in chopper-window.ts reads each
// frame: `{ aimX, aimY, firing, bombing, paused, orderQueue, orderPanelOpen }`
// (aimX/aimY are WORLD coordinates, translated from the canvas box + the
// current camera).
//
// Pointer lock requires a user gesture, so `pointerLock(canvasEl).request()`
// is only ever called from inside the canvas's own pointerdown handler
// (`onPointerStream`'s `onDown`).
//
// Keyboard is the one piece that DOESN'T move onto a platform primitive:
// chopper's hotkeys must stay window-activation-scoped (only fire while
// THIS yore-window is the WM's active window, exactly like every other app's
// keyboard input) — a property the module-level `onGlobalKeys` deliberately
// does NOT have (it's unconditional/window-wide, see dom.ts's header note),
// and the element-scoped `onElementKeys` requires literal DOM focus on the
// canvas, which chopper never grabs. That arbitration is `win.setKeyHandler`
// (`sdk/gui/window-surface.ts`), a DOM-typed API that can't be called from
// nodom code without naming `KeyboardEvent`. So chopper-window.ts (still a
// `tsconfig.drivers.json` DOM driver) keeps that one registration and hands
// this file a `KeySample` per keydown — `handleKey` below is pure decision
// logic over that typed sample, same vocabulary as everywhere else input
// crosses the platform boundary. (Chopper's window has no text field
// anywhere in its DOM, so chopper-window.ts's `isTextInput` guard — run
// before a sample is even built — is exactly equivalent to the classic
// `onKeyDown`'s early bail; nothing is silently dropped.)
//
// The original document-level mousemove/mousedown/mouseup (used so the aim
// reticle and fire/bomb state kept tracking even while the pointer wandered
// over the toolbar/order-panel/pause-menu, not just the canvas) is now a
// `capture: true` `onPointerStream` bound to the canvas itself — capture
// makes it MORE reliable than the original for fire/bomb release (a
// `setPointerCapture`'d pointer keeps delivering up/cancel even once it
// leaves the canvas or the browser viewport, so "firing" can't get stuck the
// way a plain listener could), at the cost of no longer tracking aim while
// hovering a sibling overlay (toolbar/order-panel/pause-menu) — which never
// accepted fire/bomb clicks anyway, so the reticle simply stops updating at
// the canvas edge instead of continuing to update behind those panels.

import {
  type KeySample,
  type PointerSample,
  onElementPointerStream,
} from "../../../sdk/platform/dom.ts";
import { pointerLock, type PointerLock } from "../../../sdk/platform/pointer-lock.ts";

export interface ChopperInputHandlers {
  onPauseToggle?: (paused: boolean) => void;
  onMissileLaunch?: () => void;
  onOrderToggle?: (open: boolean) => void;
  onOrderUnit?: (id: string) => void;
  getCamera?: () => { x: number; w: number; h: number };
  getCanvasSize?: () => { cw: number; ch: number };
}

export interface ChopperInputState {
  aimX: number;
  aimY: number;
  firing: boolean;
  bombing: boolean;
  paused: boolean;
  orderQueue: string[];
  orderPanelOpen: boolean;
}

export interface ChopperInput {
  state: ChopperInputState;
  updateWorldAim(): void;
  /** Feed one keydown sample through the hotkey table (m/tab/1-6/p/escape).
   *  Returns true when consumed — the caller's `win.setKeyHandler` result. */
  handleKey(k: KeySample): boolean;
  teardown(): void;
}

export function attachInput(
  canvas: HTMLElement,
  {
    onPauseToggle,
    onMissileLaunch,
    onOrderToggle,
    onOrderUnit,
    getCamera,
    getCanvasSize,
  }: ChopperInputHandlers = {},
): ChopperInput {
  const canvasEl: HTMLElement = canvas;
  const pl: PointerLock = pointerLock(canvasEl);

  const state: ChopperInputState = {
    aimX: 0,
    aimY: 0,
    firing: false,
    bombing: false,
    paused: false,
    orderQueue: [],
    orderPanelOpen: false,
  };

  // "Screen" (canvas-box-relative) aim position — CSS px within the canvas's
  // own box, before the camera translates it to world coordinates. Seeded to
  // the box center; the real caller always supplies `getCanvasSize`, so this
  // fallback only matters for the sub-frame before the first pointer sample.
  const aim = { sx: canvasEl.clientWidth / 2, sy: canvasEl.clientHeight / 2 };

  function updateWorldAim(): void {
    const cam = getCamera?.() ?? { x: 0, w: 640, h: 360 };
    const { cw, ch } = getCanvasSize?.() ?? {
      cw: canvasEl.clientWidth,
      ch: canvasEl.clientHeight,
    };
    state.aimX = cam.x + (aim.sx / cw) * cam.w;
    state.aimY = (aim.sy / ch) * cam.h;
  }

  function clampAim(): void {
    const cw = canvasEl.clientWidth;
    const ch = canvasEl.clientHeight;
    aim.sx = Math.max(0, Math.min(cw, aim.sx));
    aim.sy = Math.max(0, Math.min(ch, aim.sy));
  }

  // ── Pointer lock: raw relative motion while locked ──
  const offDelta = pl.onDelta((dx, dy) => {
    aim.sx += dx;
    aim.sy += dy;
    clampAim();
    updateWorldAim();
  });

  // ── Canvas pointer stream: click-to-lock, absolute aim while unlocked,
  //    fire/bomb button state ──
  const offStream = onElementPointerStream(canvasEl, {
    capture: true,
    onDown: (p: PointerSample) => {
      if (p.button === 0 && !pl.locked()) pl.request();
      if (p.button === 0) state.firing = true;
      if (p.button === 2) {
        state.bombing = true;
        p.preventDefault();
      }
    },
    onMove: (p: PointerSample) => {
      if (pl.locked()) return; // onDelta owns aim while locked
      const box = canvasEl.getBoundingClientRect();
      aim.sx = p.clientX - box.left;
      aim.sy = p.clientY - box.top;
      clampAim();
      updateWorldAim();
    },
    onUp: (p: PointerSample) => {
      if (p.button === 0) state.firing = false;
      if (p.button === 2) state.bombing = false;
    },
    onCancel: () => {
      state.firing = false;
      state.bombing = false;
    },
  });

  const offContext = (() => {
    const controller = new AbortController();
    canvasEl.addEventListener("contextmenu", (e) => e.preventDefault(), {
      signal: controller.signal,
    });
    return () => controller.abort();
  })();

  // ── Keyboard: pure decision table over a KeySample (see module header for
  //    why the arbitrated registration itself lives in chopper-window.ts) ──
  const ORDER_HOTKEYS: Record<string, string> = {
    "1": "infantry",
    "2": "engineer",
    "3": "missile-van",
    "4": "tank",
    "5": "missile-launcher",
    "6": "smart-missile",
  };
  function handleKey(k: KeySample): boolean {
    if (k.meta || k.ctrl || k.alt) return false;
    const key = k.key.toLowerCase();
    if (key === "m") {
      onMissileLaunch?.();
      return true;
    }
    if (key === "tab") {
      k.consume();
      state.orderPanelOpen = !state.orderPanelOpen;
      onOrderToggle?.(state.orderPanelOpen);
      return true;
    }
    // Order-panel hotkeys: 1–6 queue a unit (or fire a smart missile) only
    // while the panel is open, so the digits don't collide with future
    // weapon-cycle bindings.
    if (state.orderPanelOpen && key >= "1" && key <= "6") {
      onOrderUnit?.(ORDER_HOTKEYS[key]);
      return true;
    }
    if (key === "p") {
      state.paused = !state.paused;
      onPauseToggle?.(state.paused);
      return true;
    }
    if (key === "escape") {
      if (pl.locked()) pl.exit();
      return true;
    }
    return false;
  }

  function teardown(): void {
    offDelta();
    offStream();
    offContext();
    if (pl.locked()) pl.exit();
  }

  return { state, teardown, updateWorldAim, handleKey };
}
