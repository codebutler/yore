// Chopper's pointer-lock and hotkey decisions over retained Canvas and window
// values. Native pointer capture, pointer lock, and event objects remain below
// the retained renderer boundary.

import type { WindowKeyInfo } from "../../sdk/gui/toolkit.ts";
import { Canvas } from "../../sdk/gui/toolkit.ts";
import { canvasClientBox } from "../../sdk/gui/canvas-surface.ts";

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
  handleKey(key: WindowKeyInfo): boolean;
  teardown(): void;
}

export function attachInput(
  canvas: Canvas,
  {
    onPauseToggle,
    onMissileLaunch,
    onOrderToggle,
    onOrderUnit,
    getCamera,
    getCanvasSize,
  }: ChopperInputHandlers = {},
): ChopperInput {
  const initial = canvasClientBox(canvas);
  const aim = { sx: initial.width / 2, sy: initial.height / 2 };
  const state: ChopperInputState = {
    aimX: 0,
    aimY: 0,
    firing: false,
    bombing: false,
    paused: false,
    orderQueue: [],
    orderPanelOpen: false,
  };
  let live = true;

  function canvasSize(): { cw: number; ch: number } {
    const supplied = getCanvasSize?.();
    if (supplied) return supplied;
    const box = canvasClientBox(canvas);
    return { cw: box.width, ch: box.height };
  }

  function updateWorldAim(): void {
    const cam = getCamera?.() ?? { x: 0, w: 640, h: 360 };
    const { cw, ch } = canvasSize();
    state.aimX = cam.x + (aim.sx / Math.max(1, cw)) * cam.w;
    state.aimY = (aim.sy / Math.max(1, ch)) * cam.h;
  }

  function clampAim(): void {
    const { cw, ch } = canvasSize();
    aim.sx = Math.max(0, Math.min(cw, aim.sx));
    aim.sy = Math.max(0, Math.min(ch, aim.sy));
  }

  canvas
    .onPointer((pointer) => {
      if (!live) return;
      if (pointer.phase === "down") {
        canvas.capturePointer(pointer.pointerId);
        if (pointer.button === 0 && !canvas.isPointerLocked()) canvas.requestPointerLock();
        if (pointer.button === 0) state.firing = true;
        if (pointer.button === 2) {
          state.bombing = true;
          return { type: "prevent-default" };
        }
        return;
      }
      if (pointer.phase === "move") {
        if (canvas.isPointerLocked()) {
          aim.sx += pointer.movementX;
          aim.sy += pointer.movementY;
        } else {
          aim.sx = pointer.clientX - pointer.bounds.left;
          aim.sy = pointer.clientY - pointer.bounds.top;
        }
        clampAim();
        updateWorldAim();
        return;
      }
      if (pointer.phase === "up") {
        canvas.releasePointer(pointer.pointerId);
        if (pointer.button === 0) state.firing = false;
        if (pointer.button === 2) state.bombing = false;
        return;
      }
      if (pointer.phase === "cancel") {
        canvas.releasePointer(pointer.pointerId);
        state.firing = false;
        state.bombing = false;
      }
    })
    .onRightClick(() => ({ type: "prevent-default" }));

  const orderHotkeys: Record<string, string> = {
    "1": "infantry",
    "2": "engineer",
    "3": "missile-van",
    "4": "tank",
    "5": "missile-launcher",
    "6": "smart-missile",
  };
  function handleKey(key: WindowKeyInfo): boolean {
    if (!live || key.inText || key.meta || key.ctrl || key.alt) return false;
    const value = key.key.toLowerCase();
    if (value === "m") {
      onMissileLaunch?.();
      return true;
    }
    if (value === "tab") {
      state.orderPanelOpen = !state.orderPanelOpen;
      onOrderToggle?.(state.orderPanelOpen);
      return true;
    }
    if (state.orderPanelOpen && value in orderHotkeys) {
      onOrderUnit?.(orderHotkeys[value]);
      return true;
    }
    if (value === "p") {
      state.paused = !state.paused;
      onPauseToggle?.(state.paused);
      return true;
    }
    if (value === "escape") {
      if (canvas.isPointerLocked()) canvas.exitPointerLock();
      return true;
    }
    return false;
  }

  function teardown(): void {
    live = false;
    state.firing = false;
    state.bombing = false;
    if (canvas.isPointerLocked()) canvas.exitPointerLock();
  }

  return { state, updateWorldAim, handleKey, teardown };
}
