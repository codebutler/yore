// Pointer-locked mouse + keyboard input. attachInput(win, canvas)
// returns { state, teardown, updateWorldAim }. state is a live
// snapshot the RAF loop reads each frame:
//   { aimX, aimY, firing, bombing, paused,
//     orderQueue: [unitId], orderPanelOpen, locked }
// aimX/aimY are in WORLD coordinates (translated from the canvas
// rect + the current camera).
//
// Pointer lock requires a user gesture, so requestPointerLock() is
// only ever fired from inside the canvas mousedown handler.
// Keyboard input uses win.setKeyHandler() (window-local) per the
// grid convention — not document.addEventListener('keydown').
// Mouse events stay on document so motion still flows while locked.

import { isTextInput } from "../../keyboard.js";

/** @param {any} win
 *  @param {HTMLCanvasElement} canvas
 *  @param {{ onPauseToggle?: (paused: boolean) => void, onMissileLaunch?: () => void,
 *            onOrderToggle?: (open: boolean) => void, onOrderUnit?: (id: string) => void,
 *            getCamera?: () => { x: number, w: number, h: number },
 *            getCanvasSize?: () => { cw: number, ch: number } }} [handlers] */
export function attachInput(
  win: { setKeyHandler?: (fn: (e: KeyboardEvent) => boolean) => void } | null,
  canvas: HTMLCanvasElement,
  {
    onPauseToggle,
    onMissileLaunch,
    onOrderToggle,
    onOrderUnit,
    getCamera,
    getCanvasSize,
  }: {
    onPauseToggle?: (paused: boolean) => void;
    onMissileLaunch?: () => void;
    onOrderToggle?: (open: boolean) => void;
    onOrderUnit?: (id: string) => void;
    getCamera?: () => { x: number; w: number; h: number };
    getCanvasSize?: () => { cw: number; ch: number };
  } = {},
) {
  const state = {
    aimX: 0,
    aimY: 0,
    firing: false,
    bombing: false,
    paused: false,
    orderQueue: [],
    orderPanelOpen: false,
    locked: false,
  };

  // ── Pointer lock ──
  function requestLock() {
    if (state.locked) return;
    canvas.requestPointerLock?.();
  }
  function onLockChange() {
    // The canvas lives in the window's shadow root, so the document-level
    // pointerLockElement retargets to the shadow HOST — read it off the
    // canvas's own root node instead.
    const rootNode = canvas.getRootNode() as Document | ShadowRoot;
    state.locked = (rootNode.pointerLockElement ?? document.pointerLockElement) === canvas;
  }
  document.addEventListener("pointerlockchange", onLockChange);

  // Click-to-lock when the canvas receives a left-button gesture.
  // Pointer lock MUST be requested from inside a user-gesture handler,
  // so this listener stays on the canvas element itself.
  const onClickCanvas = (e: MouseEvent) => {
    if (e.button === 0 && !state.locked) requestLock();
    // Don't preventDefault — let other handlers see it.
  };
  canvas.addEventListener("mousedown", onClickCanvas);

  // ── Mouse motion (delta-based while locked, absolute when free) ──
  const aim = { sx: canvas.width / 2, sy: canvas.height / 2 };
  const onMouseMove = (e: MouseEvent) => {
    if (state.locked) {
      aim.sx += e.movementX;
      aim.sy += e.movementY;
    } else {
      const r = canvas.getBoundingClientRect();
      aim.sx = e.clientX - r.left;
      aim.sy = e.clientY - r.top;
    }
    const cw = canvas.clientWidth,
      ch = canvas.clientHeight;
    aim.sx = Math.max(0, Math.min(cw, aim.sx));
    aim.sy = Math.max(0, Math.min(ch, aim.sy));
    updateWorldAim();
  };

  function updateWorldAim() {
    const cam = getCamera?.() || { x: 0, w: 640, h: 360 };
    const { cw, ch } = getCanvasSize?.() || { cw: canvas.width, ch: canvas.height };
    state.aimX = cam.x + (aim.sx / cw) * cam.w;
    state.aimY = (aim.sy / ch) * cam.h;
  }

  // ── Mouse buttons ──
  const onDown = (e: MouseEvent) => {
    // While locked, all clicks belong to us. While unlocked, only count
    // clicks that actually hit the canvas. e.target retargets to the
    // shadow host on document-level listeners — walk composedPath().
    if (!state.locked && e.composedPath()[0] !== canvas) return;
    if (e.button === 0) state.firing = true;
    if (e.button === 2) {
      state.bombing = true;
      e.preventDefault();
    }
  };
  const onUp = (e: MouseEvent) => {
    if (e.button === 0) state.firing = false;
    if (e.button === 2) state.bombing = false;
  };
  const onContext = (e: Event) => {
    e.preventDefault();
  };

  // ── Keyboard via window-local handler ──
  function onKeyDown(e: KeyboardEvent) {
    if (isTextInput(e)) return false;
    if (e.metaKey || e.ctrlKey || e.altKey) return false;
    const k = e.key.toLowerCase();
    if (k === "m") {
      onMissileLaunch?.();
      return true;
    }
    if (k === "tab") {
      e.preventDefault();
      state.orderPanelOpen = !state.orderPanelOpen;
      onOrderToggle?.(state.orderPanelOpen);
      return true;
    }
    // Order-panel hotkeys: 1–6 queue a unit (or fire a smart missile)
    // only while the panel is open, so the digits don't collide with
    // future weapon-cycle bindings.
    if (state.orderPanelOpen && k >= "1" && k <= "6") {
      const map: Record<string, string> = {
        1: "infantry",
        2: "engineer",
        3: "missile-van",
        4: "tank",
        5: "missile-launcher",
        6: "smart-missile",
      };
      onOrderUnit?.(map[k]);
      return true;
    }
    if (k === "p") {
      state.paused = !state.paused;
      onPauseToggle?.(state.paused);
      return true;
    }
    if (k === "escape") {
      if (state.locked) document.exitPointerLock?.();
      return true;
    }
    return false;
  }
  win?.setKeyHandler?.(onKeyDown);

  document.addEventListener("mousemove", onMouseMove);
  document.addEventListener("mousedown", onDown);
  document.addEventListener("mouseup", onUp);
  canvas.addEventListener("contextmenu", onContext);

  function teardown() {
    document.removeEventListener("pointerlockchange", onLockChange);
    document.removeEventListener("mousemove", onMouseMove);
    document.removeEventListener("mousedown", onDown);
    document.removeEventListener("mouseup", onUp);
    canvas.removeEventListener("mousedown", onClickCanvas);
    canvas.removeEventListener("contextmenu", onContext);
    if (state.locked) document.exitPointerLock?.();
  }

  return { state, teardown, updateWorldAim };
}
