// The design-note mode: point at anything on the screen, say what you think of
// it, go on. Nothing under the mode hears of it: pointer samples end at the
// desktop input router (`desktop-input-grab.ts`), keys at a `first` handler
// (`keyboard.ts`), so an open menu stays open and a dialog is not in the way.
//
// What is under the pointer comes from the renderer's own hit test as widget
// ids (`desktop-probe.ts`); what those widgets are, from the toolkit's tree
// (`widget-path.ts`). It knows no app.
//
// localStorage["yore.designNotes.debug"]="1" traces it (`[design-notes]`).

import {
  accentColor,
  Box,
  Button,
  computed,
  foregroundColor,
  Icon,
  signal,
  Spacer,
  Surface,
  Text,
  TextArea,
  Window,
  windowColor,
} from "../../sdk/gui/toolkit.ts";
import { SelectionMarquee } from "../../sdk/gui/desktop.ts";
import { windowFrameNode } from "../../sdk/gui/internal/window-frame/frame-node.ts";
import { captureFocus, focusOutside, restoreFocus } from "../../sdk/gui/internal/focus-restore.ts";
import {
  describeWidget,
  pointedWidget,
  secretRects,
  widgetAround,
  widgetPathText,
  widgetsOnPath,
  type WidgetStep,
} from "../../sdk/gui/internal/widget-path.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { systemLayer } from "../../sdk/gui/internal/system-layer.ts";
import type { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { desktopCapture } from "../../sdk/platform/desktop-capture.ts";
import { grabDesktopInput } from "../../sdk/platform/desktop-input-grab.ts";
import { desktopProbe } from "../../sdk/platform/desktop-probe.ts";
import type { KeyInput } from "../../sdk/platform/keyboard.ts";
import { flagLog } from "../../sdk/platform/perf-debug.ts";
import { encodePixels } from "../../sdk/platform/pixel-encoding.ts";
import type { UiEnvironment } from "../../sdk/platform/ui-environment.ts";
import type { Rect } from "../../sdk/platform/renderer/types.ts";
import type { WidgetId } from "../../sdk/platform/renderer/widget-id-contract.ts";
import { Z_LAYERS } from "../../sdk/platform/z-bands.ts";
import { saveDesignNote, type DesignNote } from "../../sdk/system/design-notes.ts";
import { notePicture } from "../../sdk/system/design-notes/internal/picture.ts";
import type { NoteRect } from "../../sdk/system/design-notes/internal/note.ts";
import { desktopRendererChoice } from "../../sdk/system/environment/internal/boot-flags.ts";
import { desktopEnvironment } from "../../sdk/system/environment/internal/ui-environment.ts";
import { screensaverActive } from "../../sdk/system/screensaver/internal/active.ts";
import {
  activeSemanticWindow,
  listSemanticWindows,
} from "../../sdk/system/windows/internal/index.ts";
import { crashScreenReport, onCrashScreen } from "../bsod.ts";
import { yoreVersion } from "../version.ts";
import { isDesignNoteChord } from "./index.ts";

const dbg = (...values: unknown[]): void => {
  flagLog("yore.designNotes.debug", "design-notes", ...values);
};

/** Above every menu and every question, below the saver, the crash screen and
 *  the lock. */
const LAYER = Z_LAYERS.saver - 1000;
const BOX_WIDTH = 280;
const BOX_HEIGHT = 124;
/** A press that moves this far is a drag. */
const DRAG_PX = 5;
const PICTURE_MS = 4000;

interface Point {
  readonly x: number;
  readonly y: number;
}

/** What the pointer is on. */
interface Pointed {
  readonly root: WidgetNode;
  readonly path: readonly WidgetNode[];
  readonly widget: WidgetNode;
  readonly rect: NoteRect;
}

/** What the user took, waiting for its words. */
interface Taken {
  readonly facts: Omit<
    DesignNote,
    "picture" | "text" | "done" | "control" | "path" | "yore" | "noPicture"
  >;
  readonly steps: Promise<readonly WidgetStep[]>;
  readonly picture: Uint8Array | null;
  readonly noPicture: string | null;
}

/** The note being written. */
interface NoteBox {
  readonly box: Box;
  readonly field: TextArea;
  /** Puts text after what the note says. */
  readonly add: (text: string) => void;
  readonly failed: Text;
  readonly taken: Taken;
  /** Who had the focus before the field took it. */
  focus: ReturnType<typeof captureFocus>;
}

const noteRect = (rect: {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}): NoteRect => ({
  x: Math.round(rect.left),
  y: Math.round(rect.top),
  width: Math.round(rect.width),
  height: Math.round(rect.height),
});

const between = (a: Point, b: Point): NoteRect => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  width: Math.abs(a.x - b.x),
  height: Math.abs(a.y - b.y),
});

const isIn = (at: Point, rect: Rect): boolean =>
  at.x >= rect.left && at.x < rect.right && at.y >= rect.top && at.y < rect.bottom;

/** The mounted tree's own top: a window's is its frame. */
const treeTop = (root: WidgetNode): WidgetNode =>
  root instanceof Window ? windowFrameNode(root) : root;

const windowOf = (root: WidgetId): Window | null =>
  listSemanticWindows().find((win) => windowSystem(win).frameId() === root) ?? null;

/** A dialog or a tool window belongs to the app of the window that opened it. */
function appOf(win: Window): string | null {
  let app: string | null = null;
  for (let at: Window | null = win; at; at = at.getOwner()) app = at.app() || app;
  return app;
}

const titleOf = (win: Window): string => win.getTitle() || win.label() || win.name();

/** Everything on the screen now that is secret. */
function secretsShown(environment: UiEnvironment): NoteRect[] {
  const shown = environment.roots().filter((root) => {
    if (!(root instanceof Window)) return true;
    const frame = windowSystem(root).frameState();
    return frame.visible && !frame.minimized && !frame.closed && !frame.offDesktop;
  });
  return secretRects(shown.map(treeTop)).map(noteRect);
}

class DesignNoteMode {
  readonly #environment: UiEnvironment;
  readonly #cover = systemLayer(new Surface(), LAYER)
    .fixed()
    .inset(0)
    .cursor("crosshair")
    .ariaLabel("Design note");
  readonly #outline = new Box().absolute().noPointer().border(accentColor(), 2).visible(false);
  readonly #marquee = new SelectionMarquee().visible(false);
  /** Says that the mode is on; a press on it leaves. */
  readonly #badge = new Button()
    .look("tool")
    .icon("message")
    .ariaLabel("Stop taking notes")
    .focusOnPress(false)
    .cursor("default")
    .absolute()
    .top(8)
    .right(8)
    .background(windowColor())
    .border(foregroundColor(0.5))
    .onClick(() => {
      this.leave();
    });
  readonly #release: (() => void)[] = [];

  #left = false;
  /** Picking, taking the picture, writing, or saving. */
  #state: "pick" | "take" | "write" | "save" = "pick";
  /** Until the first sample with no button held: a press the app had before
   *  the mode began still ends in the app. */
  #heldBefore = true;
  #pressed: Point | null = null;
  #pressOwn = false;
  /** The last point, for the frame that looks what is there. */
  #at: Point | null = null;
  #looking = false;
  #pointed: Pointed | null = null;
  #typedEarly = "";
  #box: NoteBox | null = null;
  readonly #leftAlone: () => void;

  constructor(environment: UiEnvironment, left: () => void) {
    this.#environment = environment;
    this.#leftAlone = left;
    this.#cover.children([this.#outline, this.#marquee, this.#badge]);
    const leave = (): void => {
      this.leave();
    };
    // Each is kept as soon as it is taken, so a start that fails gives it back.
    try {
      this.#release.push(
        grabDesktopInput({
          pointer: (sample) => this.#pointer(sample),
          wheel: (sample) => (this.#onOwn(sample) ? "own" : "take"),
        }),
      );
      this.#release.push(
        environment.services.keyboard.push("design-notes", (key) => this.#key(key), {
          tier: "first",
          exclusive: true,
        }),
      );
      // The saver and the lock show nothing of what is under them.
      this.#release.push(
        screensaverActive.on((active) => {
          if (active) leave();
        }),
      );
      this.#release.push(onCrashScreen(leave));
      this.#cover.open(environment);
    } catch (error) {
      leave();
      throw error;
    }
    dbg("started");
  }

  /** The desktop has its pointer and keys back first, whatever fails after. */
  leave(): void {
    if (this.#left) return;
    this.#left = true;
    for (const release of this.#release.splice(0)) release();
    this.#leftAlone();
    try {
      this.#closeBox();
    } finally {
      this.#cover.close();
    }
    dbg("left");
  }

  // ── Pointing ──────────────────────────────────────────────────────────

  #pointer(sample: {
    readonly type: "move" | "down" | "up" | "cancel";
    readonly x: number;
    readonly y: number;
    readonly button?: number;
    readonly buttons?: number;
  }): "take" | "own" {
    const at: Point = { x: sample.x, y: sample.y };
    if (this.#heldBefore) {
      this.#heldBefore = sample.type === "move" && (sample.buttons ?? 0) !== 0;
      if (this.#heldBefore || sample.type === "up") return "own";
    }
    // The mode's own controls: under the pointer, or pressed and dragged off.
    if (!this.#pressed) {
      const over = this.#onOwn(at);
      if (sample.type === "down") this.#pressOwn = over;
      const own = over || this.#pressOwn;
      if (sample.type === "up" || sample.type === "cancel") this.#pressOwn = false;
      if (own) {
        if (this.#state === "pick") this.#point(null);
        return "own";
      }
    }
    if (this.#state !== "pick") return "take";
    if (sample.type === "cancel") {
      this.#pressed = null;
      this.#marquee.visible(false);
      this.#point(null);
      return "take";
    }
    this.#at = at;
    if (sample.type === "down" && (sample.button ?? 0) === 0) {
      this.#look();
      this.#pressed = at;
    } else if (sample.type === "up" && this.#pressed) {
      const from = this.#pressed;
      this.#pressed = null;
      const area = this.#dragged(from, at) ? between(from, at) : null;
      this.#guard(this.#take(area));
    } else if (sample.type === "move") this.#lookSoon();
    return "take";
  }

  #dragged(from: Point, to: Point): boolean {
    return Math.hypot(to.x - from.x, to.y - from.y) >= DRAG_PX;
  }

  #lookSoon(): void {
    if (this.#looking) return;
    this.#looking = true;
    this.#environment.services.scheduler.frame(() => {
      this.#looking = false;
      if (this.#left || this.#state !== "pick" || !this.#at) return;
      if (this.#pressed && this.#dragged(this.#pressed, this.#at)) {
        const { x, y, width, height } = between(this.#pressed, this.#at);
        this.#marquee.visible(true).frame(x, y, width, height);
        this.#outline.visible(false);
      } else if (!this.#pressed) this.#look();
    });
  }

  #look(): void {
    this.#point(this.#at && this.#find(this.#at));
  }

  #point(pointed: Pointed | null): void {
    this.#pointed = pointed;
    if (pointed) this.#mark(pointed.rect);
    else this.#outline.visible(false);
  }

  #mark({ x, y, width, height }: NoteRect): void {
    this.#outline.left(x).top(y).w(width).h(height).visible(true);
  }

  #find(at: Point): Pointed | null {
    const hit = desktopProbe()?.at(at.x, at.y, new Set([this.#cover.id]));
    if (!hit) return null;
    const root = this.#environment
      .roots()
      .map(treeTop)
      .find((node) => node.id === hit.root);
    if (!root) return null;
    const path = widgetsOnPath(root, hit.path, at.x, at.y);
    // A dialog that dims the whole screen is hit everywhere, and what it dims
    // cannot be. Only what is really there is taken; a dragged box still is.
    const innermost = path[path.length - 1];
    if (!innermost || !isIn(at, innermost.measure())) return null;
    const widget = pointedWidget(path);
    return widget && { root, path, widget, rect: noteRect(widget.measure()) };
  }

  // ── Taking ────────────────────────────────────────────────────────────

  async #take(area: NoteRect | null): Promise<void> {
    const environment = this.#environment;
    const pointed = area
      ? this.#find({ x: area.x + area.width / 2, y: area.y + area.height / 2 })
      : this.#pointed;
    this.#marquee.visible(false);
    if (!area && !pointed) return;
    this.#state = "take";
    this.#typedEarly = "";
    const screen = environment.services.geometry.read();
    const target = area ??
      pointed?.rect ?? { x: 0, y: 0, width: screen.width, height: screen.height };
    const widget =
      area && pointed
        ? widgetAround(pointed.path, {
            left: area.x,
            top: area.y,
            width: area.width,
            height: area.height,
          })
        : (pointed?.widget ?? null);
    const win = pointed ? windowOf(pointed.root.id) : null;
    const front = win ? null : activeSemanticWindow();
    const facts: Taken["facts"] = {
      time: new Date().toISOString(),
      app: win && appOf(win),
      window: win && titleOf(win),
      ...(front ? { inFront: { app: appOf(front), window: titleOf(front) } } : {}),
      target: { kind: area ? "area" : "control", ...target },
      screen: { width: screen.width, height: screen.height, scale: screen.scale },
      theme: environment.services.preferences.read().colorScheme,
      renderer: desktopRendererChoice(),
    };
    // Asked now: the app may change while the user writes.
    const steps = widget
      ? describeWidget(widget).catch((error: unknown) => {
          console.warn("[design-notes] no path", error);
          return [];
        })
      : Promise.resolve([]);
    const windowRect = win ? noteRect(treeTop(win).measure()) : null;
    const { picture, why } = await this.#picture(target, windowRect);
    if (this.#left) return;
    this.#write({ facts, steps, picture, noPicture: why }, target);
  }

  /** The screen with the target marked, without the mode's own marks on it. */
  async #picture(
    target: NoteRect,
    windowRect: NoteRect | null,
  ): Promise<{ picture: Uint8Array | null; why: string | null }> {
    const source = desktopCapture();
    if (!source?.available())
      return { picture: null, why: "This browser can't take pictures of Yore." };
    this.#outline.visible(false);
    this.#badge.visible(false);
    this.#cover.flush();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const late = new Promise<null>((resolve) => {
        timer = setTimeout(() => {
          resolve(null);
        }, PICTURE_MS);
      });
      await new Promise<void>((resolve) => {
        this.#environment.services.scheduler.frame(() => {
          resolve();
        });
      });
      // Before and after: a field may move or appear while the picture is taken.
      const before = secretsShown(this.#environment);
      const frame = await Promise.race([source.snapshot({ preferPixels: true }), late]);
      // Without its pixels a secret cannot be taken out of it.
      if (!frame?.pixels) return { picture: null, why: "The picture didn't work this time." };
      const marked = notePicture(frame.pixels, {
        logicalWidth: frame.logicalWidth,
        logicalHeight: frame.logicalHeight,
        target,
        window: windowRect,
        secrets: [...before, ...secretsShown(this.#environment)],
      });
      const png = await encodePixels(marked, { type: "image/png" });
      return { picture: new Uint8Array(await png.arrayBuffer()), why: null };
    } catch (error) {
      console.warn("[design-notes] no picture", error);
      return { picture: null, why: "The picture didn't work this time." };
    } finally {
      clearTimeout(timer);
      this.#badge.visible(true);
    }
  }

  // ── Writing ───────────────────────────────────────────────────────────

  #write(taken: Taken, target: NoteRect): void {
    const { width, height } = this.#environment.services.geometry.read();
    this.#mark(target);
    const words = signal(this.#typedEarly);
    const field = new TextArea()
      .rows(3)
      .resizable("none")
      .ariaLabel("Note")
      .value(this.#typedEarly)
      .onInput((text) => {
        words.set(text);
      });
    const failed = new Text("Not saved. Try again.").visible(false);
    const buttons = new Box().flexRow().gap(6);
    // Without a picture the note shows it: a struck-out picture, no words.
    if (taken.noPicture) buttons.child(new Icon("image-off").ariaLabel("No picture"));
    buttons.children([
      new Spacer(),
      new Button("Cancel").onClick(() => {
        this.#drop();
      }),
      new Button("Save").bindEnabled(computed(() => words.get().trim() !== "")).onClick(() => {
        this.#guard(this.#save());
      }),
    ]);
    const box = new Box()
      .absolute()
      .cursor("default")
      .w(BOX_WIDTH)
      .flexCol()
      .gap(6)
      .p(8)
      .background(windowColor())
      .border(foregroundColor(0.5))
      .left(clamp(target.x, 8, width - BOX_WIDTH - 8))
      .top(boxTop(target, height))
      .children([field, failed, buttons]);
    this.#cover.child(box);
    this.#box = {
      box,
      field,
      add: (text) => {
        words.set(field.getValue() + text);
        field.value(words.get());
      },
      failed,
      taken,
      focus: captureFocus(this.#environment),
    };
    this.#state = "write";
    field.focus();
    dbg("writing", taken.facts);
  }

  /** On one of the mode's own controls. */
  #onOwn(at: Point): boolean {
    return [this.#badge, this.#box?.box].some((own) => own && isIn(at, own.measure()));
  }

  /** The focus goes back while the field still has it: once it is gone, the
   *  window below takes it, and an open menu loses it. A dialog that took it
   *  meanwhile keeps it. */
  #closeBox(): void {
    const open = this.#box;
    if (!open) return;
    this.#box = null;
    if (!focusOutside(this.#environment, open.box)) restoreFocus(open.focus);
    open.box.dispose();
  }

  /** A dialog that opened over the app meanwhile took the focus: the words are
   *  still the note's. The dialog has it back when the note is closed. */
  #typeInto(open: NoteBox, key: KeyInput): void {
    open.focus = captureFocus(this.#environment);
    open.field.focus();
    if (key.key.length === 1 && !key.ctrl && !key.meta) open.add(key.key);
  }

  #drop(): void {
    this.#closeBox();
    this.#state = "pick";
    this.#point(null);
    this.#lookSoon();
  }

  async #save(): Promise<void> {
    const open = this.#box;
    const text = open?.field.getValue().trim() ?? "";
    if (!open || !text || this.#state !== "write") return;
    this.#state = "save";
    const { facts, steps, picture, noPicture } = open.taken;
    try {
      const path = await steps;
      await saveDesignNote(
        {
          text,
          done: false,
          ...facts,
          control: path.length ? widgetPathText(path) : null,
          path,
          yore: await yoreVersion(),
          ...(noPicture ? { noPicture } : {}),
        },
        picture,
      );
    } catch (error) {
      console.error("[design-notes] not saved", error);
      // The words stay, so Save tries again.
      if (this.#box === open && !this.#left) {
        this.#state = "write";
        open.failed.visible(true);
      }
      return;
    }
    if (this.#box === open && !this.#left) this.#drop();
  }

  #key(key: KeyInput): boolean {
    if (this.#state !== "write") {
      if (key.kind === "down" && !key.repeat) {
        if (key.key === "Escape" || isDesignNoteChord(key)) this.leave();
        // Whoever starts writing at once loses nothing to the picture.
        else if (this.#state === "take" && key.key.length === 1 && !key.ctrl && !key.meta)
          this.#typedEarly += key.key;
      }
      return true;
    }
    if (key.kind !== "down" || key.composing) return false;
    if (key.key === "Escape") {
      this.#drop();
      return true;
    }
    if (key.key === "Enter" && !key.shift) {
      if (!key.repeat) this.#guard(this.#save());
      return true;
    }
    if (this.#box && focusOutside(this.#environment, this.#box.box)) {
      this.#typeInto(this.#box, key);
      return true;
    }
    // The field's own editing chords, and no command of the window below.
    return (key.ctrl || key.meta) && key.key.length === 1 && !/^[acvxyz]$/i.test(key.key);
  }

  #guard(work: Promise<void>): void {
    work.catch((error: unknown) => {
      console.error("[design-notes]", error);
      this.leave();
    });
  }
}

const clamp = (value: number, low: number, high: number): number =>
  Math.max(low, Math.min(value, Math.max(low, high)));

/** Under what it is about, or over it, or inside it when it fills the screen. */
function boxTop(target: NoteRect, height: number): number {
  const under = target.y + target.height + 8;
  if (under + BOX_HEIGHT <= height) return under;
  const over = target.y - BOX_HEIGHT - 8;
  return over >= 8 ? over : clamp(target.y + 8, 8, height - BOX_HEIGHT - 8);
}

let mode: DesignNoteMode | null = null;

/** Starts taking notes; nothing where the desktop cannot look into its
 *  windows, over the screensaver or the crash screen, or while the mode is on
 *  already. */
export function startDesignNotes(): void {
  if (mode || !desktopProbe() || screensaverActive.get() || crashScreenReport()) return;
  mode = new DesignNoteMode(desktopEnvironment(), () => {
    mode = null;
  });
}

export function stopDesignNotes(): void {
  mode?.leave();
}
