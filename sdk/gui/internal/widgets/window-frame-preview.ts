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

import { effect, signal, type ReadSignal } from "../../../std/signal.ts";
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
  /** The title carries a menu chevron (the window has a titlebar menu). A
   *  press on the title is then reported by `onTitlePress`. */
  readonly titleMenu?: boolean;
}

/** The frame flags a look stands for — pass them to a window's mount so the
 *  real window and its preview are built from one description. */
export interface WindowFrameFlags {
  readonly noTitlebar: boolean;
  readonly noResize: boolean;
  readonly noClose: boolean;
  readonly noMinimize: boolean;
  readonly noMaximize: boolean;
  readonly noCollapse: boolean;
  readonly utility: boolean;
}

/** Where the chrome sits around the client box, in px. The bottom is 0: the
 *  frame's bottom rule is drawn over the client's last row, as on a window. */
export interface WindowFrameInsets {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface WindowFrameClientSize {
  readonly width: number;
  readonly height: number;
}

export function windowFrameFlags(look: Omit<WindowFrameLook, "title">): WindowFrameFlags {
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
    ...windowFrameFlags(look),
  };
}

export function windowFrameInsets(look: Omit<WindowFrameLook, "title">): WindowFrameInsets {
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

export class WindowFramePreview extends Box {
  readonly #client: Box;
  readonly #edge: Box;
  readonly #insets = signal<WindowFrameInsets>(windowFrameInsets({}));
  #chrome: WindowChrome = { titlebar: null, resizeHandle: null };
  #label: WindowTitleLabel | null = null;
  #structure = "";
  #onTitlebarPress: ((sample: PressSample) => void) | null = null;
  #onTitlePress: ((sample: PressSample) => void) | null = null;

  /** The frame's metrics for the current look (see `windowFrameInsets`). */
  readonly insets: ReadSignal<WindowFrameInsets> = this.#insets;

  constructor(client: Widget) {
    super();
    this.layout(FRAME_DEFAULTS.layout).paint(FRAME_DEFAULTS.paint).flexCol().relative().flexNone();
    // The window's bottom rule: an overlay on the client's last row, above
    // full-bleed content, exactly where a window body draws it.
    this.#edge = new Box()
      .absolute()
      .left(0)
      .right(0)
      .bottom(0)
      .h(FRAME_EDGE.width)
      .paint({ background: FRAME_EDGE.color })
      .noPointer()
      .z(1);
    this.#client = new Box().relative().flexNone().clip().child(client).child(this.#edge);
    this.#rebuild({ title: "" });
  }

  /** The chrome to draw. A title-only change retitles in place. */
  bindLook(look: ReadSignal<WindowFrameLook>): this {
    return this.own(effect(() => this.#rebuild(look.get())));
  }

  /** The client box — the window's body size, not its outer size. */
  bindClientSize(size: ReadSignal<WindowFrameClientSize>): this {
    return this.own(
      effect(() => {
        const next = size.get();
        this.#client.w(next.width).h(next.height);
      }),
    );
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
        if (look.active === false && part.kind === "window-title") part.paint(FRAME_INACTIVE_PAINT);
        if (look.titleMenu && part.kind === "window-title")
          part.cursor("pointer").onClick((sample) => this.#onTitlePress?.(sample));
      }
      if (look.active === false) titlebar.paint(FRAME_INACTIVE_PAINT);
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
    this.#insets.set(windowFrameInsets(look));
  }
}
