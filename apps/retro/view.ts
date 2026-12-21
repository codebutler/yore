// Retro's direct controls and game stage. The driver fills the gallery and
// swaps it for a fresh emulator frame when a cartridge starts. On mobile/touch,
// a virtual gamepad (D-pad + A/B/X/Y + Start/Select/Esc) mounts below the
// game stage while a ROM is playing.
import {
  Box,
  StatusBar,
  Text,
  computed,
  signal,
  foregroundColor as fg,
  hexColor as hex,
  rgbColor as rgb,
  windowColor as bgWindow,
  type Window,
} from "../../sdk/gui/toolkit.ts";
import { Command } from "../../sdk/gui/commands.ts";
import { mountView, type MountedView, type ViewCx } from "../../sdk/gui/view.ts";
import { isMobile, isTouch } from "../../sdk/system/environment.ts";

export interface RetroTouchKey {
  readonly key: string;
  readonly code: string;
  readonly keyCode: number;
}

export type RetroTouchKeyHandler = (kind: "down" | "up", spec: RetroTouchKey) => void;

export type RetroView = MountedView<RetroViewControls>;

interface RetroViewControls {
  root: Window;
  stageHost: Box;
  parentWindow: Window;
  /** The window's commands. The driver gives them their behaviour
   *  (`onRun`) and keeps their enabled state, label and glyph current. */
  commands: {
    games: Command;
    open: Command;
    pause: Command;
    reset: Command;
    save: Command;
    load: Command;
    mute: Command;
    about: Command;
  };
  setStatus(text: string): void;
  setPlaying(playing: boolean): void;
  onTouchKey(handler: RetroTouchKeyHandler): void;
}

const RETRO_TOUCH_KEYS = {
  up: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  down: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  left: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  right: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  a: { key: "z", code: "KeyZ", keyCode: 90 },
  b: { key: "x", code: "KeyX", keyCode: 88 },
  x: { key: "a", code: "KeyA", keyCode: 65 },
  y: { key: "s", code: "KeyS", keyCode: 83 },
  start: { key: "Enter", code: "Enter", keyCode: 13 },
  select: { key: "v", code: "KeyV", keyCode: 86 },
  esc: { key: "Escape", code: "Escape", keyCode: 27 },
} as const satisfies Record<string, RetroTouchKey>;

const DIR_BITS = [
  { bit: 1, key: RETRO_TOUCH_KEYS.up },
  { bit: 2, key: RETRO_TOUCH_KEYS.down },
  { bit: 4, key: RETRO_TOUCH_KEYS.left },
  { bit: 8, key: RETRO_TOUCH_KEYS.right },
] as const;

function buildRetroGamepad(emit: RetroTouchKeyHandler): Box {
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

  const padBtn = (label: string, spec: RetroTouchKey, size: "face" | "meta") => {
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
      padBtn("X", RETRO_TOUCH_KEYS.x, "face"),
      new Box()
        .flexRow()
        .gap(22)
        .children([
          padBtn("Y", RETRO_TOUCH_KEYS.y, "face"),
          padBtn("A", RETRO_TOUCH_KEYS.a, "face"),
        ]),
      padBtn("B", RETRO_TOUCH_KEYS.b, "face"),
    ]);

  const metaRow = new Box()
    .flexRow()
    .items("center")
    .justify("center")
    .gap(10)
    .children([
      padBtn("Esc", RETRO_TOUCH_KEYS.esc, "meta"),
      padBtn("Select", RETRO_TOUCH_KEYS.select, "meta"),
      padBtn("Start", RETRO_TOUCH_KEYS.start, "meta"),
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
    .ariaLabel("Retro touch gamepad")
    .children([mainRow, metaRow]);
}

function retroView(cx: ViewCx): RetroViewControls {
  const status = signal("Choose a game");
  const playing = signal(false);
  let keyHandler: RetroTouchKeyHandler | null = null;
  const emit: RetroTouchKeyHandler = (kind, spec) => {
    keyHandler?.(kind, spec);
  };
  // Every command but Games and Open ROM… needs a running game; the driver
  // flips these as games start and stop. Open ROM… is the only one with a
  // chord: while a game has focus its canvas captures the keyboard, so window
  // shortcuts stand down there and the guest keeps every key.
  const command = (id: string, label: string, icon: string, group: string) =>
    new Command("retro." + id, label).icon(icon).group(group).enabled(false);
  const commands = {
    games: command("games", "Games", "gamepad", "Game"),
    open: command("open", "Open ROM…", "folder", "Game").shortcut("mod+o").enabled(true),
    pause: command("pause", "Pause", "pause", "Emulation"),
    reset: command("reset", "Reset", "reload", "Emulation"),
    save: command("save-state", "Save State", "download", "Emulation"),
    load: command("load-state", "Load State", "upload", "Emulation"),
    mute: command("mute", "Mute", "volume-2", "Emulation"),
    about: command("about", "About Retro", "info-box", "Help").enabled(true),
  };
  for (const c of Object.values(commands)) cx.window.addCommand(c);
  // About is not a game control, so it sits in the title list rather than the
  // toolbar.
  cx.window.titleCommands(["retro.about"]);
  cx.window.toolbar(
    [
      "retro.games",
      "retro.open",
      "separator",
      "retro.pause",
      "retro.reset",
      "retro.save-state",
      "retro.load-state",
      "retro.mute",
    ],
    { id: "main" },
  );
  const stageHost = new Box().grow().minW(0).minH(0).relative().background(hex("#1a1c2c"));
  const touchPad = isMobile() || isTouch() ? buildRetroGamepad(emit).bindVisible(playing) : null;
  cx.window
    .flexCol()
    .fill()
    .background(bgWindow())
    .foreground(fg())
    .children(
      touchPad
        ? [stageHost, touchPad, new StatusBar().bindText(status)]
        : [stageHost, new StatusBar().bindText(status)],
    );
  return {
    root: cx.window,
    stageHost,
    parentWindow: cx.window,
    commands,
    setStatus: (text) => {
      status.set(text);
    },
    setPlaying: (on) => {
      playing.set(on);
    },
    onTouchKey: (handler) => {
      keyHandler = handler;
    },
  };
}

export function buildRetroView(window: Window): RetroView {
  return mountView(window, retroView);
}
