// Retained WindowFramePreview — a picture of an application window's frame
// (titlebar, caption buttons, edges, resize grip) drawn around one client
// widget. A designer shows the window it is designing in it: the chrome is
// what that window will wear, the client is the designer's own surface.
//
// The chrome is NOT a lookalike. The titlebar and grip are the parts a real
// frame builds (`buildWindowChrome`), the frame box wears the renderer's own
// frame defaults (`FRAME_DEFAULTS`), and the bottom rule is `FRAME_EDGE` — so
// a theme, dark mode or a later chrome change reaches the preview and real
// windows together, and `windowFrameInsets` is the real frame's metrics.
//
// It is a picture, not a window: nothing here registers with the window
// manager, the taskbar, focus or stacking. The caption buttons do not act and
// the titlebar does not drag; a press on the titlebar is reported as a value
// (`onTitlebarPress`) so a designer can select the form, as Visual Studio's
// does. The client stays fully interactive.
//
// The title is drawn as a real window at rest draws it. A window's toolbar is
// not in the palette but in a slot between the
// titlebar and the client, so the preview draws the slot too, with the same
// builder (`WindowToolbar`, inert) and only while it has something to show —
// the rule a real window follows. A press on it is `onToolbarPress`.

import { computed, effect, root, signal, untrack, type ReadSignal } from "../../../std/signal.ts";
import { Command } from "../../commands.ts";
import type { ToolbarLabels } from "../../toolbar-item.ts";
import type { WidgetNode } from "../../widget-kernel.ts";
import { Widget, type PressSample } from "./widget.ts";
import { Box } from "./box.ts";
import {
  FRAME_DEFAULTS,
  FRAME_EDGE,
  FRAME_INACTIVE_OPACITY,
  FRAME_INACTIVE_PAINT,
} from "../../../platform/renderer/frame-defaults.ts";
import type { WindowFrameOptions } from "../../../platform/renderer/window-frame-contract.ts";
import {
  buildWindowChrome,
  windowTitlebarHeight,
  type WindowChrome,
} from "../window-frame/application-window.ts";
import { WindowTitleLabel } from "../window-frame/title-label.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { WindowToolbar } from "./window-toolbar.ts";
import { HandlerSlot, Listeners } from "../listeners.ts";

/** The frame a window wears. `sizable` is the ordinary resizable window;
 *  `fixed` cannot be resized or maximized; `dialog` also has no minimize or
 *  roll-up; `tool` is a compact utility frame with only close and roll-up;
 *  `none` has no titlebar at all. */
export type WindowFrameBorder = "sizable" | "fixed" | "dialog" | "tool" | "none";

/** What a toolbar entry is: a command's button, or one of the strip's gaps. */
export type WindowFrameToolbarEntryKind = "command" | "separator" | "space" | "flexible-space";

/** One thing on a previewed toolbar. */
export interface WindowFrameToolbarEntry {
  /** A command's text (its tooltip, and its caption in the icons-and-text style). */
  readonly label: string;
  /** A command's glyph, or null for none. */
  readonly icon: string | null;
  /** A command's button, or a separator or space. */
  readonly kind: WindowFrameToolbarEntryKind;
}

/** A toolbar to draw in the frame: its entries in order and how its buttons look. */
export interface WindowFrameToolbar {
  /** The strip's entries, left to right. */
  readonly entries: readonly WindowFrameToolbarEntry[];
  /** Icons alone, or icons with their text. */
  readonly labels: ToolbarLabels;
}

/** A closed description of a window's chrome. Buttons default to shown and
 *  are then limited by the border (a `dialog` never shows maximize). */
export interface WindowFrameLook {
  /** The text in the titlebar. */
  readonly title: string;
  /** Active windows wear the striped titlebar; inactive ones fade. Default true. */
  readonly active?: boolean;
  /** The kind of frame: sizable, fixed, dialog, tool or none. */
  readonly border?: WindowFrameBorder;
  /** A compact utility titlebar on any border. `tool` implies it. */
  readonly utility?: boolean;
  /** Whether the close button shows. */
  readonly close?: boolean;
  /** Whether the minimize button shows. */
  readonly minimize?: boolean;
  /** Whether the maximize button shows. */
  readonly maximize?: boolean;
  /** The roll-up button at the titlebar's right. */
  readonly collapse?: boolean;
  /** The window's toolbar, drawn between the titlebar and the client while
   *  it has an entry (a real window draws none for an empty one). */
  readonly toolbar?: WindowFrameToolbar;
  /** Document title casing and icon. */
  readonly document?: boolean;
  /** The document icon beside the title, by name. */
  readonly documentIcon?: string;
}

/** The frame flags a look stands for — pass them to a window's mount so the
 *  real window and its preview are built from one description. */
export interface WindowFrameFlags {
  /** The window has no titlebar. */
  readonly noTitlebar: boolean;
  /** It cannot be resized. */
  readonly noResize: boolean;
  /** It has no close button. */
  readonly noClose: boolean;
  /** It has no minimize button. */
  readonly noMinimize: boolean;
  /** It has no maximize button. */
  readonly noMaximize: boolean;
  /** It has no collapse button. */
  readonly noCollapse: boolean;
  /** A tool window's compact titlebar. */
  readonly utility: boolean;
}

/** Where the chrome sits around the client box, in px. The bottom is 0: the
 *  frame's bottom rule is drawn over the client's last row, as on a window. */
export interface WindowFrameInsets {
  /** The chrome's width at the left, in pixels. */
  readonly left: number;
  /** Its height above the client (the titlebar). */
  readonly top: number;
  /** Its width at the right. */
  readonly right: number;
  /** Its height below the client. */
  readonly bottom: number;
}

/** A window's client box: its body's size, in pixels. */
export interface WindowFrameClientSize {
  /** The body's width, in pixels. */
  readonly width: number;
  /** The body's height, in pixels. */
  readonly height: number;
}

/** A frame's look without its title: what decides its flags and insets. */
export type WindowFrameStyle = Omit<WindowFrameLook, "title">;

/** The window flags (no titlebar, no resize, …) a look means: mount the real window with them. */
export function windowFrameFlags(look: WindowFrameStyle): WindowFrameFlags {
  const border = look.border ?? "sizable";
  const fixed = border !== "sizable";
  const buttonless = border === "dialog" || border === "tool";
  return {
    noTitlebar: border === "none",
    noResize: fixed,
    noClose: look.close === false,
    noMinimize: look.minimize === false || buttonless,
    noMaximize: look.maximize === false || fixed,
    noCollapse: look.collapse === false || border === "dialog",
    utility: look.utility === true || border === "tool",
  };
}

function frameOptions(look: WindowFrameLook): WindowFrameOptions {
  // noActivate: the preview's titlebar is not a drag handle (no grab cursor).
  return {
    name: look.title,
    label: look.title,
    noActivate: true,
    ...(look.document ? { document: true, documentIcon: look.documentIcon } : {}),
    ...windowFrameFlags(look),
  };
}

/** A look's frame metrics: how far the chrome reaches past the client on each side. */
export function windowFrameInsets(look: WindowFrameStyle): WindowFrameInsets {
  const edge = FRAME_EDGE.width;
  const titlebar = windowTitlebarHeight({ name: "", ...windowFrameFlags(look) });
  return { left: edge, top: edge + titlebar, right: edge, bottom: 0 };
}

const CONTROL_KINDS = new Set([
  "window-close",
  "window-minimize",
  "window-maximize",
  "window-collapse",
]);

function descendants(node: WidgetNode): WidgetNode[] {
  const found: WidgetNode[] = [];
  for (const child of node.childNodes) found.push(child, ...descendants(child));
  return found;
}

let makePreview: (client: Widget) => WindowFramePreview;
/** Internal (Artboard, Wrench's printouts, tests): a frame around `client`. */
export function makeWindowFramePreview(client: Widget): WindowFramePreview {
  return makePreview(client);
}

/**
 * A picture of an application window's frame around one client widget, for a
 * designer: the chrome real windows wear, drawn around the designer's surface.
 * It is not a window; a press on its titlebar is reported, and nothing acts.
 * An `Artboard` makes one around its surface (`windowFrame`).
 *
 * @example
 * ```wren
 * import "gui/toolkit" for Box
 * import "gui/tools" for Artboard
 * var frame = Artboard.new().surface(Box.new()).windowFrame().look({"title": "Form1"})
 * frame.clientSize({"width": 320, "height": 200})
 * ```
 */
export class WindowFramePreview extends Widget {
  static {
    makePreview = (client) => new WindowFramePreview(client);
  }

  readonly #client: Box;
  readonly #edge: Box;
  #insets: WindowFrameInsets = windowFrameInsets({});
  /** The metrics the `onInsetsChange` listeners last heard. */
  #told: WindowFrameInsets = windowFrameInsets({});
  #chrome: WindowChrome = { titlebar: null, resizeHandle: null };
  #label: WindowTitleLabel | null = null;
  #structure = "";
  readonly #onTitlebarPress = new HandlerSlot<(sample: PressSample) => void>();
  readonly #onToolbarPress = new HandlerSlot<(sample: PressSample) => void>();
  /** The toolbar to draw (null: none), and the slot that holds its strip. */
  readonly #toolbar = signal<WindowFrameToolbar | null>(null);
  #slot: Box | null = null;
  /** The strip's laid-out height while the slot is in the frame. */
  #slotHeight = 0;
  readonly #onInsets = new Listeners<(insets: WindowFrameInsets) => void>();

  /** A frame around `client`. */
  private constructor(client: Widget) {
    super("box");
    this.layout(FRAME_DEFAULTS.layout).paint(FRAME_DEFAULTS.paint).flexCol().relative().flexNone();
    // The window's bottom rule: an overlay on the client's last row, above
    // full-bleed content, exactly where a window body draws it.
    this.#edge = widgetKernel(new Box().absolute().left(0).right(0).bottom(0).h(FRAME_EDGE.width))
      .paint({ background: FRAME_EDGE.color })
      .noPointer()
      .z(1);
    this.#client = new Box().relative().flexNone().clip().child(client).child(this.#edge);
    this.#rebuild({ title: "" });
  }

  /** The chrome to draw. A title-only change retitles in place. */
  look(look: WindowFrameLook): this {
    this.#look = look;
    // The picture's own state is not what a bound look follows.
    untrack(() => {
      this.#rebuild(look);
      this.#toolbar.set(look.toolbar ?? null);
      this.#place();
    });
    return this;
  }

  /** The chrome it draws (`look`). */
  getLook(): WindowFrameLook {
    return this.#look;
  }

  #look: WindowFrameLook = { title: "" };

  /** Follows a signal with the chrome to draw (`look`). */
  bindLook(look: ReadSignal<WindowFrameLook>): this {
    return this.own(effect(() => this.look(look.get())));
  }

  /** The client box — the window's body size, not its outer size. */
  clientSize(size: WindowFrameClientSize | null): this {
    this.#clientSize = size;
    if (size === null) this.#client.w(null).h(null);
    else this.#client.w(size.width).h(size.height);
    return this;
  }

  /** The client box's size (`clientSize`), or null where it sizes to its content. */
  getClientSize(): WindowFrameClientSize | null {
    return this.#clientSize;
  }

  #clientSize: WindowFrameClientSize | null = null;

  /** Follows a signal with the client box's size (`clientSize`). */
  bindClientSize(size: ReadSignal<WindowFrameClientSize>): this {
    return this.own(effect(() => this.clientSize(size.get())));
  }

  /** The frame's metrics for the current look (see `windowFrameInsets`). */
  getInsets(): WindowFrameInsets {
    return this.#insetsNow();
  }

  /** The frame's metrics changed with its look (an artboard hosting the
   *  picture follows them itself). */
  onInsetsChange(handler: (insets: WindowFrameInsets) => void): this {
    this.#onInsets.add(handler);
    return this;
  }

  /** A press on the titlebar (its buttons included — they do not act). */
  onTitlebarPress(handler: (sample: PressSample) => void): this {
    this.#onTitlebarPress.set(handler);
    return this;
  }

  /** A press on the toolbar strip (its buttons included — they do not act):
   *  where a designer opens its toolbar's customizer. */
  onToolbarPress(handler: (sample: PressSample) => void): this {
    this.#onToolbarPress.set(handler);
    return this;
  }

  #rebuild(look: WindowFrameLook): void {
    const structure = JSON.stringify({
      ...windowFrameFlags(look),
      active: look.active !== false,
      document: look.document === true,
      documentIcon: look.document ? look.documentIcon : undefined,
    });
    if (structure === this.#structure) {
      this.#label?.setLabel(look.title);
      return;
    }
    this.#structure = structure;
    const previous = this.#chrome;
    const chrome = buildWindowChrome(frameOptions(look));
    this.#chrome = chrome;
    this.#label = null;
    const { titlebar, resizeHandle } = chrome;
    if (titlebar) {
      for (const part of descendants(titlebar)) {
        if (!(part instanceof Widget)) continue;
        if (part instanceof WindowTitleLabel) this.#label = part;
        // Caption buttons are pictures: presses fall through to the titlebar.
        if (CONTROL_KINDS.has(part.kind)) part.noPointer();
        if (look.active === false && part.kind === "window-title")
          widgetKernel(part).paint(FRAME_INACTIVE_PAINT);
      }
      if (look.active === false) widgetKernel(titlebar).paint(FRAME_INACTIVE_PAINT);
      titlebar.onClick((sample) => this.#onTitlebarPress.get()?.(sample));
    }
    resizeHandle?.noPointer();
    this.opacity(look.active === false ? FRAME_INACTIVE_OPACITY : 1);
    this.#place();
    previous.titlebar?.dispose();
    previous.resizeHandle?.dispose();
    this.#reportInsets(windowFrameInsets(look));
  }

  /** The metrics of the frame: the chrome's, and the toolbar strip below the
   *  titlebar when it is drawn (its height is what layout gave it). */
  #insetsNow(): WindowFrameInsets {
    const strip = this.#slot && this.#slotShown() ? this.#slotHeight : 0;
    return { ...this.#insets, top: this.#insets.top + strip };
  }

  /** Takes `base` as the chrome's metrics and tells the listeners when the
   *  frame's metrics (with the strip) are no longer what they were last told. */
  #reportInsets(base: WindowFrameInsets): void {
    this.#insets = base;
    const now = this.#insetsNow();
    if (JSON.stringify(this.#told) === JSON.stringify(now)) return;
    this.#told = now;
    for (const handler of this.#onInsets.values()) handler(now);
  }

  #slotShown(): boolean {
    const toolbar = untrack(() => this.#toolbar.get());
    return !!toolbar && toolbar.entries.some((entry) => entry.kind === "command");
  }

  /** The strip's wrapper, made when the first toolbar comes: it holds the
   *  drawn toolbar and hears a press on it. The strip follows the toolbar
   *  signal in place, so an edit updates the one strip. */
  #toolbarSlot(): Box {
    if (this.#slot) return this.#slot;
    // Each entry is a command of its own that does nothing: the strip is a
    // picture, made by the builder a real window uses.
    const made = root((dispose) => {
      this.own(dispose);
      return computed(() => {
        const commands = new Map<string, Command>();
        const entries: string[] = [];
        (this.#toolbar.get()?.entries ?? []).forEach((entry, index) => {
          if (entry.kind !== "command") {
            entries.push(entry.kind);
            return;
          }
          const id = `preview:${String(index)}`;
          commands.set(id, new Command(id, entry.label).icon(entry.icon));
          entries.push(id);
        });
        return { commands, entries };
      });
    });
    const strip = new WindowToolbar(
      {
        entries: () => made.get().entries,
        labels: () => this.#toolbar.get()?.labels ?? "icons",
        command: (id) => made.get().commands.get(id) ?? null,
        item: () => null,
      },
      { inert: true },
    );
    const slot = new Box()
      .flexNone()
      .child(strip)
      .onClick((sample) => this.#onToolbarPress.get()?.(sample))
      .onResize((sample) => {
        if (sample.id !== slot.id) return;
        this.#slotHeight = Math.round(sample.height);
        this.#reportInsets(this.#insets);
      });
    // Out of the frame while the toolbar is empty, the slot is still ours.
    this.own(() => {
      if (slot.lifecycle !== "disposed") slot.dispose();
    });
    this.#slot = slot;
    return slot;
  }

  /** The frame's parts in order: titlebar, toolbar strip (while it shows
   *  anything), client, resize grip. Only a change of them replaces children. */
  #place(): void {
    const { titlebar, resizeHandle } = this.#chrome;
    const wanted: Widget[] = [];
    if (titlebar) wanted.push(titlebar);
    if (this.#slotShown()) wanted.push(this.#toolbarSlot());
    // Out of the frame the strip has no height: it is measured again when shown.
    else this.#slotHeight = 0;
    wanted.push(this.#client);
    if (resizeHandle) wanted.push(resizeHandle);
    const now = this.childNodes;
    if (wanted.length === now.length && wanted.every((part, i) => part === now[i])) return;
    this.replaceChildren(wanted);
    this.#reportInsets(this.#insets);
  }
}
