// TIC-80 body view — the toolkit window for the fantasy-console window. The
// upper box hosts the letterboxed 256×144 stage; on mobile/touch a compact
// virtual gamepad (D-pad + A/B/X/Y + Start/Select/Esc) sits below the stage.

import { Box, Text, hexColor as hex, rgbColor as rgb, type Window } from "../../sdk/gui/toolkit.ts";
import { computed, signal } from "../../sdk/std/signal.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import { isMobile, isTouch } from "../../sdk/system/environment.ts";

export interface Tic80TouchKey {
  readonly key: string;
  readonly code: string;
  readonly keyCode: number;
}

export type Tic80TouchKeyHandler = (kind: "down" | "up", spec: Tic80TouchKey) => void;

export interface Tic80View {
  root: Window;
  /** Retained stage-composition host owned by tic80-window.ts. */
  host: Box;
  onTouchKey(handler: Tic80TouchKeyHandler): void;
}

const TIC80_KEYS = {
  up: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  down: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  left: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  right: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  a: { key: "z", code: "KeyZ", keyCode: 90 },
  b: { key: "x", code: "KeyX", keyCode: 88 },
  x: { key: "a", code: "KeyA", keyCode: 65 },
  y: { key: "s", code: "KeyS", keyCode: 83 },
  start: { key: "Enter", code: "Enter", keyCode: 13 },
  select: { key: "Tab", code: "Tab", keyCode: 9 },
  esc: { key: "Escape", code: "Escape", keyCode: 27 },
} as const satisfies Record<string, Tic80TouchKey>;

const DIR_BITS = [
  { bit: 1, key: TIC80_KEYS.up },
  { bit: 2, key: TIC80_KEYS.down },
  { bit: 4, key: TIC80_KEYS.left },
  { bit: 8, key: TIC80_KEYS.right },
] as const;

function buildTic80Gamepad(emit: Tic80TouchKeyHandler): Box {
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
      .border(rgb(148, 176, 194, 0.55))
      .bindBackground(
        computed(() =>
          (activeMask.get() & bit) !== 0 ? rgb(59, 93, 201, 0.85) : rgb(38, 43, 68, 0.92),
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
    .ariaLabel("Directional pad")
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

  const padBtn = (label: string, spec: Tic80TouchKey, size: "face" | "meta") => {
    const active = signal(false);
    const heldPointers = new Set<number>();
    const isFace = size === "face";
    const control = new Box()
      .flexRow()
      .items("center")
      .justify("center")
      .w(isFace ? 46 : 64)
      .h(isFace ? 46 : 34)
      .rounded(isFace ? 23 : 8)
      .border(isFace ? rgb(177, 62, 83, 0.85) : rgb(148, 176, 194, 0.45))
      .bindBackground(
        computed(() =>
          active.get()
            ? isFace
              ? rgb(177, 62, 83, 0.9)
              : rgb(59, 93, 201, 0.85)
            : rgb(38, 43, 68, 0.92),
        ),
      )
      .foreground(hex("#f4f4f4"))
      .ownsTouch()
      .ariaLabel(label)
      .child(new Text(label).size(isFace ? 16 : 12).letterSpacing(0.04));
    control.onPointer((event) => {
      if (event.phase === "down") {
        control.capturePointer(event.pointerId);
        if (heldPointers.size === 0) emit("down", spec);
        heldPointers.add(event.pointerId);
        active.set(true);
        return { type: "prevent-default" };
      }
      if (event.phase === "up" || event.phase === "cancel") {
        heldPointers.delete(event.pointerId);
        control.releasePointer(event.pointerId);
        if (heldPointers.size === 0) {
          active.set(false);
          emit("up", spec);
        }
        return { type: "prevent-default" };
      }
      return undefined;
    });
    return control;
  };

  const abxy = new Box()
    .flexCol()
    .flexNone()
    .items("center")
    .gap(6)
    .children([
      padBtn("X", TIC80_KEYS.x, "face"),
      new Box()
        .flexRow()
        .gap(22)
        .children([padBtn("Y", TIC80_KEYS.y, "face"), padBtn("A", TIC80_KEYS.a, "face")]),
      padBtn("B", TIC80_KEYS.b, "face"),
    ]);

  const metaRow = new Box()
    .flexRow()
    .items("center")
    .justify("center")
    .gap(10)
    .children([
      padBtn("Esc", TIC80_KEYS.esc, "meta"),
      padBtn("Select", TIC80_KEYS.select, "meta"),
      padBtn("Start", TIC80_KEYS.start, "meta"),
    ]);

  const mainRow = new Box()
    .flexRow()
    .items("center")
    .justify("between")
    .gap(8)
    .children([dpad, abxy]);

  return new Box()
    .flexCol()
    .flexNone()
    .gap(10)
    .padX(14)
    .padY(12)
    .borderTop(rgb(148, 176, 194, 0.22))
    .background(hex("#141624"))
    .ariaLabel("TIC-80 touch gamepad")
    .children([mainRow, metaRow]);
}

function tic80View(cx: ViewCx): Tic80View {
  let keyHandler: Tic80TouchKeyHandler | null = null;
  const emit: Tic80TouchKeyHandler = (kind, spec) => {
    keyHandler?.(kind, spec);
  };
  // #1a1c2c is TIC-80's default border color — the letterbox bands read as part
  // of the console. grow so window resize flows into it; minW/minH 0 so it can
  // shrink (aspectBody keeps the 256:144 frame ratio).
  const host = new Box().grow().minW(0).minH(0).relative().clip().background(hex("#1a1c2c"));
  cx.window.flexCol().fill().p(0).background(hex("#1a1c2c"));
  const root = cx.window.child(host);
  if (isMobile() || isTouch()) {
    root.child(buildTic80Gamepad(emit));
  }
  return {
    root,
    host,
    onTouchKey: (handler) => {
      keyHandler = handler;
    },
  };
}

export function buildTic80View(window: Window): Tic80View {
  return mountView(window, tic80View).handle;
}
