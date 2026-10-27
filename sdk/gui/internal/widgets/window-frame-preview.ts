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

import { effect, type ReadSignal } from "../../../std/signal.ts";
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
import { WindowTitleChevron } from "../window-frame/title-chevron.ts";
import { WindowTitleLabel } from "../window-frame/title-label.ts";
import { widgetKernel } from "../widget-kernel-access.ts";

/** The frame a window wears. `sizable` is the ordinary resizable window;
 *  `fixed` cannot be resized or maximized; `dialog` also has no minimize or
 *  roll-up; `tool` is a compact utility frame with only close and roll-up;
 *  `none` has no titlebar at all. */
export type WindowFrameBorder = "sizable" | "fixed" | "dialog" | "tool" | "none";

/** A closed description of a window's chrome. Buttons default to shown and
 *  are then limited by the border (a `dialog` never shows maximize). */
export interface WindowFrameLook {
  readonly title: string;
  /** Active windows wear the striped titlebar; inactive ones fade. Default true. */
  readonly active?: boolean;
  readonly border?: WindowFrameBorder;
  /** A compact utility titlebar on any border. `tool` implies it. */
  readonly utility?: boolean;
  readonly close?: boolean;
  readonly minimize?: boolean;
  readonly maximize?: boolean;
  /** The roll-up button at the titlebar's right. */
  readonly collapse?: boolean;
  /** A press on the title is reported by `onTitlePress` (where the real
   *  window opens its Command Palette). Every titled frame but a dialog's
   *  shows the palette's chevron, on the active window. */
  readonly titleMenu?: boolean;
  /** Document title casing and icon. */
  readonly document?: boolean;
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

export interface WindowFrameClientSize {
  readonly width: number;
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
    ...(look.titleMenu ? { titleMenu: true } : {}),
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
  #chrome: WindowChrome = { titlebar: null, resizeHandle: null };
  #label: WindowTitleLabel | null = null;
  #structure = "";
  #onTitlebarPress: ((sample: PressSample) => void) | null = null;
  #onTitlePress: ((sample: PressSample) => void) | null = null;
  readonly #onInsets: ((insets: WindowFrameInsets) => void)[] = [];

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
    this.#rebuild(look);
    return this;
  }

  /** Follows a signal with the chrome to draw (`look`). */
  bindLook(look: ReadSignal<WindowFrameLook>): this {
    return this.own(effect(() => this.look(look.get())));
  }

  /** The client box — the window's body size, not its outer size. */
  clientSize(size: WindowFrameClientSize): this {
    this.#client.w(size.width).h(size.height);
    return this;
  }

  /** Follows a signal with the client box's size (`clientSize`). */
  bindClientSize(size: ReadSignal<WindowFrameClientSize>): this {
    return this.own(effect(() => this.clientSize(size.get())));
  }

  /** The frame's metrics for the current look (see `windowFrameInsets`). */
  getInsets(): WindowFrameInsets {
    return this.#insets;
  }

  /** The frame's metrics changed with its look (an artboard hosting the
   *  picture follows them itself). */
  onInsetsChange(handler: (insets: WindowFrameInsets) => void): this {
    this.#onInsets.push(handler);
    return this;
  }

  /** A press on the titlebar (its buttons included — they do not act). */
  onTitlebarPress(handler: (sample: PressSample) => void): this {
    this.#onTitlebarPress = handler;
    return this;
  }

  /** A press on the title itself while the look has a `titleMenu` — where a
   *  real window opens its titlebar menu. The sample's bounds are the
   *  title's, so a designer can anchor its own picture of that menu under
   *  it. `onTitlebarPress` still hears the same press. */
  onTitlePress(handler: (sample: PressSample) => void): this {
    this.#onTitlePress = handler;
    return this;
  }

  #rebuild(look: WindowFrameLook): void {
    const structure = JSON.stringify({
      ...windowFrameFlags(look),
      active: look.active !== false,
      titleMenu: look.titleMenu === true,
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
        // The chevron shows on an active window (nothing hovers a picture).
        if (part instanceof WindowTitleChevron) part.shown(look.active !== false);
        if (look.titleMenu && part.kind === "window-title")
          part.cursor("pointer").onClick((sample) => this.#onTitlePress?.(sample));
      }
      if (look.active === false) widgetKernel(titlebar).paint(FRAME_INACTIVE_PAINT);
      titlebar.onClick((sample) => this.#onTitlebarPress?.(sample));
    }
    resizeHandle?.noPointer();
    this.opacity(look.active === false ? FRAME_INACTIVE_OPACITY : 1);
    this.replaceChildren(
      [titlebar, this.#client, resizeHandle].filter((part): part is NonNullable<typeof part> =>
        Boolean(part),
      ),
    );
    previous.titlebar?.dispose();
    previous.resizeHandle?.dispose();
    const insets = windowFrameInsets(look);
    const before = this.#insets;
    this.#insets = insets;
    if (JSON.stringify(before) !== JSON.stringify(insets))
      for (const handler of this.#onInsets) handler(insets);
  }
}
