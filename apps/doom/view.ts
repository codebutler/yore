// DOOM body view — the toolkit window for the emulator window. The upper box
// hosts the responsive 4:3 SDL stage; on mobile/touch a compact control bar
// sits below the stage (Move/Turn D-pad + Fire, Use, Strafe, Esc, Enter).

import { Box, Text, hexColor as hex, rgbColor as rgb, type Window } from "../../sdk/gui/toolkit.ts";
import { computed, signal } from "../../sdk/std/signal.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import { isMobile, isTouch } from "../../sdk/system/environment.ts";

export interface DoomTouchKey {
  readonly key: string;
  readonly code: string;
  readonly keyCode: number;
  readonly ctrl?: boolean;
  readonly alt?: boolean;
}

export type DoomTouchKeyHandler = (kind: "down" | "up", spec: DoomTouchKey) => void;

export interface DoomView {
  root: Window;
  stage: Box;
  onTouchKey(handler: DoomTouchKeyHandler): void;
}

const DOOM_KEYS = {
  up: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  down: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  left: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  right: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  fire: { key: "Control", code: "ControlLeft", keyCode: 17, ctrl: true },
  use: { key: " ", code: "Space", keyCode: 32 },
  strafe: { key: "Alt", code: "AltLeft", keyCode: 18, alt: true },
  esc: { key: "Escape", code: "Escape", keyCode: 27 },
  enter: { key: "Enter", code: "Enter", keyCode: 13 },
} as const satisfies Record<string, DoomTouchKey>;

const DIR_BITS = [
  { bit: 1, key: DOOM_KEYS.up },
  { bit: 2, key: DOOM_KEYS.down },
  { bit: 4, key: DOOM_KEYS.left },
  { bit: 8, key: DOOM_KEYS.right },
] as const;

function buildDoomTouchPad(emit: DoomTouchKeyHandler): Box {
  const activeMask = signal(0);
  const dpadPointers = new Map<number, number>();
  let heldMask = 0;

  const syncDpad = () => {
    let next = 0;
    for (const m of dpadPointers.values()) next |= m;
    for (const { bit, key } of DIR_BITS) {
      const was = (heldMask & bit) !== 0;
      const now = (next & bit) !== 0;
      if (!was && now) emit("down", key);
      else if (was && !now) emit("up", key);
    }
    heldMask = next;
    activeMask.set(next);
  };

  const dirForPoint = (
    x: number,
    y: number,
    rect: { left: number; top: number; width: number; height: number },
  ): number => {
    const dx = x - (rect.left + rect.width / 2);
    const dy = y - (rect.top + rect.height / 2);
    const dz = 10;
    if (Math.hypot(dx, dy) < dz) return 0;
    let mask = 0;
    if (dy < -dz) mask |= 1;
    if (dy > dz) mask |= 2;
    if (dx < -dz) mask |= 4;
    if (dx > dz) mask |= 8;
    return mask;
  };

  const dpadCell = (label: string, bit: number) =>
    new Box()
      .w(42)
      .h(42)
      .flexRow()
      .items("center")
      .justify("center")
      .rounded(8)
      .border(rgb(216, 59, 44, 0.7))
      .bindBackground(
        computed(() =>
          (activeMask.get() & bit) !== 0 ? rgb(216, 59, 44, 0.75) : rgb(34, 16, 16, 0.9),
        ),
      )
      .foreground(hex("#f4f4f4"))
      .noPointer()
      .child(new Text(label).size(18));

  const dpad = new Box()
    .flexCol()
    .flexNone()
    .items("center")
    .gap(3)
    .ownsTouch()
    .ariaLabel("Move and turn pad")
    .children([
      dpadCell("↑", 1),
      new Box()
        .flexRow()
        .gap(3)
        .noPointer()
        .children([dpadCell("←", 4), new Box().w(42).h(42).noPointer(), dpadCell("→", 8)]),
      dpadCell("↓", 2),
    ]);

  dpad.onPointer((event) => {
    if (event.phase === "down") {
      dpad.capturePointer(event.pointerId);
      dpadPointers.set(event.pointerId, dirForPoint(event.clientX, event.clientY, dpad.rect()));
      syncDpad();
      return { type: "prevent-default" };
    }
    if (event.phase === "move") {
      if (!dpadPointers.has(event.pointerId)) return;
      dpadPointers.set(event.pointerId, dirForPoint(event.clientX, event.clientY, dpad.rect()));
      syncDpad();
      return { type: "prevent-default" };
    }
    if (event.phase === "up" || event.phase === "cancel") {
      dpadPointers.delete(event.pointerId);
      dpad.releasePointer(event.pointerId);
      syncDpad();
      return { type: "prevent-default" };
    }
    return undefined;
  });

  const actionKey = (
    label: string,
    spec: DoomTouchKey,
    opts: { primary?: boolean; compact?: boolean } = {},
  ) => {
    const active = signal(false);
    const heldPointers = new Set<number>();
    const pad = new Box()
      .flexRow()
      .items("center")
      .justify("center")
      .minW(opts.compact ? 58 : 74)
      .h(opts.compact ? 36 : 44)
      .padX(10)
      .rounded(8)
      .border(opts.primary ? rgb(216, 59, 44, 0.95) : rgb(216, 59, 44, 0.55))
      .bindBackground(
        computed(() =>
          active.get()
            ? rgb(216, 59, 44, 0.85)
            : opts.primary
              ? rgb(140, 28, 22, 0.9)
              : rgb(34, 16, 16, 0.9),
        ),
      )
      .foreground(hex("#f4f4f4"))
      .ownsTouch()
      .ariaLabel(label)
      .child(new Text(label).size(opts.compact ? 12 : 14).letterSpacing(0.05));
    pad.onPointer((event) => {
      if (event.phase === "down") {
        pad.capturePointer(event.pointerId);
        if (heldPointers.size === 0) emit("down", spec);
        heldPointers.add(event.pointerId);
        active.set(true);
        return { type: "prevent-default" };
      }
      if (event.phase === "up" || event.phase === "cancel") {
        heldPointers.delete(event.pointerId);
        pad.releasePointer(event.pointerId);
        if (heldPointers.size === 0) {
          active.set(false);
          emit("up", spec);
        }
        return { type: "prevent-default" };
      }
      return undefined;
    });
    return pad;
  };

  const rightCluster = new Box()
    .flexCol()
    .items("end")
    .justify("center")
    .gap(8)
    .children([
      new Box()
        .flexRow()
        .gap(6)
        .children([
          actionKey("Esc", DOOM_KEYS.esc, { compact: true }),
          actionKey("Enter", DOOM_KEYS.enter, { compact: true }),
        ]),
      new Box()
        .flexRow()
        .gap(8)
        .children([
          actionKey("Use", DOOM_KEYS.use),
          actionKey("Fire", DOOM_KEYS.fire, { primary: true }),
        ]),
      new Box()
        .flexRow()
        .gap(8)
        .children([actionKey("Strafe", DOOM_KEYS.strafe)]),
    ]);

  return new Box()
    .flexRow()
    .flexNone()
    .items("center")
    .justify("between")
    .gap(8)
    .padX(12)
    .padY(10)
    .borderTop(rgb(216, 59, 44, 0.35))
    .background(hex("#0d0505"))
    .ariaLabel("DOOM touch controls")
    .children([dpad, rightCluster]);
}

function doomView(cx: ViewCx): DoomView {
  let keyHandler: DoomTouchKeyHandler | null = null;
  const emit: DoomTouchKeyHandler = (kind, spec) => {
    keyHandler?.(kind, spec);
  };
  const stage = new Box().grow().minW(0).minH(0).relative().clip().background(hex("#000"));
  const root = cx.window;
  root.flexCol().fill().background(hex("#000")).child(stage);
  if (isMobile() || isTouch()) {
    root.child(buildDoomTouchPad(emit));
  }
  return {
    root,
    stage,
    onTouchKey: (handler) => {
      keyHandler = handler;
    },
  };
}

export function buildDoomView(window: Window): DoomView {
  return mountView(window, doomView).handle;
}
