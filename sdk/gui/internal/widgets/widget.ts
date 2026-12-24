// Retained widget kernel and fluent semantic state API (#950).
//
// This module owns no native representation. Concrete widgets extend Widget
// from their own modules; the DOM renderer lowers its typed state privately.

import { requiredValue } from "../invariant.ts";
import { observeActionFailure } from "../action-completion.ts";
import {
  sampleMotion,
  validateMotion,
  type MotionSequence,
  type MotionPose,
} from "../../motion.ts";
import type {
  LayoutState,
  Length,
  MotionProperty,
  NamedPaintStates,
  PaintRecipe,
  PaintState,
  Rect,
  WidgetEvent,
  WidgetEventResponse,
  ShadowState,
  ThemeColor,
  TypographyState,
  WidgetId,
  WidgetKind,
  SemanticsState,
} from "../../../platform/renderer/types.ts";
import { effect, signal, untrack, type ReadSignal, type Signal } from "../../../std/signal.ts";
import { Color } from "../../../std/color.ts";
import { Font } from "../../../std/font.ts";
import { Insets as StdInsets } from "../../../std/insets.ts";
import { FONT_FAMILIES } from "../../../std/font/families.ts";

type TypographyFamily = NonNullable<TypographyState["family"]>;
import { colorThemeValue } from "../../../platform/renderer/color-value.ts";
import { recipeDefaults } from "../../../platform/renderer/widget-defaults.ts";
import { PROGRAM_Z_MAX } from "../../../platform/z-bands.ts";
import type { StyledContent } from "../../styled-text.ts";
import { lowerStyledText } from "../styled-text-state.ts";
import { WidgetNode } from "../../widget-kernel.ts";
import { Style, styleRefinement } from "../style.ts";
import { layerRefinement } from "../state-layers.ts";
import type { ItemAdopt, ItemReorder, ReorderableOptions } from "../../drag-reorder.ts";
import { Sizing, type AxisSizing } from "../../sizing.ts";
import {
  placementAxis,
  rebaseAxis,
  withPlacementAxis,
  type AnchoredPlacement,
  type AnchorAxis,
} from "../../anchoring.ts";
import type { JsonValue } from "../../../std/json-value.ts";
import {
  cancelDragOf,
  dragging,
  forgetDragWidget,
  onDragHandler,
  pressOnDraggable,
  setDropTarget,
  swallowsClick,
  type DragEndSample,
  type DragOverSample,
  type DragStartSample,
  type DropSample,
} from "../drag-drop.ts";
import type { DropFilter } from "../drag-rules.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { Listeners, uncaptured } from "../listeners.ts";

type PressEvent = Extract<WidgetEvent, { type: "press" }>;
function publicPressEvent(event: PressEvent): Omit<PressEvent, "pointerId"> {
  const publicEvent = { ...event };
  delete publicEvent.pointerId;
  return publicEvent;
}
/** A click: where it happened (x, y), the widget's bounds, and the modifier keys held. */
export type PressSample = Omit<PressEvent, "pointerId"> &
  Rect & {
    /** True when this pointer press made the owning window the key target. */
    readonly activatedWindow: boolean;
    /** Where the pointer was, in pixels from the left of the window. */
    readonly x: number;
    /** Where the pointer was, in pixels from the top of the window. */
    readonly y: number;
    /** Whether Control was held. */
    readonly ctrl: boolean;
    /** Whether Meta (Command) was held. */
    readonly meta: boolean;
    /** Whether Alt (Option) was held. */
    readonly alt: boolean;
    /** Whether Shift was held. */
    readonly shift: boolean;
    /**
     * Stops what the event does by default (a key's typing, a click's action). From Wren it is recorded, and the embedder that runs the
     * handler honours it after the handler returns.
     *
     * @wren-local
     */
    preventDefault(this: void): void;
    /**
     * Stops the event reaching the widgets around this one. From Wren it is recorded, and the embedder that runs the
     * handler honours it after the handler returns.
     *
     * @wren-local
     */
    consume(): void;
  };
/** A double-clicked word and where the pointer was. */
export interface WordSample {
  /** The word: letters, apostrophes and hyphens around the point. */
  readonly word: string;
  /** Where the pointer was, in pixels from the left of the window. */
  readonly x: number;
  /** Where the pointer was, in pixels from the top of the window. */
  readonly y: number;
}

export type ContextPressSample = Extract<WidgetEvent, { type: "context-press" }>;
export type PointerSample = Extract<WidgetEvent, { type: "pointer" }>;
/** Where the pointer was when it entered or left a widget (x, y). */
export interface HoverSample {
  /** Where the pointer was, in pixels from the left of the window. */
  readonly x: number;
  /** Where the pointer was, in pixels from the top of the window. */
  readonly y: number;
}
/** A press on a widget: the pointer's details, the widget's box, and the modifier keys held. */
export type PointerPressSample = PointerSample &
  Rect & {
    /** Control is held. */
    readonly ctrl: boolean;
    /** Command (or the Windows key) is held. */
    readonly meta: boolean;
    /** Alt (Option) is held. */
    readonly alt: boolean;
    /** Shift is held. */
    readonly shift: boolean;
    /**
     * Stops what the event does by default (a key's typing, a click's action). From Wren it is recorded, and the embedder that runs the
     * handler honours it after the handler returns.
     *
     * @wren-local
     */
    preventDefault(this: void): void;
    /**
     * Stops the event reaching the widgets around this one. From Wren it is recorded, and the embedder that runs the
     * handler honours it after the handler returns.
     *
     * @wren-local
     */
    consume(): void;
  };
/** One key stroke on this widget or a descendant, as values: which key,
 *  its legacy numeric code (0 when the platform has none), and the
 *  modifiers held. `inText` is true while a text field has the input. */
/** What a widget is to a screen reader (`Widget.role`). */
export type WidgetRole = NonNullable<SemanticsState["role"]>;

/** A press outside a widget (`Widget.onOutsidePress`): where, and what it hit. */
export interface OutsidePressSample {
  /** The pointer's x on the page. */
  readonly x: number;
  /** The pointer's y on the page. */
  readonly y: number;
  /** The ids of the widgets the press hit, nearest first (compare with a widget's `id`). */
  readonly targets: readonly WidgetId[];
}

/** Where a scrolled widget's content is, and the widget's size (`Widget.onScroll`). */
export interface ScrollSample {
  /** How far the content is scrolled from the left, in pixels. */
  readonly left: number;
  /** How far the content is scrolled from the top, in pixels. */
  readonly top: number;
  /** The widget's width, in pixels. */
  readonly width: number;
  /** The widget's height, in pixels. */
  readonly height: number;
}

/** A key going down or up on a widget or inside it (`Widget.onKeyStroke`). */
export interface KeyStrokeSample {
  /** Whether the key went "down" or "up". */
  readonly kind: "down" | "up";
  /** The key's value ("a", "Enter", "ArrowUp"). */
  readonly key: string;
  /** The physical key ("KeyA", "Enter"), whatever the layout. */
  readonly code: string;
  /** The key's number (65 for A), 0 when the platform has none. */
  readonly keyCode: number;
  /** Which of a pair of keys (left or right Shift): 0 standard, 1 left, 2 right, 3 keypad. */
  readonly location: number;
  /** Whether the key is repeating because it is held down. */
  readonly repeat: boolean;
  /** Whether an input method is composing text. */
  readonly composing: boolean;
  /** Whether the focus is in a text field. */
  readonly inText: boolean;
  /** Whether the focus is in a control that uses this key itself (a list's
   *  arrows, a tree's Delete): a plain-key shortcut leaves it alone. */
  readonly inLocalControl: boolean;
  /** Whether Shift was held. */
  readonly shift: boolean;
  /** Whether Control was held. */
  readonly ctrl: boolean;
  /** Whether Alt (Option) was held. */
  readonly alt: boolean;
  /** Whether Meta (Command) was held. */
  readonly meta: boolean;
}
/** A key going down or up on a widget (or inside it), and what the handler
 *  asks of it. */
export interface KeySample extends KeyStrokeSample {
  /**
   * Stops what the key does by default (typing the character, a shortcut).
   * From Wren it counts until the block first waits, or for one second.
   *
   * @wren-local
   */
  preventDefault(this: void): void;
  /**
   * Stops the key reaching the widgets around this one. From Wren, prevents a held key's default and commands until the block
   * first waits or for one second. Handlers already reached still run.
   *
   * @wren-local
   */
  consume(): void;
}

/** A mouse button's name. */
export type MouseButtonName = "left" | "middle" | "right";

/** A mouse button going down or up, or the mouse moving, over a widget. */
export interface MouseSample {
  /** The button that went down or up (null for a move). */
  readonly button: MouseButtonName | null;
  /** The buttons held down. */
  readonly buttons: MouseButtonName[];
  /** Where the pointer is, in pixels from the widget's left edge. */
  readonly x: number;
  /** Where the pointer is, in pixels from the widget's top edge. */
  readonly y: number;
  /** Whether Shift was held. */
  readonly shift: boolean;
  /** Whether Control was held. */
  readonly ctrl: boolean;
  /** Whether Alt (Option) was held. */
  readonly alt: boolean;
  /** Whether Meta (Command) was held. */
  readonly meta: boolean;
  /**
   * Stops what the press does by default (the click it would make, the
   * focus it would move). From Wren it is recorded, and the embedder that
   * runs the handler honours it after the handler returns.
   *
   * @wren-local
   */
  preventDefault(this: void): void;
  /**
   * Stops the event reaching the widgets around this one. From Wren it is
   * recorded, and the embedder that runs the handler honours it after the
   * handler returns.
   *
   * @wren-local
   */
  consume(): void;
}

const BUTTON_NAMES: readonly MouseButtonName[] = ["left", "middle", "right"];
const BUTTON_BITS: readonly [number, MouseButtonName][] = [
  [1, "left"],
  [2, "right"],
  [4, "middle"],
];

/** Build and deliver the public mouse sample shared by widgets and Form's
 * content surface. `at` is the widget whose coordinate space is reported. */
export function deliverMouseSample(
  event: Extract<WidgetEvent, { type: "pointer" }>,
  phase: "down" | "up" | "move",
  at: Rect,
  deliver: (sample: MouseSample) => void,
): WidgetEventResponse | undefined {
  let response: WidgetEventResponse | undefined;
  deliver({
    button: phase === "move" ? null : (BUTTON_NAMES[event.button] ?? null),
    buttons: BUTTON_BITS.filter(([bit]) => (event.buttons & bit) !== 0).map(([, name]) => name),
    x: Math.round(event.clientX - at.left),
    y: Math.round(event.clientY - at.top),
    shift: event.modifiers.shift,
    ctrl: event.modifiers.ctrl,
    alt: event.modifiers.alt,
    meta: event.modifiers.meta,
    preventDefault: () => void (response ??= { type: "prevent-default" }),
    consume: () => void (response = { type: "consume" }),
  });
  return response;
}

export type WheelSample = Extract<WidgetEvent, { type: "wheel" }>;
export type ResizeSample = Extract<WidgetEvent, { type: "resize" }>;
export type DragSample = Extract<WidgetEvent, { type: "drag" }>;
export type LengthValue = number | Length | string;

/** A pose a widget animates from (`enter`) or to (`exit`). */
export interface MotionFrame {
  /** How opaque, 0 to 1. */
  readonly opacity?: number;
  /** How big, 1 being its size. */
  readonly scale?: number;
  /** How far across it is moved (`px(-8)`, `percent(100)`). */
  readonly translateX?: Length;
  /** How far down it is moved. */
  readonly translateY?: Length;
}

/** A right-click: where it happened (x, y), the widget's bounds, and the modifier keys held. */
export interface RightClickSample {
  /** Where the pointer was, in pixels from the left of the window. */
  readonly x: number;
  /** Where the pointer was, in pixels from the top of the window. */
  readonly y: number;
  /** The left edge, in pixels. */
  readonly left: number;
  /** The top edge, in pixels. */
  readonly top: number;
  /** The right edge, in pixels. */
  readonly right: number;
  /** The bottom edge, in pixels. */
  readonly bottom: number;
  /** The widget's rectangle when it happened. */
  readonly bounds: Rect;
  /** The modifier keys held. */
  readonly modifiers: ContextPressSample["modifiers"];
}

type ReorderPaint = Pick<PaintState, "opacity" | "cursor">;
type ReorderBorders = Pick<PaintState, "borderTop" | "borderRight" | "borderBottom" | "borderLeft">;

interface ReorderDrop {
  readonly host: Widget;
  readonly item: Widget | null;
  readonly id: string | null;
  readonly after: boolean;
}

interface ReorderDropVisual {
  readonly item: Widget;
  readonly axis: "x" | "y";
  readonly after: boolean;
  readonly restore: ReorderBorders;
}

interface ReorderActive {
  readonly pointerId: number;
  readonly sourceHost: Widget;
  readonly sourceItem: Widget;
  readonly sourceId: string;
  readonly mime: string;
  readonly restore: ReorderPaint;
  armed?: boolean;
  holdTimer?: ReturnType<typeof setTimeout>;
  drop?: ReorderDrop;
  visual?: ReorderDropVisual;
}

/** Movement that turns a press into a reorder drag. Same distance as window
 *  chrome — a click must not pick up the grabbing cursor. */
const REORDER_ARM_DISTANCE = 4;
/** Hold without movement also arms drag, so click-and-hold can start a
 *  reorder before the pointer leaves the icon. */
export const REORDER_ARM_HOLD_MS = 250;

export const insets = (top: number, right = top, bottom = top, left = right) => ({
  top,
  right,
  bottom,
  left,
});

// The palette helpers: each answers a `Color` (sdk/std/color.ts), the one
// colour type of the public API. `accentColor(0.12)` is
// `Color.accent.withOpacity(0.12)`: still the accent, so it follows the
// user's accent and dark mode when it is painted.
/** The user's accent colour, at an opacity from 0 to 1 (1 by default). */
export const accentColor = (opacity = 1): Color => Color.accent.withOpacity(opacity);
/** The desktop's background colour, at an opacity. */
export const backgroundColor = (opacity = 1): Color => Color.background.withOpacity(opacity);
/** The text colour, at an opacity (`foregroundColor(0.6)` for dim text). */
export const foregroundColor = (opacity = 1): Color => Color.foreground.withOpacity(opacity);
/** The warning colour (amber), at an opacity. */
export const warningColor = (opacity = 1): Color => Color.warning.withOpacity(opacity);
/** The success colour (green), at an opacity. */
export const successColor = (opacity = 1): Color => Color.success.withOpacity(opacity);
/** The danger colour (red), at an opacity. */
export const dangerColor = (opacity = 1): Color => Color.danger.withOpacity(opacity);
/** The sharing colour (a live YoreLink session's), at an opacity. */
export const shareColor = (opacity = 1): Color => Color.share.withOpacity(opacity);
/** A window's background colour. */
export const windowColor = (): Color => Color.window;
/** A button's face colour. */
export const buttonColor = (): Color => Color.button;
/** A text field's background colour. */
export const inputColor = (): Color => Color.input;
/** A fixed colour from red, green and blue (0–255 each), at an opacity. */
export const rgbColor = (red: number, green: number, blue: number, opacity = 1): Color =>
  Color.rgb(red, green, blue).withOpacity(opacity);
/** A fixed colour from `#rrggbb` (or `#rgb`), at an opacity. */
export const hexColor = (value: string, opacity = 1): Color =>
  Color.hex(value).withOpacity(opacity);
/** No colour: black at opacity 0. */
export const transparentColor = (): Color => Color.transparent;
/**
 * The paint for a `Color` value (sdk/std/color.ts). A theme colour stays its
 * token and an adaptive colour stays a light/dark pair, so the renderer picks
 * the current accent and mode each time it paints — a Settings accent change
 * or a dark-mode switch repaints it without the caller doing anything.
 * `opacity` scales the colour's own.
 */
export const colorPaint = (color: Color, opacity = 1): ThemeColor =>
  colorThemeValue(color, opacity);

// Two paints the toolkit's own chrome uses that are not public colours: a mix
// of two colours (window chrome's hover wash) and the parent's text colour (a
// rename field inside a label). Internal: not re-exported by the toolkit.
export const mixPaint = (first: Color, ratio: number, second: Color): ThemeColor => ({
  mix: [colorPaint(first), colorPaint(second)],
  ratio: Math.max(0, Math.min(1, ratio)),
});
export const INHERIT_PAINT: ThemeColor = { token: "inherit" };

/** A drop shadow (or, with `inset`, an inner one): its colour, offset, blur and spread in pixels. */
/** One shadow of a widget's box (`shadows`): its colour, offset, blur and spread in pixels. */
export interface BoxShadow {
  /** The shadow's colour. */
  readonly color: Color;
  /** How far across it is cast. */
  readonly offsetX: number;
  /** How far down it is cast. */
  readonly offsetY: number;
  /** How soft its edge is. */
  readonly blur: number;
  /** How far it grows past the box. */
  readonly spread: number;
  /** It falls inside the box, not outside. */
  readonly inset?: boolean;
}

/** One colour of a gradient, at a position from 0 to 100 (percent) along it. */
export interface GradientStop {
  /** The colour. */
  readonly color: Color;
  /** Where it sits, 0 to 100 (spread evenly when left out). */
  readonly position?: number;
}

/** One colour of a repeating gradient, at a length along it. */
export interface RepeatingGradientStop {
  /** The colour. */
  readonly color: Color;
  /** Where it sits along one repeat (`px(4)`). */
  readonly position?: Length;
}

const shadowPaint = (shadows: readonly BoxShadow[]): ShadowState[] =>
  shadows.map((shadow) => ({ ...shadow, color: colorPaint(shadow.color) }));

const stopPaint = <P>(stops: readonly { readonly color: Color; readonly position?: P }[]) =>
  stops.map((stop) => ({ ...stop, color: colorPaint(stop.color) }));

/** A length in pixels. */
export const px = (value: number): Length => ({ unit: "px", value });
/** A length in multiples of the text size. */
export const em = (value: number): Length => ({ unit: "em", value });
/** A length in character widths (of the text's "0"). */
export const ch = (value: number): Length => ({ unit: "character", value });
/** A length as a percentage of the container's. */
export const percent = (value: number): Length => ({ unit: "percent", value });
/** A length as a percentage of the screen's width. */
export const viewportWidth = (value: number): Length => ({ unit: "viewport-width", value });
/** A length as a percentage of the screen's height. */
export const viewportHeight = (value: number): Length => ({ unit: "viewport-height", value });
/** A grid track's share of the free space (`fr(1)`). */
export const fr = (value: number): Length => ({ unit: "fraction", value });
/** The length the layout picks ("auto"). */
export const autoLength = (): Length => ({ unit: "auto" });
/** The whole of the space there is. */
export const fillLength = (): Length => ({ unit: "fill" });

function axisSizing(value: AxisSizing | "hug" | "fill"): AxisSizing {
  return value === "hug" ? Sizing.hug() : value === "fill" ? Sizing.fill() : value;
}
/** As long as the content needs, wrapping allowed. */
export const contentLength = (): Length => ({ unit: "content" });
/** As long as the content is unwrapped. */
export const maxContentLength = (): Length => ({ unit: "max-content" });

/** Combine two semantic lengths: their sum, their difference, or the smaller of them ("min"). Both renderers resolve the expression against the same containing geometry. */
export const calculatedLength = (
  left: Length,
  operator: "add" | "subtract" | "min",
  right: Length,
): Length => ({
  unit: "calculation",
  left,
  operator,
  right,
});

/** Read a host safe-area inset as a semantic length. */
export const environmentLength = (
  name: Extract<Length, { unit: "environment" }>["name"],
): Length => ({
  unit: "environment",
  name,
});

export const length = (value: LengthValue): Length => {
  if (typeof value === "number") return px(value);
  if (typeof value !== "string") return value;
  const token = value.trim();
  if (token === "0") return px(0);
  if (token === "auto") return autoLength();
  if (token === "100%") return fillLength();
  if (token === "fit-content") return contentLength();
  if (token === "max-content") return maxContentLength();
  if (token === "min-content") return { unit: "min-content" };
  if (token === "none") return { unit: "none" };
  const match = /^(-?(?:\d+\.?\d*|\.\d+))(px|em|%|vw|vh)$/.exec(token);
  if (!match) throw new Error(`unsupported retained length: ${value}`);
  const amount = Number(match[1]);
  switch (match[2]) {
    case "px":
      return px(amount);
    case "em":
      return em(amount);
    case "%":
      return percent(amount);
    case "vw":
      return viewportWidth(amount);
    case "vh":
      return viewportHeight(amount);
    default:
      throw new Error(`unsupported retained length: ${value}`);
  }
};

/** `length(value)`, with null for "none set" (the key unset). */
const optionalLength = (value: LengthValue | null): Length | undefined =>
  value === null ? undefined : length(value);

/** Paint recipes whose widgets are positioned (`relative()`), so the
 *  absolutely placed parts inside them are laid out against them. */
const CONTAINING_RECIPES: ReadonlySet<PaintRecipe> = new Set([
  "scroll-region",
  "icon-grid",
  "select",
]);

let setDesign: (widget: Widget, value: boolean) => void;
let readDesign: (widget: Widget) => boolean;
let runEdit: (widget: Widget, operation: EditOperation) => void;
let showDesignRows: (widget: Widget, rows: DesignRows | null) => void;

/** A standard editing operation: what the system's Edit commands (Undo,
 *  Redo, Cut, Copy, Paste, Select All) ask the focused widget to do. */
export type EditOperation = "undo" | "redo" | "cut" | "copy" | "paste" | "select-all";

/** Internal (the Edit commands): runs `operation` on `widget`, which
 *  declared it (`editOperations`). Programs never call it. */
export function runEditOperation(widget: Widget, operation: EditOperation): void {
  runEdit(widget, operation);
}

/** Internal (the designer): presents `widget` on an inert design surface,
 *  or takes it off one. Programs never call it. */
export function setWidgetDesignMode(widget: Widget, value: boolean): void {
  setDesign(widget, value);
}

/** Internal: whether a designer is presenting `widget`. */
export function widgetDesignMode(widget: Widget): boolean {
  return readDesign(widget);
}

/** What a designer sketches inside a widget whose rows a row template
 *  fills (`@wren-template`): the template's `rows` (its slot first, then
 *  faded copies, widgets the designer made and disposes), or, with no
 *  template, the `labels` of the widget's own default rows. */
export type DesignRows =
  | { readonly kind: "template"; readonly rows: readonly Widget[] }
  | { readonly kind: "default"; readonly labels: readonly string[] };

/** Internal (the designer): sketches `rows` inside `widget` on an inert
 *  design surface (null: none). Programs never call it. */
export function setWidgetDesignRows(widget: Widget, rows: DesignRows | null): void {
  showDesignRows(widget, rows);
}

/**
 * The base of every widget: its text, children, layout, colours and input events.
 *
 * A widget is made with its own class (`Button.new("OK")`, `Box.new().flow("column")`); these members are every widget's. Setters return the widget, so a tree reads as one chain.
 */
export class Widget extends WidgetNode {
  static {
    setDesign = (widget, value) => {
      widget.#designMode = value;
      widget.designModeChanged(value);
    };
    readDesign = (widget) => widget.#designMode;
    showDesignRows = (widget, rows) => {
      widget.designRowsChanged(rows);
    };
    runEdit = (widget, operation) => {
      for (const handler of widget.#editHandlers.snapshot()) handler(operation);
    };
  }
  #designMode = false;
  /** The editing operations it declared: a list, or (a text widget's own)
   *  a derivation read only when an Edit command asks. */
  #editOperations: Signal<
    { readonly list: readonly EditOperation[] } | { readonly source: () => EditOperation[] }
  > | null = null;
  readonly #editHandlers = new Listeners<(operation: EditOperation) => void>();
  /** The whitespace mode `nowrap(true)` replaced with pre, for `nowrap(false)`. */
  #whitespaceBeforeNowrap: { pre: boolean | undefined; preWrap: boolean } | null = null;
  #pulse: { from: Color; to: Color; durationMs: number; on?: boolean } = {
    from: Color.accent.withOpacity(0.1),
    to: Color.accent.withOpacity(0.4),
    durationMs: 1400,
  };
  #keyframeRest: Pick<PaintState, "transform" | "opacity" | "saturation" | "motion"> | null = null;
  #keyframePose: Required<MotionPose> | null = null;
  #cancelKeyframes: (() => void) | null = null;
  #keyframesRevision = 0;
  #cancelMotion: (() => void) | null = null;
  static readonly #reorderHosts = new Set<Widget>();
  static #reorderMimeSequence = 0;
  static #reorderActive: ReorderActive | null = null;

  #reorderOptions: ReorderableOptions | null = null;
  readonly #itemReorderHandlers = new Listeners<(move: ItemReorder) => void>();
  readonly #itemAdoptHandlers = new Listeners<(move: ItemAdopt) => void>();
  #reorderMime: string | null = null;
  #reorderItemId: string | null = null;
  #reorderRegistered = false;
  #reorderDragWired = false;

  protected constructor(kind: WidgetKind, recipe: PaintRecipe = "plain") {
    super(kind);
    this.own(() => this.#cancelMotion?.());
    this.own(() => this.#cancelKeyframes?.());
    this.paint({ recipe });
    // A recipe that holds absolutely placed parts (a Select's caret, a
    // scroller's overlays) is their containing block, in every renderer.
    if (CONTAINING_RECIPES.has(recipe)) this.relative();
  }

  /** A designer presented the widget on its inert surface, or took it off
   *  (`setWidgetDesignMode`). A widget with live behaviour a designer must
   *  stop (a blinking cursor, input) answers here. */
  protected designModeChanged(_value: boolean): void {}

  /** A designer sketched rows inside the widget (`setWidgetDesignRows`):
   *  a template's rows become its children; a widget with default rows of
   *  its own shows them (ListView, Select). */
  protected designRowsChanged(rows: DesignRows | null): void {
    this.replaceChildren(rows?.kind === "template" ? [...rows.rows] : []);
  }

  /** Authored paint stays separate from the currently presented animation pose. */
  protected override paint(changes: Partial<PaintState>): this {
    if (
      this.#keyframeRest &&
      ["transform", "opacity", "saturation", "motion"].some((key) => key in changes)
    ) {
      const rest = this.#keyframeRest;
      this.#keyframeRest = {
        transform: "transform" in changes ? changes.transform : rest.transform,
        opacity: "opacity" in changes ? changes.opacity : rest.opacity,
        saturation: "saturation" in changes ? changes.saturation : rest.saturation,
        motion: "motion" in changes ? changes.motion : rest.motion,
      };
      super.paint({ ...changes, ...this.#keyframePresentation() });
      return this;
    }
    super.paint(changes);
    return this;
  }

  #authoredTransform(): PaintState["transform"] {
    return this.#keyframeRest ? this.#keyframeRest.transform : this.state.paint.transform;
  }

  #keyframePresentation(): Partial<PaintState> {
    const { transform, opacity, saturation } = requiredValue(
      this.#keyframeRest,
      "widget.ts: expected this.#keyframeRest",
    );
    const pose = requiredValue(this.#keyframePose, "widget.ts: expected this.#keyframePose");
    return {
      motion: undefined,
      transform: {
        ...transform,
        translateX: pose.translateX,
        translateY: pose.translateY,
        scaleX: pose.scaleX,
        scaleY: pose.scaleY,
        rotateDegrees: pose.rotateDegrees,
      },
      opacity: (opacity ?? 1) * pose.opacity,
      saturation:
        saturation === undefined && pose.saturation === 1
          ? undefined
          : (saturation ?? 1) * pose.saturation,
    };
  }

  /** Where the widget is and how big, in pixels, as it was last laid out. */
  rect(): Rect {
    return this.measure();
  }

  /** Puts a widget inside this one, after its other children. */
  child(child: WidgetNode): this {
    return this.append(child);
  }

  /** Puts each widget of a list inside this one, after its other children. */
  addChildren(children: readonly WidgetNode[]): this {
    for (const child of children) this.append(child);
    return this;
  }

  /**
   * Puts each widget of a list inside this one, in order.
   *
   * ```wren
   * import "gui/toolkit" for Box, Text
   * var list = Box.new().flow("column").children([Text.new("one"), Text.new("two")])
   * ```
   */
  children(children: readonly WidgetNode[]): this {
    return this.addChildren(children);
  }

  /**
   * The widget's text: a string, or styled runs
   * (`.text(["Saved ", run("report.txt").bold()])`, sdk/gui/styled-text.ts).
   * Paragraph settings — alignment, line spacing, wrapping — stay on the
   * widget.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Text
   * import "gui/styled-text" for Run
   * import "std/color" for Color
   * var status = Text.new("")
   * status.text = ["Saved ", Run.new("report.txt").bold().underline(), " — ", Run.new("3 warnings").color(Color.warning)]
   * System.print(status.text) //> Saved report.txt — 3 warnings
   * ```
   *
   * @wren-default NAME
   */
  text(value: StyledContent): this {
    const { text, styled } = lowerStyledText(value);
    return this.content({ text, styledText: styled });
  }

  /** The text the widget shows, without its styling ("" when it has none). */
  getText(): string {
    return this.state.content.text ?? "";
  }

  /** `text()` that follows a signal: `bindText(computed(() => [run(n).bold(), " left"]))`. */
  bindText(value: ReadSignal<StyledContent>): this {
    return this.own(effect(() => this.text(value.get())));
  }

  /** The word under a double-click in this widget's text (or any text
   *  inside it), with the pointer's position for a popover. */
  onWordDoubleClick(handler: (sample: WordSample) => void): this {
    return this.onWordEvent((event) => {
      handler({ word: event.word, x: event.x, y: event.y });
      return { type: "consume" };
    });
  }

  /** Handle a click on a link in this widget's content. Without a handler
   *  a styled-text link opens through the desktop's URL handler. */
  onLink(handler: (href: string) => void): this {
    return this.onLinkEvent((event) => {
      handler(event.href);
      return { type: "consume" };
    });
  }

  /**
   * Sets the text shown when the pointer rests on the widget.
   *
   * @wren-design
   */
  tooltip(value: string): this {
    return this.content({ tooltip: value });
  }

  /** The tooltip text ("" for none). */
  getTooltip(): string {
    return this.state.content.tooltip ?? "";
  }

  /** Gives the widget an id the desktop's own scripts and tests can find it by. */
  controlId(value: string): this {
    return this.content({ elementId: value });
  }

  /** The id `controlId` gave the widget ("" for none). */
  getControlId(): string {
    return this.state.content.elementId ?? "";
  }

  /**
   * Marks the widget as taking the keyboard for itself (a game, a terminal): window shortcuts stand down while it has focus.
   *
   * @wren-type value = Bool
   */
  capturesInput(value: boolean | null = true): this {
    return this.semantics({ capturesInput: value ?? undefined });
  }

  /** Whether the widget takes the keyboard for itself (`capturesInput`). */
  isCapturesInput(): boolean | null {
    return this.state.semantics.capturesInput ?? null;
  }

  /** Declare who executes an unmodified Tab / Shift+Tab press while this
   *  control holds focus.
   *
   *  `"traverse"` (the default) is the classic form-control behaviour: shared
   *  focus policy moves focus to the next tab stop. `"input"` says the control
   *  consumes Tab as text input — it indents, dedents, or accepts a completion
   *  — so shared policy does not traverse while it is focused, and the
   *  control's own executor is the only one that acts on the key.
   *
   *  Focus is still never trapped: pressing Escape and then Tab traverses out
   *  of an `"input"` control, and a chord (Ctrl/Alt/Meta + Tab) always
   *  traverses. */
  tabKey(mode: "traverse" | "input" | null): this {
    return this.control({ tabKey: mode ?? undefined });
  }

  /** Who executes an unmodified Tab while the widget has focus, or null where it never said (Tab traverses). */
  getTabKey(): "traverse" | "input" | null {
    return this.state.control.tabKey ?? null;
  }

  /** Declare this widget a sequential focus stop: Tab / Shift+Tab reach it in
   *  document order like any form control. For capability widgets (code and
   *  rich-text editors, terminals) whose focusable native peer lives inside
   *  the renderer — the renderer forwards the focus there and reports it back,
   *  so the widget, not its internals, is the stop. */
  focusStop(): this {
    return this.control({ focusStop: true });
  }

  /**
   * Sets whether a pointer press moves the keyboard focus to the widget
   * (true, the default for a control). With false the press still activates
   * it but the focus stays where it was, as a Mac's buttons take the focus
   * only from the keyboard: a toolbar button acting on the focused editor, a
   * calculator's keys, an on-screen keyboard. Tab still reaches it.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Button
   * var seven = Button.new("7").focusOnPress(false)
   * System.print(seven.focusOnPress) //> false
   * ```
   *
   * @example
   * ```ts
   * import { Button } from "../../sdk/gui/toolkit.ts";
   * // A keypad key: clicking it leaves the focus where the keys go.
   * const seven = new Button("7").focusOnPress(false);
   * ```
   */
  focusOnPress(on: boolean): this {
    if (!on) return this.control({ pressFocus: "keep" });
    // Only undo a "keep": a surface that takes the press focus stays one.
    return this.state.control.pressFocus === "keep"
      ? this.control({ pressFocus: undefined })
      : this;
  }

  /** Whether a pointer press moves the focus to the widget (`focusOnPress`). */
  isFocusOnPress(): boolean {
    return this.state.control.pressFocus !== "keep";
  }

  /**
   * Makes the widget a focus stop that takes the focus when pressed (a
   * primary press on it or on anything inside it that has no focus of its
   * own). For a leaf editing surface drawn on a canvas, which nothing native
   * focuses: once it has the focus, the Edit commands it declares with
   * `editOperations` and its keys reach it. A container that only answers
   * Edit commands for what is focused inside it does not call this.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Box
   * // A drawing: pressing it focuses it, so ⌘A reaches it.
   * var drawing = Box.new().takeFocusOnPress().editOperations(["select-all"])
   * System.print(drawing.getEditOperations()[0]) //> select-all
   * ```
   *
   * @example
   * ```ts
   * import { VectorCanvas } from "../../sdk/gui/toolkit.ts";
   * // A drawing: pressing it focuses it, so ⌘A reaches it.
   * const drawing = new VectorCanvas().takeFocusOnPress().editOperations(["select-all"]);
   * drawing.onEditCommand((operation) => console.log(operation));
   * ```
   */
  takeFocusOnPress(): this {
    this.control({ focusStop: true, pressFocus: "take" });
    if (widgetKernel(this).state.semantics.focusable === undefined)
      this.semantics({ focusable: true });
    return this;
  }

  /**
   * Sets the standard editing commands (Undo, Redo, Cut, Copy, Paste, Select
   * All) this widget performs now. Every app window has those commands: each
   * goes to the focused widget, or the nearest widget around it, that
   * declares it, and runs its `onEditCommand` handlers; with none it is
   * greyed out. Text fields and editors declare their own. Declaring them
   * only routes the commands; it does not make the widget focusable. A leaf
   * surface with no native focus (a drawing) also calls `takeFocusOnPress`.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Box
   * // A drawing surface: a plain Box takes no focus, so it opts in to
   * // being focused by a press; editOperations alone only routes.
   * var canvas = Box.new().takeFocusOnPress().editOperations(["copy", "select-all"])
   * canvas.onEditCommand {|e| System.print(e.operation) }
   * System.print(canvas.getEditOperations().count) //> 2
   * ```
   *
   * @example
   * ```ts
   * import { Box } from "../../sdk/gui/toolkit.ts";
   * // A panel answers Select All for whatever inside it has the focus; it
   * // routes the command and does not become a Tab stop itself.
   * const panel = new Box().editOperations(["select-all"]);
   * panel.onEditCommand((operation) => console.log(operation));
   * ```
   */
  editOperations(operations: readonly EditOperation[]): this {
    const current = this.#editOperations;
    if (!current) {
      this.#editOperations = signal({ list: operations.slice() });
      return this;
    }
    const before = untrack(() => current.get());
    if (
      !("list" in before) ||
      before.list.length !== operations.length ||
      before.list.some((operation, index) => operation !== operations[index])
    )
      current.set({ list: operations.slice() });
    return this;
  }

  /** The standard editing commands this widget performs now (a reactive read). */
  getEditOperations(): EditOperation[] {
    this.#editOperations ??= signal({ list: [] });
    const declared = this.#editOperations.get();
    return "list" in declared ? declared.list.slice() : declared.source().slice();
  }

  /** Names the keys (`KeyboardEvent.key` values) this widget's key handler
   *  acts on itself while it, or something inside it, has the focus. A
   *  widget with a key handler otherwise claims every key, and a plain-key
   *  command (Viewer's `+`) then steps aside for it; naming its keys lets the
   *  others through. An empty list claims none. */
  protected localKeys(keys: readonly string[]): this {
    widgetKernel(this).interactions({ localKeys: keys });
    return this;
  }

  /** Derives the editing operations from the widget's own state (a text
   *  widget's selection and history): `source` runs only when an Edit
   *  command asks, inside its reactive read, so the signals it reads keep
   *  the answer current. `editOperations` replaces it with a fixed list. */
  protected deriveEditOperations(source: () => EditOperation[]): this {
    if (this.#editOperations) this.#editOperations.set({ source });
    else this.#editOperations = signal({ source });
    return this;
  }

  /** Follows a signal with the standard editing commands this widget performs. */
  bindEditOperations(value: ReadSignal<readonly EditOperation[]>): this {
    return this.own(effect(() => this.editOperations(value.get())));
  }

  /** A standard editing command (Undo, Copy…) went to this widget: the operation to perform. */
  onEditCommand(handler: (operation: EditOperation) => void): this {
    this.#editHandlers.add(handler);
    return this;
  }

  /** Follows a signal with the widget's tooltip. */
  bindTooltip(value: ReadSignal<string>): this {
    return this.own(effect(() => this.tooltip(value.get())));
  }

  /** The name given with `ariaLabel`; it beats the one the widget works out from itself. */
  #explicitName = "";
  /** The name the widget works out from its own caption, title or kind. */
  #implicitName: string | undefined;

  /**
   * Sets the name a screen reader says for the widget, whatever its own text
   * or title (empty: back to the name the widget works out for itself).
   *
   * @wren-design label=Accessible_Name
   * @wren-default auto
   */
  ariaLabel(value: string): this {
    this.#explicitName = value;
    return super.semantics({ label: value || this.#implicitName });
  }

  /** The name a screen reader says for the widget: the one given, else its own, or "" when it has none. */
  getAriaLabel(): string {
    return this.state.semantics.label ?? "";
  }

  /** Follows a signal with the name a screen reader says for the widget. */
  bindAriaLabel(value: ReadSignal<string>): this {
    return this.own(effect(() => this.ariaLabel(value.get())));
  }

  /**
   * A widget names itself through `semantics({ label })`: that is its own name,
   * and a name given with `ariaLabel` is kept over it.
   */
  protected override semantics(changes: Partial<SemanticsState>): this {
    if (!("label" in changes)) return super.semantics(changes);
    this.#implicitName = changes.label;
    return super.semantics({ ...changes, label: this.#explicitName || changes.label });
  }

  /**
   * What the widget is to a screen reader ("list", "link", "grid",
   * "checkbox"…) when its kind does not already say: a Box laid out as a list.
   */
  role(role: WidgetRole | null): this {
    return this.semantics({ role: role ?? undefined });
  }

  /** What the widget is to a screen reader, or null where its kind says. */
  getRole(): WidgetRole | null {
    return this.state.semantics.role ?? null;
  }

  /**
   * Hides the widget from screen readers (it still shows).
   *
   * @wren-type value = Bool
   */
  ariaHidden(value: boolean | null = true): this {
    return this.semantics({ hidden: value ?? undefined });
  }

  /** Whether the widget is hidden from screen readers (`ariaHidden`). */
  isAriaHidden(): boolean | null {
    return this.state.semantics.hidden ?? null;
  }

  /** Secondary explainer text under a dialog's primary message. */
  dialogNote(): this {
    return this.mT(8).size(em(0.85)).paintForeground(foregroundColor(0.6)).maxW(340);
  }

  /** Tells screen readers the widget is a toolbar. */
  toolbarRegion(): this {
    return this.semantics({ role: "toolbar" });
  }

  /** Tells screen readers the widget is a search area. */
  searchRegion(): this {
    return this.semantics({ role: "search" });
  }

  /** Tells screen readers the widget is a status line whose changes they announce. */
  statusRegion(): this {
    return this.semantics({ role: "status" });
  }

  /** Tells screen readers the widget is a dialog. */
  dialogRegion(): this {
    return this.semantics({ role: "dialog" });
  }

  /** Tells screen readers the widget groups radio buttons (one may be chosen). */
  radioGroup(): this {
    return this.semantics({ role: "radiogroup" });
  }

  /** Tells screen readers the widget is a radio button. */
  radioControl(): this {
    return this.semantics({ role: "radio" });
  }

  /** Tells screen readers the widget is checked (a toggle drawn by hand). */
  checkedState(on: boolean | null): this {
    return this.semantics({ checked: on ?? undefined });
  }

  /** Whether screen readers hear the widget as checked, or null where it is not a toggle. */
  isCheckedState(): boolean | null {
    return this.state.semantics.checked ?? null;
  }

  /** Follows a signal with whether screen readers hear the widget as checked. */
  bindCheckedState(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.checkedState(value.get())));
  }

  /** Lays the widget's children out left to right, centred vertically. */
  flexRow(): this {
    return this.layout({ mode: "row", align: "center" });
  }

  /** Lays the children out left to right, centred vertically, with the widget itself flowing inline like text. */
  inlineFlex(): this {
    return this.layout({ mode: "row", align: "center", inline: true });
  }

  /** Lays the widget's children out top to bottom. */
  flexCol(): this {
    return this.layout({ mode: "column" });
  }

  /** Lays the children out top to bottom as blocks (no flex). */
  block(): this {
    return this.layout({ mode: "block" });
  }

  /** Like `block`, but the widget flows inline like text. */
  inlineBlock(): this {
    return this.layout({ mode: "block", inline: true });
  }

  /**
   * Lays the children out top to bottom as a document: a child given
   * `floatSide` sits against that side, the text of the children after it
   * wraps beside it and runs the full width below it, and any other child
   * beside it is narrowed to the room left. The box's height includes its
   * floats. Give each gap between children one margin (a renderer may not
   * collapse two).
   */
  textFlow(): this {
    return this.layout({ mode: "flow" });
  }

  /** In a `textFlow()` container: sit against this side, out of the flow, with
   *  the text after it wrapping beside it; null puts it back in the flow. */
  floatSide(side: "left" | "right" | null): this {
    return this.layout({ float: side ?? undefined });
  }

  /** The side the widget floats against in a `textFlow()` container, or null in the flow. */
  getFloatSide(): "left" | "right" | null {
    return this.state.layout.float ?? null;
  }

  /** In a `textFlow()` container: start below the earlier floats on these
   *  sides; null clears nothing. A float that clears its own side stacks
   *  under the float before it instead of beside it. */
  clearFloats(side: "left" | "right" | "both" | null): this {
    return this.layout({ clear: side ?? undefined });
  }

  /** The sides whose earlier floats the widget starts below, or null for none. */
  getClearFloats(): "left" | "right" | "both" | null {
    return this.state.layout.clear ?? null;
  }

  /**
   * Sets how the children line up across the row or column: "start", "center", "end", "stretch" or "baseline".
   */
  items(value: "start" | "center" | "end" | "stretch" | "baseline"): this {
    return this.layout({ align: value });
  }

  /** How the children line up across the row or column ("stretch" where none was set). */
  getItems(): "start" | "center" | "end" | "stretch" | "baseline" {
    return this.state.layout.align ?? "stretch";
  }

  /** Sets how this widget lines up across its parent's row or column, overriding the parent's `items`. */
  alignSelf(value: "auto" | "start" | "center" | "end" | "stretch" | "baseline" | null): this {
    return this.layout({ alignSelf: value ?? undefined });
  }

  /** How this widget lines up across its parent's row or column, or null where the parent's `items` decides. */
  getAlignSelf(): "auto" | "start" | "center" | "end" | "stretch" | "baseline" | null {
    return this.state.layout.alignSelf ?? null;
  }

  /**
   * Sets how the children share the space along the row or column: "start", "center", "end", "between" or "around".
   */
  justify(value: "start" | "center" | "end" | "between" | "around"): this {
    return this.layout({ justify: value });
  }

  /** How the children share the space along the row or column ("start" where none was set). */
  getJustify(): "start" | "center" | "end" | "between" | "around" {
    return this.state.layout.justify ?? "start";
  }

  /** How wrapped rows (or grid tracks) share the cross-axis space: "start", "center", "end", "stretch", "between" or "around". */
  alignContent(value: "start" | "center" | "end" | "stretch" | "between" | "around" | null): this {
    return this.layout({ contentAlign: value ?? undefined });
  }

  /** How wrapped rows share the cross-axis space, or null where none was set. */
  getAlignContent(): "start" | "center" | "end" | "stretch" | "between" | "around" | null {
    return this.state.layout.contentAlign ?? null;
  }

  /** Makes the widget fill its parent's width and height. */
  fill(): this {
    return this.layout({ width: fillLength(), height: fillLength() });
  }

  /** How wide this widget is, Figma-style: `Sizing.fixed(120)`, `"hug"`
   *  (its content's width) or `"fill"` (its container's space — a share of
   *  the free space along a row, stretched across a column, between its
   *  left/right offsets when positioned). The value is resolved against the
   *  container again whenever either changes (sdk/gui/sizing.ts). */
  widthSizing(value: AxisSizing | "hug" | "fill"): this {
    return this.#resizeAnchored("x", () => this.sizing({ width: axisSizing(value) }));
  }

  /** How tall this widget is — see `widthSizing`. */
  heightSizing(value: AxisSizing | "hug" | "fill"): this {
    return this.#resizeAnchored("y", () => this.sizing({ height: axisSizing(value) }));
  }

  /** How the width is decided (`widthSizing`, `width`), or null where it never was. */
  getWidthSizing(): AxisSizing | null {
    return this.sizingValue?.width ?? null;
  }

  /** How the height is decided (`heightSizing`, `height`), or null where it never was. */
  getHeightSizing(): AxisSizing | null {
    return this.sizingValue?.height ?? null;
  }

  /**
   * Places a positioned widget in its frame and keeps it there as the frame
   * changes size: at `x`, `y`, `width` × `height` when the frame is
   * `frameWidth` × `frameHeight`, keeping its distance to the frame's left
   * or right edge (`horizontal`: "start" or "end") or its place relative to
   * the middle ("center"), and the same down. An axis whose sizing is Fill
   * keeps both distances: it stretches, never past its Fill min or max.
   * The layout does the following, in the same pass that resizes the frame;
   * nothing re-places the widget. Moving or resizing it later (`left`,
   * `width`, …) places it again from where it is, against the frame as it
   * is then; `right`, `bottom` or `inset` stop the anchoring.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Box, Button
   * var form = Box.new().width(300).height(200)
   * var ok = Button.new("OK").width(80).height(24)
   * form.child(ok)
   * ok.anchored({"x": 210, "y": 166, "width": 80, "height": 24, "frameWidth": 300, "frameHeight": 200, "horizontal": "end", "vertical": "end"})
   * form.width(400)
   * System.print(ok.left) //> 310
   * ```
   */
  anchored(placement: AnchoredPlacement): this {
    this.layout({ position: "absolute" });
    return this.anchoring(placement);
  }

  /** Change an anchored axis's sizing or size from where the widget is
   *  now, against the frame as it is now. */
  #resizeAnchored(axis: AnchorAxis, change: () => this, size?: number): this {
    if (!this.anchoringValue) return change();
    const rebased = this.#rebased(axis, size === undefined ? {} : { size });
    change();
    return this.anchoring(rebased);
  }

  /** The anchoring, given again from where the widget is now on `axis`
   *  (with `changes` applied) against its frame as it is now. */
  #rebased(
    axis: AnchorAxis,
    changes: { readonly start?: number; readonly size?: number },
  ): AnchoredPlacement {
    const placement = requiredValue(this.anchoringValue, "widget.ts: expected this.anchoringValue");
    const box = requiredValue(this.anchoredBox(), "widget.ts: expected this.anchoredBox()");
    const current =
      axis === "x" ? { start: box.x, size: box.width } : { start: box.y, size: box.height };
    const value = rebaseAxis(
      placementAxis(placement, axis),
      this.anchorFrameNow(axis),
      current,
      changes,
    );
    return withPlacementAxis(placement, axis, value);
  }

  /** Follows a signal with how the width is decided. */
  bindWidthSizing(value: ReadSignal<AxisSizing | "hug" | "fill">): this {
    return this.own(effect(() => this.widthSizing(value.get())));
  }

  /** Follows a signal with how the height is decided. */
  bindHeightSizing(value: ReadSignal<AxisSizing | "hug" | "fill">): this {
    return this.own(effect(() => this.heightSizing(value.get())));
  }

  /**
   * Lets the widget grow to take a share of its row's or column's free space (2 takes twice what 1 takes).
   */
  grow(value = 1): this {
    return this.layout({ grow: value, shrink: 1, basis: px(0) });
  }

  /** Grows into free space from its content's size (flex-basis auto), and may shrink. */
  growAuto(value = 1): this {
    return this.layout({ grow: value, shrink: 1, basis: autoLength() });
  }

  /**
   * Lets the widget shrink when its row or column is too small (0: never).
   *
   * @wren-type value = Num
   */
  shrink(value: number | null = 1): this {
    return this.layout({ shrink: value ?? undefined });
  }

  /** How much the widget shrinks when its row or column is too small, or null where none was set. */
  getShrink(): number | null {
    return this.state.layout.shrink ?? null;
  }

  /** Keeps the widget at its own size: it neither grows nor shrinks. */
  flexNone(): this {
    return this.layout({ grow: 0, shrink: 0, basis: autoLength() });
  }

  /** What happens to content that does not fit, both ways: "visible", "hidden", "auto" (scrolls when needed) or "scroll". */
  overflow(value: "visible" | "hidden" | "auto" | "scroll" | null): this {
    return this.layout({ overflowX: value ?? undefined, overflowY: value ?? undefined });
  }

  /** What happens to content that does not fit (the vertical setting, where the two differ), or null where none was set. */
  getOverflow(): "visible" | "hidden" | "auto" | "scroll" | null {
    return this.state.layout.overflowY ?? this.state.layout.overflowX ?? null;
  }

  /** What happens to content taller than the widget: "visible", "hidden", "auto" or "scroll". */
  overflowY(value: "visible" | "hidden" | "auto" | "scroll" | null): this {
    return this.layout({ overflowY: value ?? undefined });
  }

  /** What happens to content taller than the widget, or null where none was set. */
  getOverflowY(): "visible" | "hidden" | "auto" | "scroll" | null {
    return this.state.layout.overflowY ?? null;
  }

  /** CSS-compatible shorthand kept at the semantic API boundary for existing
   * fluent app code. The renderer still receives closed layout values. */
  flex(value: string): this {
    const match = /^(\S+)\s+(\S+)\s+(.+)$/.exec(value.trim());
    if (!match) {
      throw new Error(`unsupported retained flex shorthand: ${value}`);
    }
    const grow = Number(match[1]);
    const shrink = Number(match[2]);
    if (!Number.isFinite(grow) || !Number.isFinite(shrink)) {
      throw new Error(`unsupported retained flex shorthand: ${value}`);
    }
    const basis = match[3];
    if (basis === undefined) throw new Error(`unsupported retained flex shorthand: ${value}`);
    return this.layout({ grow, shrink, basis: length(basis) });
  }

  /** Positions the widget where it flows, and makes it the frame its absolutely placed children use. */
  relative(): this {
    return this.layout({ position: "relative" });
  }

  /** Places the widget against the screen, out of the flow (`left`/`top`/`right`/`bottom`). */
  fixed(): this {
    return this.layout({ position: "fixed" });
  }

  /** Counts padding and border inside the widget's width and height. */
  boxBorder(): this {
    return this.layout({ boxSizing: "border-box" });
  }

  /** Counts only the content in the widget's width and height (padding and border add to it). */
  boxContent(): this {
    return this.layout({ boxSizing: "content-box" });
  }

  /** Places the widget against its nearest positioned ancestor, out of the flow (`left`/`top`/`right`/`bottom`). */
  absolute(): this {
    return this.layout({ position: "absolute" });
  }

  /**
   * Puts all four edges this far in from the frame a placed widget uses (0: fills it).
   *
   * @wren-type value = Num
   */
  inset(value: number | null = 0): this {
    if (this.anchoringValue) this.anchoring(null);
    return this.layout({ inset: value === null ? undefined : insets(value) });
  }

  /** How far in the edges are from the frame (the top edge's, where they differ), or null where none was set. */
  getInset(): number | null {
    return this.state.layout.inset?.top ?? null;
  }

  /** Sets the top offset (which places a positioned widget): pixels, or a Length. */
  top(value: LengthValue): this {
    return this.#offset("y", "top", value);
  }

  /** How far a placed widget's right edge is from its frame's. */
  right(value: LengthValue | null): this {
    if (this.anchoringValue) this.anchoring(null);
    return this.layout({ right: optionalLength(value) });
  }

  /** How far a placed widget's right edge is from its frame's, or null where none was set. */
  getRight(): Length | null {
    return this.state.layout.right ?? null;
  }

  /** How far a placed widget's bottom edge is from its frame's. */
  bottom(value: LengthValue | null): this {
    if (this.anchoringValue) this.anchoring(null);
    return this.layout({ bottom: optionalLength(value) });
  }

  /** How far a placed widget's bottom edge is from its frame's, or null where none was set. */
  getBottom(): Length | null {
    return this.state.layout.bottom ?? null;
  }

  /** Sets the left offset (which places a positioned widget): pixels, or a Length. */
  left(value: LengthValue): this {
    return this.#offset("x", "left", value);
  }

  /** A start offset: an anchored widget moves there (keeping its anchors);
   *  anything but pixels stops the anchoring. */
  #offset(axis: AnchorAxis, side: "left" | "top", value: LengthValue): this {
    if (this.anchoringValue) {
      if (typeof value === "number") return this.anchoring(this.#rebased(axis, { start: value }));
      this.anchoring(null);
    }
    return this.layout({ [side]: length(value) });
  }

  /** Sets the width: a number of pixels, or a Length. */
  w(value: LengthValue | null): this {
    return this.layout({ width: optionalLength(value) });
  }

  /** The width `w` set, or null where none was set. */
  getW(): Length | null {
    return this.state.layout.width ?? null;
  }

  /** Follows a signal with the width. */
  bindWidth(value: ReadSignal<LengthValue>): this {
    return this.own(effect(() => this.w(value.get())));
  }

  /** Makes the widget as wide as its container. */
  wFull(): this {
    return this.layout({ width: fillLength() });
  }

  /** Makes the widget as tall as its container. */
  hFull(): this {
    return this.layout({ height: fillLength() });
  }

  /** Sets the height: a number of pixels, or a Length. */
  h(value: LengthValue | null): this {
    return this.layout({ height: optionalLength(value) });
  }

  /** The height `h` set, or null where none was set. */
  getH(): Length | null {
    return this.state.layout.height ?? null;
  }

  /**
   * Places the widget at x, y in its container — its left and top offsets,
   * which place a positioned (absolute) widget — and, given a width or
   * height, makes that axis Fixed at it.
   */
  move(x: number, y: number, width?: number, height?: number): this {
    this.left(x).top(y);
    if (width !== undefined) this.width(width);
    if (height !== undefined) this.height(height);
    return this;
  }

  /** Makes the width Fixed at this many pixels (keeping its min and max). */
  width(value: number): this {
    const sizing = fixedAt(this.sizingValue?.width, value);
    return this.#resizeAnchored("x", () => this.sizing({ width: sizing }), value);
  }

  /** Makes the height Fixed at this many pixels (keeping its min and max). */
  height(value: number): this {
    const sizing = fixedAt(this.sizingValue?.height, value);
    return this.#resizeAnchored("y", () => this.sizing({ height: sizing }), value);
  }

  /** The left offset, in pixels: where an anchored widget is in its frame now, else the left offset it was given (0 when it has none). */
  getLeft(): number {
    const box = this.anchoredBox();
    return box ? Math.round(box.x) : pixels(this.state.layout.left);
  }

  /** The top offset, in pixels: where an anchored widget is in its frame now, else the top offset it was given (0 when it has none). */
  getTop(): number {
    const box = this.anchoredBox();
    return box ? Math.round(box.y) : pixels(this.state.layout.top);
  }

  /** The width, in pixels: a Fixed width, an anchored one stretched with its frame, else as laid out on screen (0 until it is). */
  getWidth(): number {
    const fixed = this.sizingValue?.width;
    if (fixed?.mode === "fixed") return fixed.size;
    const box = this.anchoredBox();
    if (box && fixed?.mode === "fill") return Math.round(box.width);
    return this.#laidOut("width");
  }

  /** The height, in pixels: a Fixed height, an anchored one stretched with its frame, else as laid out on screen (0 until it is). */
  getHeight(): number {
    const fixed = this.sizingValue?.height;
    if (fixed?.mode === "fixed") return fixed.size;
    const box = this.anchoredBox();
    if (box && fixed?.mode === "fill") return Math.round(box.height);
    return this.#laidOut("height");
  }

  #laidOut(axis: "width" | "height"): number {
    if (this.lifecycle !== "mounted") return pixels(this.state.layout[axis]);
    return Math.round(this.measureLayout()[axis]);
  }

  /** Paints the widget in front of every other widget in its container. */
  bringToFront(): this {
    const zs = this.#siblingZs();
    return this.z(Math.max(0, ...zs) + 1);
  }

  /**
   * Paints the widget behind every other widget in its container. (Its
   * container should be a stacking context — `z(0)` — so the widget stays
   * in front of the container's own background.)
   */
  sendToBack(): this {
    const zs = this.#siblingZs();
    return this.z(Math.min(0, ...zs) - 1);
  }

  #siblingZs(): number[] {
    return (this.parent?.childNodes ?? [])
      .filter((node) => node !== this)
      .map((node) => widgetKernel(node).state.layout.zIndex ?? 0);
  }

  /** How the widget lays out its children: "block", "flex", "inline-flex", "grid", "none" (hidden) or "" (its default). */
  display(value: "" | "none" | "block" | "flex" | "inline-flex" | "grid"): this {
    if (value === "none") return this.hidden();
    this.hidden(false);
    const mode = this.state.layout.mode;
    if (value === "block") return mode === "block" ? this : this.block();
    if (value === "flex") {
      return mode === "row" || mode === "column" ? this : this.flexRow();
    }
    if (value === "inline-flex") {
      return mode === "row" || mode === "column"
        ? this.layout({ inline: true })
        : this.inlineFlex();
    }
    if (value === "grid") return this.layout({ mode: "grid" });
    return this;
  }

  /** Sets the smallest width the widget may have. */
  minW(value: LengthValue | null): this {
    return this.layout({ minWidth: optionalLength(value) });
  }

  /** The smallest width the widget may have, or null where none was set. */
  getMinW(): Length | null {
    return this.state.layout.minWidth ?? null;
  }

  /** Sets the smallest height the widget may have. */
  minH(value: LengthValue | null): this {
    return this.layout({ minHeight: optionalLength(value) });
  }

  /** The smallest height the widget may have, or null where none was set. */
  getMinH(): Length | null {
    return this.state.layout.minHeight ?? null;
  }

  /** Sets the largest width the widget may have. */
  maxW(value: LengthValue | null): this {
    return this.layout({ maxWidth: optionalLength(value) });
  }

  /** The largest width the widget may have, or null where none was set. */
  getMaxW(): Length | null {
    return this.state.layout.maxWidth ?? null;
  }

  /** Sets the largest height the widget may have. */
  maxH(value: LengthValue | null): this {
    return this.layout({ maxHeight: optionalLength(value) });
  }

  /** The largest height the widget may have, or null where none was set. */
  getMaxH(): Length | null {
    return this.state.layout.maxHeight ?? null;
  }

  /**
   * Sets the space between the children, in pixels.
   */
  gap(value: number): this {
    return this.layout({ gap: value });
  }

  /** The space between the children, in pixels. */
  getGap(): number {
    return this.state.layout.gap ?? 0;
  }

  /** The space between rows and between columns of children, in pixels. */
  gaps(row: number, column: number): this {
    return this.layout({ rowGap: row, columnGap: column });
  }

  /** Sets the padding on all four sides, in pixels. */
  p(value: number): this {
    return this.layout({ padding: insets(value) });
  }

  /**
   * Sets the space inside the widget's edges: a number for every side, or
   * Insets for each side on its own.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Box
   * import "std/insets" for Insets
   * var box = Box.new().padding(Insets.parse("12 14"))
   * System.print(box.getPadding()) //> 12 14
   * ```
   *
   * @wren-default auto
   */
  padding(value: number | StdInsets): this {
    if (typeof value === "number") return this.p(value);
    return this.layout({
      padding: undefined,
      paddingTop: value.top,
      paddingRight: value.right,
      paddingBottom: value.bottom,
      paddingLeft: value.left,
    });
  }

  /** Follows a signal with the space inside the widget's edges (see `padding`). */
  bindPadding(value: ReadSignal<number | StdInsets>): this {
    return this.own(effect(() => this.padding(value.get())));
  }

  /** The space inside each edge, in pixels: what each side was given, else the widget's own default. */
  getPadding(): StdInsets {
    const { layout } = this.state;
    const own = recipeDefaults(this.state.paint.recipe)?.layout.padding;
    return new StdInsets(
      layout.paddingTop ?? layout.padding?.top ?? own?.top ?? 0,
      layout.paddingRight ?? layout.padding?.right ?? own?.right ?? 0,
      layout.paddingBottom ?? layout.padding?.bottom ?? own?.bottom ?? 0,
      layout.paddingLeft ?? layout.padding?.left ?? own?.left ?? 0,
    );
  }

  /** Sets the padding on the left and right, in pixels. */
  padX(value: number): this {
    return this.layout({ paddingLeft: value, paddingRight: value });
  }

  /** The padding left and right, in pixels (the left side's, where the sides differ). */
  getPadX(): number {
    const { layout } = this.state;
    return (
      layout.paddingLeft ??
      layout.padding?.left ??
      recipeDefaults(this.state.paint.recipe)?.layout.padding?.left ??
      0
    );
  }

  /** Sets the padding on the top and bottom, in pixels. */
  padY(value: number): this {
    return this.layout({ paddingTop: value, paddingBottom: value });
  }

  /** The padding above and below, in pixels (the top side's, where the sides differ). */
  getPadY(): number {
    const { layout } = this.state;
    return (
      layout.paddingTop ??
      layout.padding?.top ??
      recipeDefaults(this.state.paint.recipe)?.layout.padding?.top ??
      0
    );
  }

  /** The padding above the content, in pixels. */
  padT(value: number | null): this {
    return this.layout({ paddingTop: value ?? undefined });
  }

  /** The padding above the content this side alone was given, in pixels, or null where the widget's padding decides. */
  getPadT(): number | null {
    return this.state.layout.paddingTop ?? null;
  }

  /**
   * The padding above the content plus the screen's top safe area (a phone's notch).
   *
   * @wren-type value = Num
   */
  padTSafeArea(value: number | null = 0): this {
    return this.layout({ paddingTopSafeArea: value ?? undefined });
  }

  /** The padding added to the top safe area, or null where the safe area is not padded. */
  getPadTSafeArea(): number | null {
    return this.state.layout.paddingTopSafeArea ?? null;
  }

  /** The padding below the content, in pixels. */
  padB(value: number | null): this {
    return this.layout({ paddingBottom: value ?? undefined });
  }

  /** The padding below the content this side alone was given, in pixels, or null where the widget's padding decides. */
  getPadB(): number | null {
    return this.state.layout.paddingBottom ?? null;
  }

  /** The padding below the content plus the screen's bottom safe area. */
  padBSafeArea(value: number | null): this {
    return this.layout({ paddingBottomSafeArea: value ?? undefined });
  }

  /** The padding added to the bottom safe area, or null where the safe area is not padded. */
  getPadBSafeArea(): number | null {
    return this.state.layout.paddingBottomSafeArea ?? null;
  }

  /** The padding left of the content, in pixels. */
  padL(value: number | null): this {
    return this.layout({ paddingLeft: value ?? undefined });
  }

  /** The padding left of the content this side alone was given, in pixels, or null where the widget's padding decides. */
  getPadL(): number | null {
    return this.state.layout.paddingLeft ?? null;
  }

  /** The padding right of the content, in pixels. */
  padR(value: number | null): this {
    return this.layout({ paddingRight: value ?? undefined });
  }

  /** The padding right of the content this side alone was given, in pixels, or null where the widget's padding decides. */
  getPadR(): number | null {
    return this.state.layout.paddingRight ?? null;
  }

  /** Sets the margin on all four sides, in pixels. */
  m(value: number): this {
    return this.layout({ margin: insets(value) });
  }

  /**
   * Sets the space outside the widget's edges: a number for every side,
   * Insets for each side on its own, or null for none.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Box
   * import "std/insets" for Insets
   * var box = Box.new().margin(Insets.parse("6 10"))
   * System.print(box.getMargin()) //> 6 10
   * ```
   *
   * @wren-design
   * @wren-default "0"
   */
  margin(value: number | StdInsets | null): this {
    if (value === null) return this.layout({ margin: undefined });
    if (typeof value === "number") return this.m(value);
    if (value.equals(StdInsets.all(0))) return this.layout({ margin: undefined });
    return this.#marginSides({
      top: value.top,
      right: value.right,
      bottom: value.bottom,
      left: value.left,
    });
  }

  /** The space outside each edge, in pixels (0 on a side given none). */
  getMargin(): StdInsets {
    const margin = this.state.layout.margin;
    return new StdInsets(
      margin?.top ?? 0,
      margin?.right ?? 0,
      margin?.bottom ?? 0,
      margin?.left ?? 0,
    );
  }

  /** Sets the margin on the left and right, in pixels. */
  marginX(value: number | null): this {
    return this.#marginSides({ left: value, right: value });
  }

  /** The margin left and right, in pixels (the left side's), or null where no margin was set. */
  getMarginX(): number | null {
    return this.state.layout.margin?.left ?? null;
  }

  /** Sets the margin on the top and bottom, in pixels. */
  marginY(value: number | null): this {
    return this.#marginSides({ top: value, bottom: value });
  }

  /** The margin above and below, in pixels (the top side's), or null where no margin was set. */
  getMarginY(): number | null {
    return this.state.layout.margin?.top ?? null;
  }

  /** The margin above the widget, in pixels. */
  mT(value: number | null): this {
    return this.#marginSides({ top: value });
  }

  /** The margin above the widget, in pixels, or null where no margin was set. */
  getMT(): number | null {
    return this.state.layout.margin?.top ?? null;
  }

  /** The margin right of the widget (pixels, or a length). */
  mR(value: LengthValue | null): this {
    if (value !== null && typeof value !== "number")
      return this.layout({ marginRight: length(value) });
    return this.#marginSides({ right: value }, { marginRight: undefined });
  }

  /** The margin right of the widget (a pixel length where it was given in pixels), or null where none was set. */
  getMR(): Length | null {
    const { marginRight, margin } = this.state.layout;
    return marginRight ?? (margin === undefined ? null : px(margin.right));
  }

  /** The margin left of the widget (pixels, or a length). */
  mL(value: LengthValue | null): this {
    if (value !== null && typeof value !== "number")
      return this.layout({ marginLeft: length(value) });
    return this.#marginSides({ left: value }, { marginLeft: undefined });
  }

  /** The margin left of the widget (a pixel length where it was given in pixels), or null where none was set. */
  getML(): Length | null {
    const { marginLeft, margin } = this.state.layout;
    return marginLeft ?? (margin === undefined ? null : px(margin.left));
  }

  /** The margin below the widget, in pixels. */
  mB(value: number | null): this {
    return this.#marginSides({ bottom: value });
  }

  /** The margin below the widget, in pixels, or null where no margin was set. */
  getMB(): number | null {
    return this.state.layout.margin?.bottom ?? null;
  }

  /** Sets some sides of the margin (null: 0); a margin left at 0 on every
   *  side is no margin at all, so the widget's own (its look's) shows again. */
  #marginSides(
    sides: Partial<Record<"top" | "right" | "bottom" | "left", number | null>>,
    also: Partial<LayoutState> = {},
  ): this {
    const next = { ...(this.state.layout.margin ?? insets(0)) };
    for (const [side, value] of Object.entries(sides) as [keyof typeof next, number | null][])
      next[side] = value ?? 0;
    const none =
      Object.values(sides).every((value) => value === null) &&
      next.top === 0 &&
      next.right === 0 &&
      next.bottom === 0 &&
      next.left === 0;
    return this.layout({ margin: none ? undefined : next, ...also });
  }

  /** Lets a row's children wrap onto more lines when they do not fit. */
  wrap(): this {
    return this.layout({ wrap: true });
  }

  /** Lays the children out in a grid of this many equal columns. */
  gridCols(value: number): this {
    return this.layout({
      mode: "grid",
      columns: value,
      columnTracks: undefined,
      columnSubgrid: undefined,
      autoColumnsMin: undefined,
      autoFillColumnWidth: undefined,
    });
  }

  /** Lays the children out in a grid of as many columns as fit, each at least this wide. */
  gridAutoColumns(minWidth: number): this {
    return this.layout({
      mode: "grid",
      columns: undefined,
      columnTracks: undefined,
      columnSubgrid: undefined,
      autoColumnsMin: minWidth,
      autoFillColumnWidth: undefined,
    });
  }

  /** Lays the children out in a grid of as many fixed-width columns as fit. */
  gridAutoFill(columnWidth: number): this {
    return this.layout({
      mode: "grid",
      columns: undefined,
      columnTracks: undefined,
      columnSubgrid: undefined,
      autoColumnsMin: undefined,
      autoFillColumnWidth: columnWidth,
    });
  }

  /** Lays the children out in a grid with these column widths (`fr(1)`, `px(80)`…). */
  gridTracks(tracks: readonly Length[]): this {
    return this.layout({
      mode: "grid",
      columns: undefined,
      columnTracks: [...tracks],
      columnSubgrid: undefined,
      autoColumnsMin: undefined,
      autoFillColumnWidth: undefined,
    });
  }

  /** Lines the children up on the parent grid's columns. */
  subgridColumns(): this {
    return this.layout({
      mode: "grid",
      columns: undefined,
      columnTracks: undefined,
      columnSubgrid: true,
      autoColumnsMin: undefined,
      autoFillColumnWidth: undefined,
    });
  }

  /** Follows a signal with the grid's column widths. */
  bindGridTracks(tracks: ReadSignal<readonly Length[]>): this {
    return this.own(effect(() => this.gridTracks(tracks.get())));
  }

  /** The grid's row heights (`px(24)`, `fr(1)`…); none puts automatic rows back. */
  gridRows(tracks: readonly Length[]): this {
    if (tracks.length) return this.layout({ mode: "grid", rowTracks: [...tracks] });
    return this.state.layout.rowTracks === undefined ? this : this.layout({ rowTracks: undefined });
  }

  /** The height of rows the grid makes as it needs them. */
  gridAutoRows(value: LengthValue): this {
    return this.layout({
      mode: "grid",
      autoRowTrack: value === "min-content" || value === "max-content" ? value : length(value),
    });
  }

  /** How many grid columns the widget spans. */
  colSpan(value: number | null): this {
    return this.layout({ columnSpan: value ?? undefined });
  }

  /** How many grid columns the widget spans, or null where none was set (one). */
  getColSpan(): number | null {
    return this.state.layout.columnSpan ?? null;
  }

  /** Scrolls the widget's content sideways when it is wider than the widget. */
  scrollX(): this {
    return this.layout({ overflowX: "auto" });
  }

  /** Scrolls the widget's content up and down when it is taller than the widget. */
  scrollY(): this {
    return this.layout({ overflowY: "auto" });
  }

  /** Scrolls the widget's content both ways when it does not fit. */
  scroll(): this {
    return this.layout({ overflowX: "auto", overflowY: "auto" });
  }

  /** Hides whatever overflows the widget's box. */
  clip(): this {
    return this.layout({ overflowX: "hidden", overflowY: "hidden" });
  }

  /** Skips laying out and drawing the widget while it is off screen, reserving this size for it (long lists). */
  contentVisibility(width: number, height: number): this {
    return this.layout({
      contentVisibility: "auto",
      intrinsicWidth: width,
      intrinsicHeight: height,
    });
  }

  /** Keeps the widget's layout from affecting the rest of the page (a performance hint). */
  containLayout(): this {
    return this.layout({ containLayout: true });
  }

  /** When this widget is printed as part of a larger subtree, start it on a
   *  new page. Fragmentation only — nothing changes on screen.
   *
   *  @wren-type on = Bool */
  pageBreakBefore(on: boolean | null = true): this {
    return this.layout({ pageBreakBefore: on ?? undefined });
  }

  /** Whether a print starts this widget on a new page. */
  isPageBreakBefore(): boolean | null {
    return this.state.layout.pageBreakBefore ?? null;
  }

  /** Lets the user drag the widget's corner to resize it: "none", "horizontal", "vertical" or "both". */
  resize(value: "none" | "horizontal" | "vertical" | "both" | null): this {
    return this.layout({ resize: value ?? undefined });
  }

  /** Which way the user may drag the widget's corner to resize it, or null where none was set. */
  getResize(): "none" | "horizontal" | "vertical" | "both" | null {
    return this.state.layout.resize ?? null;
  }

  /** Keeps the widget's width divided by its height at this ratio. */
  aspectRatio(value: number | null): this {
    return this.layout({ aspectRatio: value ?? undefined });
  }

  /** The width-to-height ratio the widget keeps, or null where none was set. */
  getAspectRatio(): number | null {
    return this.state.layout.aspectRatio ?? null;
  }

  /** The widget's stacking order among its siblings (higher draws on top). */
  z(value: number | null): this {
    // Nothing a program shows covers a question about permission.
    return this.layout({ zIndex: value == null ? undefined : Math.min(value, PROGRAM_Z_MAX) });
  }

  /** The widget's stacking order among its siblings, or null where none was set. */
  getZ(): number | null {
    return this.state.layout.zIndex ?? null;
  }

  /**
   * Keeps the widget stuck this far from the top of its scrolling container as it scrolls.
   *
   * @wren-type top = Num
   */
  sticky(top: number | null = 0): this {
    return this.layout({ stickyTop: top ?? undefined });
  }

  /** How far from the top of its scrolling container the widget sticks, or null where it scrolls away. */
  getSticky(): number | null {
    return this.state.layout.stickyTop ?? null;
  }

  /** Where this inline box sits on its line, or a table cell's content in
   *  its row (an em number shifts a baseline-tuned glyph). To place a box's
   *  own text between its top and bottom, use `verticalAlignment`. */
  lineAlign(value: "top" | "middle" | "bottom" | number | null): this {
    return this.layout({ lineAlign: value ?? undefined });
  }

  /** Where this inline box sits on its line, or null where none was set. */
  getLineAlign(): "top" | "middle" | "bottom" | number | null {
    return this.state.layout.lineAlign ?? null;
  }

  /** Where this box's content — its text and inline pieces — sits between
   *  its top and bottom edges; `textAlign` is the horizontal half. A
   *  row/column box places its children with `items`/`justify` instead. */
  verticalAlignment(value: "top" | "middle" | "bottom"): this {
    return this.layout({ verticalAlignment: value });
  }

  /** Where the content sits between the top and bottom edges ("top" where none was set). */
  getVerticalAlignment(): "top" | "middle" | "bottom" {
    return this.state.layout.verticalAlignment ?? "top";
  }

  /**
   * Rounds the widget's corners, by a radius in pixels.
   *
   * @wren-default auto
   */
  rounded(value: number): this {
    return this.paint({ radius: value });
  }

  /** The corner radius in pixels (the top-left corner's, where they differ; the
   *  widget's own look supplies one where none was set). */
  getRounded(): number {
    const radius = this.state.paint.radius ?? recipeDefaults(this.state.paint.recipe)?.paint.radius;
    return typeof radius === "object" ? radius.topLeft : (radius ?? 0);
  }

  /**
   * Draws a border in a colour, `width` pixels wide (1 by default), "solid", "dashed" or "dotted".
   */
  border(color: Color, width = 1, pattern: "solid" | "dashed" | "dotted" = "solid"): this {
    return this.paint({ border: { color: colorPaint(color), width, pattern } });
  }

  /** Removes the widget's border. */
  noBorder(): this {
    return this.border(transparentColor(), 0);
  }

  /** Whether the children wrap onto more rows ("wrap") or stay on one ("nowrap"). */
  flexWrap(value: "wrap" | "nowrap" | null): this {
    return this.layout({ wrap: value === null ? undefined : value === "wrap" });
  }

  /** Whether the children wrap onto more rows, or null where none was set. */
  getFlexWrap(): "wrap" | "nowrap" | null {
    const wrap = this.state.layout.wrap;
    return wrap === undefined ? null : wrap ? "wrap" : "nowrap";
  }

  /** A border along the top edge: its colour, width and pattern ("solid", "dashed" or "dotted"). */
  borderTop(color: Color, width = 1, pattern: "solid" | "dashed" | "dotted" = "solid"): this {
    return this.paint({ borderTop: { color: colorPaint(color), width, pattern } });
  }

  /** A border along the right edge: its colour (null: none), width and pattern. */
  borderRight(
    color: Color | null,
    width = 1,
    pattern: "solid" | "dashed" | "dotted" = "solid",
  ): this {
    return this.paint({
      borderRight: color ? { color: colorPaint(color), width, pattern } : undefined,
    });
  }

  /** Follows a signal with the right border's colour (null: none). */
  bindBorderRight(color: ReadSignal<Color | null>): this {
    return this.own(effect(() => this.borderRight(color.get())));
  }

  /** A border along the bottom edge: its colour (null: none), width and pattern. */
  borderBottom(
    color: Color | null,
    width = 1,
    pattern: "solid" | "dashed" | "dotted" = "solid",
  ): this {
    return this.paint({
      borderBottom: color ? { color: colorPaint(color), width, pattern } : undefined,
    });
  }

  /** A border along the left edge: its colour, width and pattern. */
  borderLeft(color: Color, width = 1, pattern: "solid" | "dashed" | "dotted" = "solid"): this {
    return this.paint({ borderLeft: { color: colorPaint(color), width, pattern } });
  }

  /** An outline outside the border (not taking space): its colour, width, offset and pattern. */
  outline(
    color: Color,
    width = 2,
    offset = 0,
    pattern: "solid" | "dashed" | "dotted" = "solid",
  ): this {
    return this.paint({ outline: { color: colorPaint(color), width, offset, pattern } });
  }

  /** Removes the outline (a focus ring included). */
  noOutline(): this {
    return this.paint({ outline: "none" });
  }

  /** A shadow of the box: its colour, offset, blur and spread in pixels, and whether it falls inside. */
  shadow(color: Color, offsetX = 0, offsetY = 2, blur = 8, spread = 0, insetShadow = false): this {
    return this.paint({
      shadow: { color: colorPaint(color), offsetX, offsetY, blur, spread, inset: insetShadow },
    });
  }

  /** Several shadows of the box at once, the first on top. */
  shadows(value: readonly BoxShadow[] | null): this {
    this.#shadows = value === null ? null : value.slice();
    return this.paint({ shadows: value === null ? undefined : shadowPaint(value) });
  }

  /** The box's shadows `shadows` set, the first on top, or null where none were set. */
  getShadows(): BoxShadow[] | null {
    return this.#shadows?.slice() ?? null;
  }

  #shadows: readonly BoxShadow[] | null = null;

  /** Follows a signal with the box's shadows. */
  bindShadows(value: ReadSignal<readonly BoxShadow[]>): this {
    return this.own(effect(() => this.shadows(value.get())));
  }

  /** Moves the widget by this much as it is drawn (pixels or lengths), without changing its layout. */
  translate(x: number | Length, y: number | Length): this {
    // A pixel length is kept as its number, the form the renderers read first.
    const plain = (v: number | Length) => (typeof v === "object" && v.unit === "px" ? v.value : v);
    return this.paint({
      transform: { ...this.#authoredTransform(), translateX: plain(x), translateY: plain(y) },
    });
  }

  /** The point the widget scales and rotates about; numbers are fractions of its size. */
  transformOrigin(
    x: "left" | "center" | "right" | number,
    y: "top" | "center" | "bottom" | number,
  ): this {
    return this.paint({
      transform: { ...this.#authoredTransform(), originX: x, originY: y },
    });
  }

  /** Scales the widget as it is drawn (1: its size), without changing its layout. */
  scale(x: number, y = x): this {
    return this.paint({ transform: { ...this.#authoredTransform(), scaleX: x, scaleY: y } });
  }

  /** Rotates the widget as it is drawn, in degrees clockwise. */
  rotate(degrees: number | null): this {
    return this.#transformPart({ rotateDegrees: degrees ?? undefined });
  }

  /** How far the widget is rotated as it is drawn, in degrees clockwise, or null where it was never rotated. */
  getRotate(): number | null {
    return this.#authoredTransform()?.rotateDegrees ?? null;
  }

  /** Turns the widget about its vertical axis, in degrees (a card flip). */
  rotateY(degrees: number | null): this {
    return this.#transformPart({ rotateYDegrees: degrees ?? undefined });
  }

  /** How far the widget is turned about its vertical axis, in degrees, or null where it was never turned. */
  getRotateY(): number | null {
    return this.#authoredTransform()?.rotateYDegrees ?? null;
  }

  /** The authored transform with `changes` applied: a part set to undefined
   *  goes, and a transform left with no parts is no transform. */
  #transformPart(changes: Partial<NonNullable<PaintState["transform"]>>): this {
    const merged: Record<string, unknown> = { ...this.#authoredTransform(), ...changes };
    const next = Object.fromEntries(Object.entries(merged).filter(([, v]) => v !== undefined));
    return this.paint({
      transform: Object.keys(next).length
        ? (next as NonNullable<PaintState["transform"]>)
        : undefined,
    });
  }

  /** Animates changes to these properties over `durationMs`, with an easing. */
  motion(
    properties: readonly MotionProperty[],
    durationMs: number,
    easing: "linear" | "ease" | "ease-in" | "ease-out" | "ease-in-out" = "ease",
    delayMs = 0,
  ): this {
    return this.paint({ motion: { properties, durationMs, easing, delayMs } });
  }

  /** Stops a keyframe sequence and restores the widget's resting paint. */
  stopKeyframes(): this {
    this.#cancelKeyframes?.();
    this.#cancelKeyframes = null;
    this.#keyframesRevision++;
    return this;
  }

  /** Plays typed poses once on the owning host's clock, then restores the resting paint. */
  keyframes(sequence: MotionSequence): this {
    validateMotion(sequence);
    this.stopKeyframes();
    const revision = this.#keyframesRevision;
    this.afterMount(() => {
      if (revision !== this.#keyframesRevision) return;
      const environment = this.requireEnvironment();
      if (environment.services.preferences.read().reducedMotion) return;
      const { scheduler, preferences } = environment.services;
      const { transform, opacity, saturation, motion } = this.state.paint;
      this.#keyframeRest = { transform, opacity, saturation, motion };
      this.#keyframePose = sampleMotion(sequence, 0);
      const start = scheduler.now();
      let active = true;
      let cancelFrame = () => {};
      let unsubscribe = () => {};
      const restore = () => {
        if (!active) return;
        active = false;
        cancelFrame();
        unsubscribe();
        const resting = requiredValue(this.#keyframeRest, "widget.ts: expected this.#keyframeRest");
        this.#keyframeRest = null;
        this.#keyframePose = null;
        this.#cancelKeyframes = null;
        if (this.lifecycle !== "disposed") super.paint(resting);
      };
      const tick = (now: number) => {
        if (!active) return;
        if (
          this.lifecycle !== "mounted" ||
          this.environment !== environment ||
          preferences.read().reducedMotion ||
          now - start >= sequence.durationMs
        ) {
          restore();
          return;
        }
        this.#keyframePose = sampleMotion(sequence, now - start);
        super.paint(this.#keyframePresentation());
        cancelFrame = scheduler.frame(tick);
      };
      this.#cancelKeyframes = restore;
      unsubscribe = preferences.subscribe(() => {
        if (preferences.read().reducedMotion) restore();
      });
      tick(start);
    });
    return this;
  }

  /** Scrolls the widget's content sideways in a loop, in `steps` jumps per `durationMs`. */
  marquee(durationMs: number, steps: number): this {
    return this.paint({ animation: { kind: "marquee", durationMs, steps } });
  }

  /** Fades the widget in and out in a loop (a waiting light). */
  pulse(durationMs = 1600): this {
    return this.paint({ animation: { kind: "pulse", durationMs } });
  }

  /** Pulses the widget to draw the eye (a taskbar button asking for attention). */
  attentionPulse(durationMs = 1400): this {
    return this.paint({ animation: { kind: "attention", durationMs } });
  }

  /** The two colours the background pulses between, and how long one pulse takes. */
  pulseColors(from: Color, to: Color, durationMs = 1400): this {
    const on = this.#pulse.on === true;
    this.#pulse = { from, to, durationMs, on };
    return on ? this.backgroundPulse(true) : this;
  }

  /** Whether the background pulses between its `pulseColors`. */
  isBackgroundPulse(): boolean {
    return this.#pulse.on === true;
  }

  /** Pulses the background between its `pulseColors` (on), or stops (off). */
  backgroundPulse(on: boolean): this {
    const pulse = this.#pulse;
    pulse.on = on;
    return this.paint({
      animation: on
        ? {
            kind: "background-pulse",
            durationMs: pulse.durationMs,
            from: colorPaint(pulse.from),
            to: colorPaint(pulse.to),
          }
        : undefined,
    });
  }

  /** Follows a signal with whether the background pulses (see `backgroundPulse`). */
  bindBackgroundPulse(active: ReadSignal<boolean>): this {
    return this.own(effect(() => this.backgroundPulse(active.get())));
  }

  /** A widget's own text colour (its look, set as it builds or changes
   *  state): unlike `foreground`, `foreground(null)` still returns to it. */
  protected paintForeground(value: Color): this {
    return this.paint({ foreground: colorPaint(value) });
  }

  /** A widget's own background (its look, set as it builds or changes
   *  state): unlike `background`, `background(null)` still returns to it. */
  protected paintBackground(value: Color): this {
    return this.paint({ background: colorPaint(value) });
  }

  /** Paints the widget's background as a transparency checkerboard. */
  checkerboardSurface(): this {
    return this.paint({ texture: "checkerboard" });
  }

  /** Fills the background with a gradient at an angle (degrees; 90 runs left to right). */
  linearGradient(angleDegrees: number, stops: readonly GradientStop[]): this {
    return this.paint({ linearGradient: { angleDegrees, stops: stopPaint(stops) } });
  }

  /** Fills the background with a gradient that repeats every last stop's length (stripes). */
  repeatingLinearGradient(angleDegrees: number, stops: readonly RepeatingGradientStop[]): this {
    return this.paint({ repeatingLinearGradient: { angleDegrees, stops: stopPaint(stops) } });
  }

  /** Fills the background with a gradient out from a centre (percent across and down). */
  radialGradient(
    shape: "circle" | "ellipse",
    centerX: number,
    centerY: number,
    stops: readonly GradientStop[],
  ): this {
    return this.paint({
      radialGradient: { shape, center: [centerX, centerY], stops: stopPaint(stops) },
    });
  }

  /** Sets how opaque the widget is, from 0 (invisible) to 1. */
  opacity(value: number): this {
    return this.paint({ opacity: value });
  }

  /** How opaque the widget is, from 0 (invisible) to 1. */
  getOpacity(): number {
    return this.state.paint.opacity ?? 1;
  }

  /** Paint this subtree as the desktop would in light or dark mode — theme
   *  colours and light/dark pairs resolve for that mode, in the user's
   *  current accent — whatever mode the desktop is in; null follows the
   *  desktop. For previews (Wrench's designer), not for app chrome. */
  colorScheme(mode: "light" | "dark" | null): this {
    return this.paint({ colorScheme: mode ?? undefined });
  }

  /** The colour scheme the subtree paints in, or null where it follows the desktop. */
  getColorScheme(): "light" | "dark" | null {
    return this.state.paint.colorScheme ?? null;
  }

  /** Follows a signal with the colour scheme the widget paints in (see `colorScheme`). */
  bindColorScheme(mode: ReadSignal<"light" | "dark" | null>): this {
    return this.own(effect(() => this.colorScheme(mode.get())));
  }

  /** Hides the widget ("hidden") while keeping its space, or shows it ("visible"). */
  visibility(value: "visible" | "hidden" | null): this {
    return this.paint({ visibility: value ?? undefined });
  }

  /** Whether the widget is drawn ("visible") or keeps only its space ("hidden"), or null where its parent's setting holds. */
  getVisibility(): "visible" | "hidden" | null {
    return this.state.paint.visibility ?? null;
  }

  /** Animates the widget in from a pose (faded, scaled, moved) to how it rests, over `durationMs`. */
  enter(from: MotionFrame, durationMs = 200): this {
    this.#cancelMotion?.();
    this.#cancelMotion = null;
    if (this.lifecycle === "detached") return this;
    const environment = this.requireEnvironment();
    if (environment.services.preferences.read().reducedMotion) return this;
    const restingOpacity = this.state.paint.opacity;
    const restingTransform = this.state.paint.transform;
    const properties = [
      ...(from.opacity === undefined ? [] : ["opacity" as const]),
      ...(from.scale === undefined && from.translateX === undefined && from.translateY === undefined
        ? []
        : ["transform" as const]),
    ];
    // Commit the opening frame without a transition. If motion and the
    // offset/hidden state arrive in the same renderer patch, a mounted widget
    // transitions from its visible resting state toward the opening frame and
    // the reveal on the next frame merely reverses that transition. In
    // practice the intended entrance then appears to snap into place.
    this.paint({ motion: undefined });
    if (from.opacity !== undefined) this.opacity(from.opacity);
    if (from.scale !== undefined) this.scale(from.scale);
    if (from.translateX !== undefined || from.translateY !== undefined) {
      this.translate(
        from.translateX ?? restingTransform?.translateX ?? 0,
        from.translateY ?? restingTransform?.translateY ?? 0,
      );
    }
    // Flush and measure before revealing so the initial frame is committed by
    // the renderer. A zero-delay task can coalesce both states into one style
    // update, making the transition appear to jump instead of animate.
    this.flush();
    try {
      this.measure();
    } catch {
      // Detached widgets have no renderer to flush; their eventual mount will
      // still observe the resting state below.
    }
    this.#cancelMotion = environment.services.scheduler.frame(() => {
      this.#cancelMotion = null;
      if (this.lifecycle === "disposed" || this.environment !== environment) return;
      this.motion(properties, durationMs, "ease-out");
      if (from.opacity !== undefined) this.paint({ opacity: restingOpacity });
      if (
        from.scale !== undefined ||
        from.translateX !== undefined ||
        from.translateY !== undefined
      )
        this.paint({ transform: restingTransform });
    });
    return this;
  }

  /** Animates the widget out to a pose over `durationMs`; finishes when it is there. */
  exit(to: MotionFrame, durationMs = 200): Promise<void> {
    this.#cancelMotion?.();
    this.#cancelMotion = null;
    const environment = this.lifecycle === "detached" ? null : this.requireEnvironment();
    if (!environment || environment.services.preferences.read().reducedMotion) {
      if (to.opacity !== undefined) this.opacity(to.opacity);
      if (to.scale !== undefined) this.scale(to.scale);
      if (to.translateX !== undefined || to.translateY !== undefined) {
        const current = this.state.paint.transform;
        this.translate(
          to.translateX ?? current?.translateX ?? 0,
          to.translateY ?? current?.translateY ?? 0,
        );
      }
      return Promise.resolve();
    }
    const properties = [
      ...(to.opacity === undefined ? [] : ["opacity" as const]),
      ...(to.scale === undefined && to.translateX === undefined && to.translateY === undefined
        ? []
        : ["transform" as const]),
    ];
    this.motion(properties, durationMs, "ease-in");
    if (to.opacity !== undefined) this.opacity(to.opacity);
    if (to.scale !== undefined) this.scale(to.scale);
    if (to.translateX !== undefined || to.translateY !== undefined) {
      const current = this.state.paint.transform;
      this.translate(
        to.translateX ?? current?.translateX ?? 0,
        to.translateY ?? current?.translateY ?? 0,
      );
    }
    return new Promise((resolve) => {
      const cancel = environment.services.scheduler.delay(durationMs, () => {
        this.#cancelMotion = null;
        resolve();
      });
      this.#cancelMotion = () => {
        cancel();
        resolve();
      };
    });
  }

  /** Follows a signal with how opaque the widget is. */
  bindOpacity(value: ReadSignal<number>): this {
    return this.own(effect(() => this.opacity(value.get())));
  }

  /** Brightens (above 1) or darkens (below 1) how the widget is drawn. */
  brightness(value: number | null): this {
    return this.paint({ brightness: value ?? undefined });
  }

  /** How bright the widget is drawn (1: as it is), or null where none was set. */
  getBrightness(): number | null {
    return this.state.paint.brightness ?? null;
  }

  /** Follows a signal with the brightness. */
  bindBrightness(value: ReadSignal<number>): this {
    return this.own(effect(() => this.brightness(value.get())));
  }

  /** Blurs what shows through behind the widget, by this many pixels (frosted glass). */
  backdropBlur(value: number | null): this {
    return this.paint({ backdropBlur: value ?? undefined });
  }

  /** How many pixels what shows through behind the widget is blurred by, or null where none was set. */
  getBackdropBlur(): number | null {
    return this.state.paint.backdropBlur ?? null;
  }

  /** Follows a signal with the background colour. */
  bindBackground(value: ReadSignal<Color | null>): this {
    return this.own(effect(() => this.background(value.get())));
  }

  /** Follows a signal with the text colour. */
  bindForeground(value: ReadSignal<Color | null>): this {
    return this.own(effect(() => this.foreground(value.get())));
  }

  /** Sets the text size: pixels, a Length, or "inherit". */
  size(value: number | Length | "inherit" | null): this {
    return this.#typography({ size: value ?? undefined });
  }

  /** The text size the widget was given (pixels as a pixel length), or null where it takes its parent's (or its look's). */
  getSize(): Length | null {
    const size = this.state.paint.typography?.size;
    return size === undefined || size === "inherit"
      ? null
      : typeof size === "number"
        ? px(size)
        : size;
  }

  /** Sets the text weight: "normal", "medium", "bold" or a number (100 to 900). */
  weight(value: "normal" | "medium" | "bold" | number | null): this {
    return this.#typography({ weight: value ?? undefined });
  }

  /** The text weight the widget was given, or null where it takes its parent's. */
  getWeight(): "normal" | "medium" | "bold" | number | null {
    return this.state.paint.typography?.weight ?? null;
  }

  /** Follows a signal with the text weight. */
  bindWeight(value: ReadSignal<"normal" | "medium" | "bold" | number>): this {
    return this.own(effect(() => this.weight(value.get())));
  }

  /** Sets the text in the desktop's UI face. */
  uiFont(): this {
    return this.paint({ typography: { ...this.state.paint.typography, family: "ui" } });
  }

  /** The system monospace face, untracked: the desktop's inherited
   * letter-spacing would break column alignment and makes the browser drop
   * the font's contextual alternates (Monaspace's texture healing). A
   * `.letterSpacing()` after this still applies. */
  mono(): this {
    return this.paint({
      typography: { ...this.state.paint.typography, family: "mono", letterSpacing: 0 },
    });
  }

  /** `mono()` for program text; the same face and tracking. */
  codeFont(): this {
    return this.paint({
      typography: { ...this.state.paint.typography, family: "code", letterSpacing: 0 },
    });
  }

  /** Compatibility spelling for fluent callers that previously supplied a
   * CSS font stack. Map known stacks to semantic renderer families. */
  /**
   * Sets the font: a `Font` value (face, size, bold, italic, underline), or a
   * CSS-style family name for the chrome faces.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Text
   * import "std/font" for Font
   * var title = Text.new("Hi").font(Font.new("serif", 24).withBold(true))
   * System.print(title.font) //> serif 24px bold
   * ```
   *
   * @wren-design
   */
  font(value: Font | string): this {
    if (typeof value !== "string") {
      const typography = this.state.paint.typography;
      return this.paint({
        typography: {
          ...typography,
          family: value.name === "" ? "ui" : (value.name as TypographyFamily),
          size: value.size,
          weight: value.bold ? "bold" : "normal",
          italic: value.italic,
          underline: value.underline,
        },
      });
    }
    const name = value.toLowerCase();
    if (name === "inherit") return this;
    // VT323 is the UI face, not the monospace one: `.font("'VT323',
    // monospace")` spells the desktop chrome (titlebars, menus).
    if (name.includes("vt323")) return this.uiFont();
    if (name.includes("mono")) return this.mono();
    if (name.includes("serif")) return this.serif();
    return this.uiFont();
  }

  /** `font()` that follows a signal (a title bold while it is unread, say). */
  bindFont(value: ReadSignal<Font>): this {
    return this.own(effect(() => this.font(value.get())));
  }

  /** The font, as a `Font` value (the default face at 14 pixels where none was set). */
  getFont(): Font {
    const t = this.state.paint.typography ?? {};
    const family = t.family === undefined || t.family === "ui" ? "" : t.family;
    const name = FONT_FAMILIES.some((f) => f.value === family) ? family : "";
    const size = typeof t.size === "number" ? t.size : 14;
    const bold = t.weight === "bold" || (typeof t.weight === "number" && t.weight >= 600);
    return new Font(name, size, bold, t.italic === true, t.underline === true);
  }

  /** Sets the text in the classic monospace face. */
  classicMono(): this {
    return this.paint({ typography: { ...this.state.paint.typography, family: "classic-mono" } });
  }

  /** Sets the text in the serif face. */
  serif(): this {
    return this.paint({ typography: { ...this.state.paint.typography, family: "serif" } });
  }

  /** Sets the text in the display face (headlines). */
  displayFont(): this {
    return this.paint({ typography: { ...this.state.paint.typography, family: "display" } });
  }

  /** Sets the text in the Workbench face. */
  workbenchFont(): this {
    return this.paint({ typography: { ...this.state.paint.typography, family: "workbench" } });
  }

  /** Sets the text in the technical face. */
  technicalFont(): this {
    return this.paint({ typography: { ...this.state.paint.typography, family: "technical" } });
  }

  /** Sets the text in the chat face. */
  chatFont(): this {
    return this.paint({ typography: { ...this.state.paint.typography, family: "chat" } });
  }

  /** A shadow behind the text: its colour, offset and blur, in pixels. */
  textShadow(color: Color, offsetX = 0, offsetY = 2, blur = 0): this {
    return this.paint({
      typography: {
        ...this.state.paint.typography,
        textShadow: { color: colorPaint(color), offsetX, offsetY, blur },
      },
    });
  }

  /** Sets the text in the handwriting face. */
  handwritingFont(): this {
    return this.paint({ typography: { ...this.state.paint.typography, family: "handwriting" } });
  }

  /**
   * Sets how the text lines up: "left", "center", "right" or "justify".
   */
  textAlign(value: "left" | "center" | "right" | "justify"): this {
    return this.paint({ typography: { ...this.state.paint.typography, align: value } });
  }
  /** How the text lines up ("left" where none was set). */
  getTextAlign(): "left" | "center" | "right" | "justify" {
    return this.state.paint.typography?.align ?? "left";
  }

  /** Sets how the text lines up (the same as textAlign). */
  align(value: "left" | "center" | "right" | "justify"): this {
    return this.textAlign(value);
  }

  /** Shows the text in capitals. */
  uppercase(): this {
    return this.paint({ typography: { ...this.state.paint.typography, uppercase: true } });
  }

  /** Extra space between letters, in multiples of the text size ("inherit": the parent's). */
  letterSpacing(value: number | "inherit" | null): this {
    return this.#typography({ letterSpacing: value ?? undefined });
  }

  /** The extra space between letters the widget was given, or null where it takes its parent's. */
  getLetterSpacing(): number | "inherit" | null {
    return this.state.paint.typography?.letterSpacing ?? null;
  }

  /** Ends text that does not fit with an ellipsis (…) instead of wrapping it (false: wraps again). */
  ellipsis(on = true): this {
    return this.#typography({ ellipsis: on });
  }

  /** Whether text that does not fit ends with an ellipsis. */
  isEllipsis(): boolean {
    return this.state.paint.typography?.ellipsis === true;
  }

  /**
   * Sets how the widget looks while the pointer is over it (what `style`
   * sets; the rest stays).
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Button, Style
   * var b = Button.new("Hover me").hover(Style.new().underline().opacity(0.8))
   * ```
   */
  hover(style: Style): this {
    return this.#stateStyle("hover", style);
  }

  /** Sets how the widget looks while the pointer is over its parent (a row's buttons showing on the row's hover). */
  parentHover(style: Style): this {
    return this.#stateStyle("parentHover", style);
  }

  /** Sets how the widget looks while it is pressed (the button held down on it). */
  active(style: Style): this {
    return this.#stateStyle("pressed", style);
  }

  /** Sets how the widget looks while it is selected (`selected`) or pressed in (`pressed`, a toggle). */
  selectedStyle(style: Style): this {
    return this.#stateStyle("selected", style);
  }

  /** Gives the widget a solid selected look: the accent filled, the text in the window's colour (then what `style` sets). */
  selectedSolid(style?: Style): this {
    this.#stateStyle(
      "selected",
      new Style().background(accentColor(0.85)).foreground(windowColor()),
    );
    return style ? this.#stateStyle("selected", style) : this;
  }

  /** Marks the widget selected (a list's picked row, a tab): it takes its selectedStyle. */
  selected(on = true): this {
    return this.semantics({ selected: on });
  }

  /** Whether the widget is marked selected. */
  isSelected(): boolean {
    return this.state.semantics.selected === true;
  }

  /** `selected()` that follows a signal. */
  bindSelected(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.selected(value.get())));
  }

  /** Marks the widget pressed in (a toggle that is on): it takes its selectedStyle. */
  pressed(on = true): this {
    return this.semantics({ pressed: on });
  }

  /** Whether the widget is marked pressed in. */
  isPressed(): boolean {
    return this.state.semantics.pressed === true;
  }

  /** `pressed()` that follows a signal. */
  bindPressed(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.pressed(value.get())));
  }

  /** Sets how the widget looks while it has the keyboard focus. */
  focusStyle(style: Style): this {
    return this.#stateStyle("focus", style);
  }

  /** Sets how the widget looks while it or anything inside it has the keyboard focus. */
  focusWithin(style: Style): this {
    return this.#stateStyle("focusWithin", style);
  }

  /** The height of a line of text: a multiple of the text size (0 is "normal"), a length, or a CSS value. */
  lineHeight(value: number | Length | string): this {
    return this.paint({
      typography: {
        ...this.state.paint.typography,
        lineHeight:
          value === "normal" || value === 0
            ? "normal"
            : typeof value === "number"
              ? value
              : length(value),
      },
    });
  }

  /** The line height as a multiple of the text size; 0 for "normal" or a line height that is not a multiple. */
  getLineHeight(): number {
    const height = this.state.paint.typography?.lineHeight;
    return typeof height === "number" ? height : 0;
  }

  /**
   * Keeps the widget's text on one line. A widget that keeps its spaces and
   * line breaks (pre-wrap) keeps them without wrapping (pre). Given false, the
   * text wraps again, with the whitespace mode it had before.
   */
  nowrap(value = true): this {
    const typography = this.state.paint.typography;
    if (!value) {
      const was = this.#whitespaceBeforeNowrap;
      this.#whitespaceBeforeNowrap = null;
      return this.paint({ typography: { ...typography, nowrap: false, ...was } });
    }
    if (!typography?.preWrap) return this.paint({ typography: { ...typography, nowrap: true } });
    this.#whitespaceBeforeNowrap ??= { pre: typography.pre, preWrap: true };
    return this.paint({ typography: { ...typography, nowrap: true, pre: true, preWrap: false } });
  }

  /** Whether the widget keeps its text on one line. */
  isNowrap(): boolean {
    return this.state.paint.typography?.nowrap === true;
  }

  /** Explicitly use ordinary whitespace, overriding an inherited pre mode. */
  normalWhitespace(): this {
    return this.paint({
      typography: {
        ...this.state.paint.typography,
        nowrap: false,
        pre: false,
        preLine: false,
        preWrap: false,
      },
    });
  }

  /** Keeps the text's spaces and line breaks, and does not wrap it. */
  pre(): this {
    return this.paint({ typography: { ...this.state.paint.typography, pre: true } });
  }

  /** Keeps the text's line breaks but runs of spaces collapse; it wraps. */
  preLine(): this {
    return this.paint({ typography: { ...this.state.paint.typography, preLine: true } });
  }

  /** Keeps the text's spaces and line breaks, and wraps it. */
  preWrap(): this {
    return this.paint({ typography: { ...this.state.paint.typography, preWrap: true } });
  }

  /** How long words break at the edge: "normal", "break-all" or "break-word". */
  wordBreak(value: "normal" | "break-all" | "break-word" | null): this {
    return this.#typography({ wordBreak: value ?? undefined });
  }

  /** How long words break at the edge, or null where it takes its parent's. */
  getWordBreak(): "normal" | "break-all" | "break-word" | null {
    return this.state.paint.typography?.wordBreak ?? null;
  }

  /** Set text top to bottom — a sideways label on a vertical tab strip. */
  verticalText(): this {
    return this.paint({ typography: { ...this.state.paint.typography, vertical: true } });
  }

  /** Draws digits at one width, so columns of numbers line up. */
  tabularNums(): this {
    return this.paint({ typography: { ...this.state.paint.typography, tabularNumbers: true } });
  }

  /** Draws a line through the widget's text. */
  strike(): this {
    return this.paint({ typography: { ...this.state.paint.typography, strike: true } });
  }

  /** Underlines the widget's text, in a colour if one is given. */
  /** Underlines the text (on), in a colour of its own if given; off removes it. */
  underline(on = true, color?: Color): this {
    return this.paint({
      typography: {
        ...this.state.paint.typography,
        underline: on,
        underlineColor: on && color ? colorPaint(color) : undefined,
      },
    });
  }

  /** Follows a signal with whether the text is underlined. */
  bindUnderline(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.underline(value.get())));
  }

  /** Lets the text wrap inside any word when it must. */
  wrapAnywhere(): this {
    return this.paint({ typography: { ...this.state.paint.typography, wrapAnywhere: true } });
  }

  /** Makes the widget's text italic. */
  /**
   * Slants the text (on), or sets it upright.
   *
   * @wren-type on = Bool
   */
  italic(on: boolean | null = true): this {
    return this.#typography({ italic: on ?? undefined });
  }

  /** Whether the text is slanted, or null where it takes its parent's. */
  isItalic(): boolean | null {
    return this.state.paint.typography?.italic ?? null;
  }

  /** Follows a signal with whether the text is italic. */
  bindItalic(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.italic(value.get())));
  }

  /**
   * The pointer's look over the widget (null: its parent's).
   *
   * @wren-design
   */
  cursor(
    value:
      | "default"
      | "pointer"
      | "text"
      | "grab"
      | "grabbing"
      | "move"
      | "cell"
      | "copy"
      | "crosshair"
      | "not-allowed"
      | "none"
      | "zoom-in"
      | "zoom-out"
      | "col-resize"
      | "row-resize"
      | "ew-resize"
      | "ns-resize"
      | "nesw-resize"
      | "nwse-resize"
      | null,
  ): this {
    return this.paint({ cursor: value ?? undefined });
  }

  /** The pointer's look over the widget, or null where none was set (or the pointer is an image). */
  getCursor():
    | "default"
    | "pointer"
    | "text"
    | "grab"
    | "grabbing"
    | "move"
    | "cell"
    | "copy"
    | "crosshair"
    | "not-allowed"
    | "none"
    | "zoom-in"
    | "zoom-out"
    | "col-resize"
    | "row-resize"
    | "ew-resize"
    | "ns-resize"
    | "nesw-resize"
    | "nwse-resize"
    | null {
    const cursor = this.state.paint.cursor;
    return typeof cursor === "string" ? cursor : null;
  }

  /** A pointer drawn from an image over the widget: its address, the hotspot (the pixel that points) and a fallback look. */
  cursorImage(
    image: string,
    hotspotX = 0,
    hotspotY = 0,
    fallback: "default" | "pointer" = "default",
  ): this {
    return this.paint({ cursor: { image, hotspot: [hotspotX, hotspotY], fallback } });
  }

  /** Lets presses pass through the widget to what is under it. */
  noPointer(): this {
    return this.paint({ pointerEvents: "none" });
  }

  /** Whether the widget takes presses ("auto") or lets them through ("none"). */
  pointerEvents(value: "auto" | "none" | null): this {
    return this.paint({ pointerEvents: value ?? undefined });
  }

  /** Whether the widget takes presses ("auto") or lets them through ("none"), or null where it takes its parent's. */
  getPointerEvents(): "auto" | "none" | null {
    return this.state.paint.pointerEvents ?? null;
  }

  /**
   * Makes a finger's drags on the widget its own (true), so the platform neither scrolls nor zooms under it, or gives them back (false).
   *
   * @wren-type value = Bool
   */
  ownsTouch(value: boolean | null = true): this {
    return this.paint({ ownsTouch: value ?? undefined });
  }

  /** Whether a finger's drags on the widget are its own (`ownsTouch`). */
  isOwnsTouch(): boolean | null {
    return this.state.paint.ownsTouch ?? null;
  }

  /** Stops the user selecting the widget's text. */
  noSelect(): this {
    return this.paint({ selectableText: false });
  }

  /**
   * Makes the widget a strip whose items (`reorderItem`) the user drags into
   * a new order. The strip never reorders itself: `onItemReorder` reports
   * each drop and the program moves the item.
   */
  reorderable(options: ReorderableOptions = {}): this {
    this.#reorderOptions = options;
    this.#reorderMime =
      options.mime ??
      this.#reorderMime ??
      `application/x-yore-retained-reorder-${String(++Widget.#reorderMimeSequence)}`;
    if (!this.#reorderRegistered) {
      this.#reorderRegistered = true;
      Widget.#reorderHosts.add(this);
      this.own(() => {
        Widget.#reorderHosts.delete(this);
        const active = Widget.#reorderActive;
        if (active && (active.sourceHost === this || active.drop?.host === this)) {
          Widget.#finishReorder(active);
        }
      });
    }
    return this;
  }

  /** An item of this strip was dropped at another place in it (see `reorderable`). */
  onItemReorder(handler: (move: ItemReorder) => void): this {
    this.#itemReorderHandlers.add(handler);
    return this;
  }

  /**
   * An item dragged from another strip of the same `mime` was dropped here.
   * A strip with no handler refuses such drags.
   */
  onItemAdopt(handler: (move: ItemAdopt) => void): this {
    this.#itemAdoptHandlers.add(handler);
    return this;
  }

  /** Makes this widget one item, with a stable id, of the reorderable strip around it. */
  reorderItem(id: string): this {
    this.#reorderItemId = id;
    if (!this.#reorderDragWired) {
      this.#reorderDragWired = true;
      this.onDrag((event) => this.#handleReorderDrag(event));
      this.own(() => {
        const active = Widget.#reorderActive;
        if (active && (active.sourceItem === this || active.drop?.item === this)) {
          Widget.#finishReorder(active);
        }
      });
    }
    return this.ownsTouch().noSelect();
  }

  /** Keeps a press on this widget (a tab's close button) from dragging the reorder item around it. */
  noDrag(): this {
    return this.interactions({ dragBlock: true });
  }

  /** Lets the user select and copy the widget's text (false: the text is not selectable again). */
  selectable(on = true): this {
    return this.paint({ selectableText: on || undefined });
  }

  /** Whether the user may select and copy the widget's text. */
  isSelectable(): boolean {
    return this.state.paint.selectableText === true;
  }

  /** Scales the widget's pictures up in sharp pixels. */
  pixelated(): this {
    return this.imageRendering("pixelated");
  }

  /** How pictures scale: "auto" (smoothly), "pixelated" or "crisp-edges". */
  imageRendering(value: "auto" | "pixelated" | "crisp-edges" | null): this {
    return this.paint({ imageRendering: value ?? undefined });
  }

  /** How pictures scale, or null where none was set. */
  getImageRendering(): "auto" | "pixelated" | "crisp-edges" | null {
    return this.state.paint.imageRendering ?? null;
  }

  /** How a picture fits its box: "contain", "cover", "fill", "none" or "scale-down". */
  objectFit(value: "contain" | "cover" | "fill" | "none" | "scale-down" | null): this {
    return this.paint({ objectFit: value ?? undefined });
  }

  /** How a picture fits its box, or null where none was set. */
  getObjectFit(): "contain" | "cover" | "fill" | "none" | "scale-down" | null {
    return this.state.paint.objectFit ?? null;
  }

  /**
   * Hints that the widget's transform will animate, so it is drawn on its own layer.
   */
  willChange(value: "transform" | null): this {
    return this.paint({ willChange: value ?? undefined });
  }

  /** What the widget hints will animate, or null for nothing. */
  getWillChange(): "transform" | null {
    return this.state.paint.willChange ?? null;
  }

  /** Shows the widget only where this image is opaque (null: no mask). */
  mask(url: string | null): this {
    return this.paint({ maskImage: url ?? undefined });
  }

  /** The image the widget shows only through, or null for none. */
  getMask(): string | null {
    return this.state.paint.maskImage ?? null;
  }

  /** Gives the widget's scrollbars the thin look. */
  thinScrollbar(): this {
    return this.paint({ scrollbar: "thin" });
  }

  /** Every scroller in this subtree, this box included, uses the thin
   *  scrollbar — for dense chrome whose content the caller does not build
   *  (a dock panel's body). `thinScrollbar()` is one scroller's own. */
  thinScrollbarScope(): this {
    return this.paint({ scrollbars: "thin" });
  }

  /** Hides the widget's scrollbars (it still scrolls). */
  hideScrollbar(): this {
    return this.paint({ scrollbar: "none" });
  }

  /** Whether the widget takes presses (on) or lets them through to what is under it. */
  pointerEnabled(on: boolean): this {
    return this.pointerEvents(on ? "auto" : "none");
  }

  /** Whether the widget takes presses (its own setting: true unless it lets them through). */
  isPointerEnabled(): boolean {
    return this.state.paint.pointerEvents !== "none";
  }

  /** Follows a signal with whether the widget takes presses. */
  bindPointerEnabled(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.pointerEnabled(value.get())));
  }

  /** Whether the widget hears presses outside it (`onOutsidePress`): a popup that closes on them. */
  outsidePress(on: boolean | null): this {
    return this.interactions({ outsidePress: on ?? undefined });
  }

  /** Whether the widget hears presses outside it. */
  isOutsidePress(): boolean | null {
    return this.state.interactions.outsidePress ?? null;
  }

  /**
   * A press landed outside the widget (while `outsidePress` is on): where,
   * and the widgets it hit, nearest first.
   */
  onOutsidePress(handler: (sample: OutsidePressSample) => void): this {
    return this.onOutsidePressEvent((event) => {
      handler({ x: event.clientX, y: event.clientY, targets: event.targetWidgets });
    });
  }

  /** Follows a signal with whether the widget hears presses outside it. */
  bindOutsidePress(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.outsidePress(value.get())));
  }

  /** Follows a signal with whether the widget shows (true) or is hidden. */
  bindVisible(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.visible(value.get())));
  }

  /** Follows a signal with whether the widget is hidden. */
  bindHidden(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.hidden(value.get())));
  }

  /** Hides the widget (or shows it again, given false). A hidden widget takes no space. */
  hidden(value = true): this {
    return this.layout({ hidden: value });
  }

  /**
   * Shows the widget (or, given false, hides it: a hidden widget takes no space).
   *
   * @wren-design
   */
  visible(value = true): this {
    return this.hidden(!value);
  }

  /** Whether the widget is shown (its own setting). */
  isVisible(): boolean {
    return !this.isHidden();
  }

  #background: Color | null = null;
  #defaultBackground: { saved: boolean; value: ThemeColor | undefined } = {
    saved: false,
    value: undefined,
  };
  #foreground: Color | null = null;
  #defaultForeground: { saved: boolean; value: ThemeColor | undefined } = {
    saved: false,
    value: undefined,
  };

  /**
   * Paints the widget's background a colour (null: its own default again).
   * A theme colour stays live: it follows dark mode and the accent.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Text
   * import "std/color" for Color
   * var light = Text.new("Wait").background(Color.red)
   * System.print(light.background) //> #ff0000
   * light.background = null
   * System.print(light.background) //> null
   * ```
   *
   * @wren-design
   */
  background(value: Color | null): this {
    if (!this.#defaultBackground.saved)
      this.#defaultBackground = { saved: true, value: this.state.paint.background };
    this.#background = value;
    return this.paint({
      background: value ? colorPaint(value) : this.#defaultBackground.value,
    });
  }

  /** The background colour set with `background`, or null for the default. */
  getBackground(): Color | null {
    return this.#background;
  }

  /**
   * Paints the widget's text a colour (null: its own default again).
   *
   * @wren-design
   */
  foreground(value: Color | null): this {
    if (!this.#defaultForeground.saved)
      this.#defaultForeground = { saved: true, value: this.state.paint.foreground };
    this.#foreground = value;
    return this.paint({
      foreground: value ? colorPaint(value) : this.#defaultForeground.value,
    });
  }

  /** The text colour set with `foreground`, or null for the default. */
  getForeground(): Color | null {
    return this.#foreground;
  }

  /** Hides the widget, or shows it again given false (the same as hidden). */
  setHidden(value = true): this {
    return this.hidden(value);
  }

  /** Whether the widget is hidden. */
  isHidden(): boolean {
    return this.state.layout.hidden === true;
  }

  /** Exclude this entire subtree from focus, interaction and accessibility,
   * without changing its appearance or descendants' own enabled state.
   *
   *  @wren-type on = Bool */
  inert(on: boolean | null = true): this {
    return this.semantics({ inert: on ?? undefined });
  }

  /** Whether the subtree is excluded from focus, interaction and accessibility (`inert`). */
  isInert(): boolean | null {
    return this.state.semantics.inert ?? null;
  }

  /** Follows a signal with whether the widget is inert (see `inert`). */
  bindInert(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.inert(value.get())));
  }

  /**
   * Lets the user use the widget (or, given false, stops them): a disabled
   * control greys out, and a disabled widget and everything inside it take
   * no clicks, keys or focus.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Button
   * var save = Button.new("Save").enabled(false)
   * System.print(save.enabled) //> false
   * ```
   *
   * @wren-design
   */
  enabled(value = true): this {
    return this.control({ enabled: value });
  }

  /** Whether the widget is enabled (its own setting: a disabled container around it stops it too). */
  isEnabled(): boolean {
    return this.state.control.enabled !== false;
  }

  /** Follows a signal with whether the widget is enabled. */
  bindEnabled(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.enabled(value.get())));
  }

  #tag: JsonValue = null;

  /**
   * Keeps a value of your own with the widget (the toolkit never reads it).
   *
   * @wren-design row=text
   */
  tag(value: JsonValue): this {
    this.#tag = value;
    return this;
  }

  /** The value kept with `tag`, or null. */
  getTag(): JsonValue {
    return this.#tag;
  }

  #draggable = false;
  #dragWired = false;
  #dragForgotten = false;
  #dragData: JsonValue = null;
  #dropFilter: DropFilter = "any";
  #allowDrop = false;

  /**
   * Lets the user drag the widget: press it and move. DragStart says it has
   * begun, the widgets that allow drops hear DragOver and Drop, and DragEnd
   * says where it went.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Text
   * var card = Text.new("Drag me").draggable(true).dragData("card 7")
   * System.print([card.draggable, card.dragData]) //> [true, card 7]
   * ```
   *
   * @wren-design
   */
  draggable(on = true): this {
    this.#draggable = on;
    if (on && !this.#dragWired) {
      this.#dragWired = true;
      this.onPointerEvent((event) => {
        if (this.#draggable && this.isEnabled()) pressOnDraggable(this, event);
      });
      this.#forgetDragOnDispose();
    }
    return this;
  }

  /** Whether the user can drag the widget. */
  isDraggable(): boolean {
    return this.#draggable;
  }

  /**
   * Sets what a drag of the widget carries (any value; null: nothing but the
   * widget itself, which a drop sees as e.dragSource). Set it before the
   * drag, or in DragStart.
   */
  dragData(value: JsonValue): this {
    this.#dragData = value;
    return this;
  }

  /** What a drag of the widget carries. */
  getDragData(): JsonValue {
    return this.#dragData;
  }

  /**
   * Lets things be dropped on the widget: dragged widgets and files from
   * Filer, as its dropFilter says. It hears DragOver while a widget's drag is
   * over it, and Drop when one lands.
   *
   * @wren-design
   */
  allowDrop(on = true): this {
    this.#allowDrop = on;
    setDropTarget(this, on ? this.#dropFilter : null);
    if (on) this.#forgetDragOnDispose();
    return this;
  }

  /** Drops the widget from the drag session (its handlers, its target
   *  entry, a drag of it) when it is disposed — registered once. */
  #forgetDragOnDispose(): void {
    if (this.#dragForgotten) return;
    this.#dragForgotten = true;
    this.own(() => {
      forgetDragWidget(this);
    });
  }

  /** Whether things can be dropped on the widget. */
  isAllowDrop(): boolean {
    return this.#allowDrop;
  }

  /**
   * Sets what the widget takes when it allows drops: "any", "widgets" (a
   * dragged widget) or "files" (from Filer or the desktop).
   *
   * @wren-design
   */
  dropFilter(value: DropFilter): this {
    this.#dropFilter = value;
    if (this.#allowDrop) setDropTarget(this, value);
    return this;
  }

  /** What the widget takes when it allows drops. */
  getDropFilter(): DropFilter {
    return this.#dropFilter;
  }

  /** Stops a drag of this widget, if one runs: its target hears it leave, and
   *  DragEnd says it was not dropped. */
  cancelDrag(): this {
    cancelDragOf(this);
    return this;
  }

  /**
   * A drag of the widget began (it was pressed and moved). Set its dragData
   * here; e.preventDefault() stops the drag.
   *
   * @wren-design
   */
  onDragStart(handler: (e: DragStartSample) => void): this {
    onDragHandler(this, "start", handler);
    return this;
  }

  /**
   * A dragged widget is over this one (it allows drops): e.state is "enter",
   * "over" or "leave".
   *
   * A Wren block hears the newest of a burst of "over" moves; an enter or a
   * leave is never merged away.
   *
   * @wren-design
   * @wren-coalesce state=over
   */
  onDragOver(handler: (e: DragOverSample) => void): this {
    onDragHandler(this, "over", handler);
    return this;
  }

  /**
   * Something was dropped on the widget (it allows drops): e.data is what a
   * dragged widget carried (e.dragSource is the widget), or e.paths the files
   * from Filer; e.x and e.y say where.
   *
   * @wren-design
   */
  onDrop(handler: (e: DropSample) => void): this {
    onDragHandler(this, "drop", handler);
    return this;
  }

  /**
   * A drag of the widget ended: e.dropped says whether something took it,
   * e.target what.
   *
   * @wren-design
   */
  onDragEnd(handler: (e: DragEndSample) => void): this {
    onDragHandler(this, "end", handler);
    return this;
  }

  /** Sets the widget's place in the Tab order; -1 takes it out. */
  tabIndex(value: number | null): this {
    if (value === null) {
      const before = this.#focusableBeforeTabIndex;
      this.#focusableBeforeTabIndex = null;
      return this.semantics({ tabIndex: undefined, focusable: before?.value });
    }
    this.#focusableBeforeTabIndex ??= { value: this.state.semantics.focusable };
    return this.semantics({ tabIndex: value, focusable: value >= 0 });
  }

  /** The widget's place in the Tab order (-1: reachable only by a press), or null where none was set. */
  getTabIndex(): number | null {
    return this.state.semantics.tabIndex ?? null;
  }

  /** Whether the widget was focusable before `tabIndex` set it, to put back. */
  #focusableBeforeTabIndex: { readonly value: boolean | undefined } | null = null;

  /**
   * The user clicked the widget (or pressed Enter or Space on it).
   *
   * @wren-design
   */
  onClick(
    handler:
      | ((sample: PressSample) => WidgetEventResponse)
      | ((sample: PressSample) => void)
      | ((sample: PressSample) => Promise<void>),
  ): this {
    return this.onPressEvent((event) => {
      // The release that ended a drag is part of the drag, not a click.
      if (swallowsClick(this)) return;
      let requested: WidgetEventResponse | undefined;
      const sample: PressSample = {
        ...publicPressEvent(event),
        activatedWindow: event.activatedWindow ?? false,
        ...event.bounds,
        x: event.clientX,
        y: event.clientY,
        ctrl: event.modifiers.ctrl,
        meta: event.modifiers.meta,
        alt: event.modifiers.alt,
        shift: event.modifiers.shift,
        preventDefault: () => {
          requested ??= { type: "prevent-default" };
        },
        consume: () => {
          requested = { type: "consume" };
        },
      };
      const environment = this.environment;
      const returned = handler(sample);
      if (returned instanceof Promise) {
        if (environment) environment.retirement.own(returned);
        else observeActionFailure(returned, "[widget] action rejected:");
        return requested;
      }
      return requested ?? returned;
    });
  }

  /**
   * The user double-clicked the widget.
   *
   * @wren-design
   */
  onDoubleClick(
    handler:
      | ((sample: PressSample) => WidgetEventResponse)
      | ((sample: PressSample) => void)
      | ((sample: PressSample) => Promise<void>),
  ): this {
    return this.onPressEvent((event) => {
      if (event.clickCount <= 1 || swallowsClick(this)) return;
      let requested: WidgetEventResponse | undefined;
      const sample: PressSample = {
        ...publicPressEvent(event),
        activatedWindow: event.activatedWindow ?? false,
        ...event.bounds,
        x: event.clientX,
        y: event.clientY,
        ctrl: event.modifiers.ctrl,
        meta: event.modifiers.meta,
        alt: event.modifiers.alt,
        shift: event.modifiers.shift,
        preventDefault: () => {
          requested ??= { type: "prevent-default" };
        },
        consume: () => {
          requested = { type: "consume" };
        },
      };
      const environment = this.environment;
      const returned = handler(sample);
      if (returned instanceof Promise) {
        if (environment) environment.retirement.own(returned);
        else observeActionFailure(returned, "[widget] action rejected:");
        return requested;
      }
      return requested ?? returned;
    });
  }

  #ownPressArmed = false;
  #ownPressTracked = false;

  #trackOwnPress(): void {
    if (this.#ownPressTracked) return;
    this.#ownPressTracked = true;
    uncaptured(() => {
      this.onPointer((event) => {
        if (event.phase === "down") this.#ownPressArmed = event.id === this.id;
      });
    });
  }

  /**
   * The user clicked directly on this widget (not a descendant) for a press
   * that began on this widget itself. Coordinates `x`/`y` are relative to this
   * widget's bounds.
   */
  onOwnClick(
    handler:
      | ((sample: PressSample) => WidgetEventResponse)
      | ((sample: PressSample) => void)
      | ((sample: PressSample) => Promise<void>),
  ): this {
    this.#trackOwnPress();
    return this.onClick((event) => {
      if (!this.#ownPressArmed || event.id !== this.id) return;
      return handler({
        ...event,
        x: Math.round(event.clientX - event.bounds.left),
        y: Math.round(event.clientY - event.bounds.top),
      });
    });
  }

  /**
   * The user double-clicked directly on this widget (not a descendant) for a
   * press that began on this widget itself. Coordinates `x`/`y` are relative
   * to this widget's bounds.
   */
  onOwnDoubleClick(
    handler:
      | ((sample: PressSample) => WidgetEventResponse)
      | ((sample: PressSample) => void)
      | ((sample: PressSample) => Promise<void>),
  ): this {
    this.#trackOwnPress();
    return this.onDoubleClick((event) => {
      if (!this.#ownPressArmed || event.id !== this.id) return;
      return handler({
        ...event,
        x: Math.round(event.clientX - event.bounds.left),
        y: Math.round(event.clientY - event.bounds.top),
      });
    });
  }

  /** A mouse button went down directly on this widget (not a descendant, and
   *  not during a drag). */
  onOwnMouseDown(handler: (e: MouseSample) => void): this {
    return this.#onOwnMouse("down", handler);
  }

  /** A mouse button came up directly on this widget (not a descendant, and
   *  not during a drag). */
  onOwnMouseUp(handler: (e: MouseSample) => void): this {
    return this.#onOwnMouse("up", handler);
  }

  /**
   * The mouse moved directly over this widget (not a descendant, and not
   * during a drag).
   *
   * A Wren block hears the newest of a burst of moves.
   *
   * @wren-coalesce
   */
  onOwnMouseMove(handler: (e: MouseSample) => void): this {
    return this.#onOwnMouse("move", handler);
  }

  #onOwnMouse(phase: "down" | "up" | "move", handler: (e: MouseSample) => void): this {
    return this.onPointer((event) => {
      if (event.id !== this.id || event.phase !== phase || dragging(this)) return;
      return deliverMouseSample(event, phase, event.bounds, handler);
    });
  }

  /** The user right-clicked the widget (or pressed the menu key on it). */
  onRightClick(
    handler:
      | ((sample: RightClickSample) => WidgetEventResponse)
      | ((sample: RightClickSample) => void)
      | ((sample: RightClickSample) => Promise<void>),
  ): this {
    return this.onContextPressEvent((sample) => {
      const environment = this.environment;
      const bounds = this.measure();
      const response = handler({
        x: sample.clientX,
        y: sample.clientY,
        ...bounds,
        bounds,
        modifiers: sample.modifiers,
      });
      if (response instanceof Promise) {
        if (environment) environment.retirement.own(response);
        else observeActionFailure(response, "[widget] action rejected:");
        return { type: "prevent-default" };
      }
      return response ?? { type: "prevent-default" };
    });
  }

  /** A scroll in this widget or a descendant changed: its content offset and
   * size. Scroll events bubble; use `onOwnScroll` for this widget alone. */
  onScroll(handler: (sample: ScrollSample) => void): this {
    return this.onScrollEvent((event) => {
      handler({ left: event.left, top: event.top, width: event.width, height: event.height });
    });
  }

  /**
   * This widget's own scroll changed. Descendant scrolls are ignored.
   *
   * A Wren block hears the newest of a burst of scrolls.
   *
   * @wren-coalesce
   */
  onOwnScroll(handler: (sample: ScrollSample) => void): this {
    return this.onScrollEvent((event) => {
      if (event.id !== this.id) return;
      handler({ left: event.left, top: event.top, width: event.width, height: event.height });
    });
  }

  /** A pointer entered, moved over, pressed, released or left the widget. */
  onPointer(
    handler: ((sample: PointerSample) => WidgetEventResponse) | ((sample: PointerSample) => void),
  ): this {
    return this.onPointerEvent(handler);
  }

  /** Key strokes on this widget or anything inside it (keys bubble from the
   *  focused widget), as immutable values. Return a response to consume. */
  onKeyStroke(
    handler:
      | ((sample: KeyStrokeSample) => WidgetEventResponse)
      | ((sample: KeyStrokeSample) => void),
  ): this {
    return this.onKeyEvent((event) =>
      handler({
        kind: event.kind,
        key: event.key,
        code: event.code,
        keyCode: event.keyCode ?? 0,
        location: event.location ?? 0,
        repeat: event.repeat,
        composing: event.composing,
        inText: event.inText ?? false,
        inLocalControl: event.inLocalControl ?? false,
        shift: event.modifiers.shift,
        ctrl: event.modifiers.ctrl,
        alt: event.modifiers.alt,
        meta: event.modifiers.meta,
      }),
    );
  }

  /**
   * A key went down on this widget or one inside it.
   *
   * @wren-design
   * @wren-hold key
   */
  onKeyDown(handler: (e: KeySample) => void): this {
    return this.#onKey("down", handler);
  }

  /**
   * A key came up on this widget or one inside it.
   *
   * @wren-design
   */
  onKeyUp(handler: (e: KeySample) => void): this {
    return this.#onKey("up", handler);
  }

  #onKey(kind: "down" | "up", handler: (e: KeySample) => void): this {
    return this.onKeyStroke((stroke) => {
      if (stroke.kind !== kind) return;
      let response: WidgetEventResponse | undefined;
      handler({
        ...stroke,
        preventDefault: () => void (response = { type: "prevent-default" }),
        consume: () => void (response = { type: "consume" }),
      });
      return response;
    });
  }

  /**
   * A mouse button went down over this widget (or one inside it).
   *
   * @wren-design
   */
  onMouseDown(handler: (e: MouseSample) => void): this {
    return this.#onMouse("down", handler);
  }

  /**
   * A mouse button came up over this widget (or one inside it).
   *
   * @wren-design
   */
  onMouseUp(handler: (e: MouseSample) => void): this {
    return this.#onMouse("up", handler);
  }

  /**
   * The mouse moved over this widget (or one inside it).
   *
   * A Wren block hears the newest of a burst of moves.
   *
   * @wren-design
   * @wren-coalesce
   */
  onMouseMove(handler: (e: MouseSample) => void): this {
    return this.#onMouse("move", handler);
  }

  #onMouse(phase: "down" | "up" | "move", handler: (e: MouseSample) => void): this {
    return this.onPointer((event) => {
      if (event.phase !== phase || dragging(this)) return;
      // Its own event carries its bounds; a descendant's is measured here.
      const at = event.id === this.id ? event.bounds : this.#boundsOr(event.bounds);
      return deliverMouseSample(event, phase, at, handler);
    });
  }

  #boundsOr(fallback: Rect): Rect {
    if (this.lifecycle !== "mounted") return fallback;
    try {
      return this.measure();
    } catch {
      return fallback;
    }
  }

  /**
   * The focus came to this widget (or one inside it).
   *
   * @wren-design
   */
  onFocus(handler: () => void): this {
    return this.onFocusEvent((event) => {
      if (event.focused) handler();
    });
  }

  /**
   * The focus left this widget (or one inside it).
   *
   * @wren-design
   */
  onBlur(handler: () => void): this {
    return this.onFocusEvent((event) => {
      if (!event.focused) handler();
    });
  }

  /** Focus entering (true) or leaving (false) this widget or a descendant. */
  onFocusChange(handler: (focused: boolean) => void): this {
    return this.onFocusEvent((event) => {
      handler(event.focused);
    });
  }

  /** Report entry and exit without exposing the renderer's native event. */
  onHoverChange(handler: (hovered: boolean, sample: HoverSample) => void): this {
    return this.onPointer((event) => {
      if (event.phase !== "enter" && event.phase !== "leave") return;
      handler(event.phase === "enter", { x: event.clientX, y: event.clientY });
    });
  }

  /** A pointer pressed the widget: which button, where, and the modifier keys. */
  onPointerPress(
    handler:
      | ((sample: PointerPressSample) => WidgetEventResponse)
      | ((sample: PointerPressSample) => void)
      | ((sample: PointerPressSample) => Promise<void>),
  ): this {
    return this.onPointer((event) => {
      if (event.phase !== "down") return;
      let response: WidgetEventResponse | undefined;
      const sample: PointerPressSample = {
        ...event,
        ...event.bounds,
        ctrl: event.modifiers.ctrl,
        meta: event.modifiers.meta,
        alt: event.modifiers.alt,
        shift: event.modifiers.shift,
        preventDefault: () => {
          response ??= { type: "prevent-default" };
        },
        consume: () => {
          response = { type: "consume" };
        },
      };
      const environment = this.environment;
      const returned = handler(sample);
      if (returned instanceof Promise) {
        if (environment) environment.retirement.own(returned);
        else observeActionFailure(returned, "[widget] action rejected:");
        return response;
      }
      return response ?? returned;
    });
  }

  /** The user turned the mouse wheel (or scrolled a trackpad) over the widget. */
  onWheel(
    handler: ((sample: WheelSample) => WidgetEventResponse) | ((sample: WheelSample) => void),
  ): this {
    return this.onWheelEvent(handler);
  }

  /**
   * The widget's laid-out size changed — or, since the event bubbles, the
   * size of a descendant that is watched too: the sample's `id` says whose.
   *
   * A Wren block hears the newest size of each widget in a burst.
   *
   * @wren-coalesce per=id
   */
  onResize(
    handler: ((sample: ResizeSample) => WidgetEventResponse) | ((sample: ResizeSample) => void),
  ): this {
    return this.onResizeEvent(handler);
  }

  /**
   * This widget's own laid-out size changed (never a descendant's).
   *
   * A Wren block hears the newest size in a burst.
   *
   * @wren-coalesce per=id
   */
  onOwnResize(
    handler: ((sample: ResizeSample) => WidgetEventResponse) | ((sample: ResizeSample) => void),
  ): this {
    return this.onResizeEvent((sample) => (sample.id === this.id ? handler(sample) : undefined));
  }

  /** Calls `onShow` when the widget scrolls into view within `root` (by `marginPx`) and `onHide` when
   *  it leaves, or is taken out of the window (a long list's row scrolled far away). */
  observeVisibility(root: Widget, marginPx: number, onShow: () => void, onHide: () => void): this {
    let shown = false;
    const show = (visible: boolean) => {
      shown = visible;
      if (visible) onShow();
      else onHide();
    };
    this.onVisibilityEvent((event) => {
      show(event.visible);
    });
    (this.#takenOut ??= []).push(() => {
      if (shown) show(false);
    });
    return this.interactions({ visibility: { root: root.id, marginPx } });
  }

  /** Run once the widget is out of the window, unless it is moved or gone. */
  #takenOut: (() => void)[] | null = null;

  override _publishLifecycle(): void {
    super._publishLifecycle();
    const takenOut = this.#takenOut;
    if (this.lifecycle !== "detached" || !takenOut) return;
    queueMicrotask(() => {
      if (this.lifecycle === "detached") for (const run of takenOut) run();
    });
  }

  /** Something is being dragged over the widget, or was dropped on it. */
  onDrag(
    handler: ((sample: DragSample) => WidgetEventResponse) | ((sample: DragSample) => void),
  ): this {
    return this.onDragEvent(handler);
  }

  #handleReorderDrag(event: DragSample): WidgetEventResponse {
    if (event.phase === "start") {
      const host = this.#nearestReorderHost();
      if (!host || !host.#reorderOptions || !host.#reorderMime || !this.#reorderItemId) {
        return { type: "ignored" };
      }
      if (Widget.#reorderActive) Widget.#finishReorder(Widget.#reorderActive);
      const restore = { opacity: this.state.paint.opacity, cursor: this.state.paint.cursor };
      const active: ReorderActive = {
        pointerId: event.pointerId,
        sourceHost: host,
        sourceItem: this,
        sourceId: this.#reorderItemId,
        mime: host.#reorderMime,
        restore,
      };
      Widget.#reorderActive = active;
      active.holdTimer = setTimeout(() => {
        if (Widget.#reorderActive === active) Widget.#armReorder(active);
      }, REORDER_ARM_HOLD_MS);
      return { type: "prevent-default" };
    }

    const active = Widget.#reorderActive;
    if (!active || active.pointerId !== event.pointerId || active.sourceItem !== this) {
      return { type: "ignored" };
    }
    if (event.phase === "cancel") {
      Widget.#finishReorder(active);
      return { type: "consume" };
    }
    if (Math.hypot(event.deltaX, event.deltaY) < REORDER_ARM_DISTANCE) {
      if (event.phase === "end") Widget.#finishReorder(active);
      return { type: "prevent-default" };
    }
    Widget.#armReorder(active);
    const drop = Widget.#dropAt(active, event.clientX, event.clientY);
    Widget.#showReorderDrop(active, drop);
    if (event.phase === "move") return { type: "prevent-default" };

    Widget.#finishReorder(active);
    if (!drop) return { type: "consume" };
    const host = drop.host;
    if (!host.#reorderOptions) return { type: "consume" };
    if (host === active.sourceHost) {
      if (drop.id && drop.id !== active.sourceId) {
        const move = { item: active.sourceId, target: drop.id, after: drop.after };
        for (const handler of host.#itemReorderHandlers.snapshot()) handler(move);
      }
    } else {
      const move = { item: active.sourceId, target: drop.id, after: drop.after };
      for (const handler of host.#itemAdoptHandlers.snapshot()) handler(move);
    }
    return { type: "consume" };
  }

  #nearestReorderHost(): Widget | null {
    for (let current = this.parent; current; current = current.parent) {
      if (current instanceof Widget && current.#reorderOptions) return current;
    }
    return null;
  }

  static #dropAt(active: ReorderActive, x: number, y: number): ReorderDrop | undefined {
    const hosts: Widget[] = [];
    for (const host of Widget.#reorderHosts) {
      if (host.lifecycle !== "mounted" || host.#reorderMime !== active.mime) continue;
      if (host !== active.sourceHost && host.#itemAdoptHandlers.size === 0) continue;
      const bounds = host.measure();
      if (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) continue;
      hosts.push(host);
    }
    hosts.sort((host) => (host === active.sourceHost ? 1 : -1));
    for (const host of hosts) {
      for (const item of host.#reorderItems()) {
        const bounds = item.measure();
        if (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) continue;
        const axis = host.#reorderOptions?.axis ?? "x";
        const after =
          axis === "y" ? y >= bounds.top + bounds.height / 2 : x >= bounds.left + bounds.width / 2;
        return { host, item, id: item.#reorderItemId, after };
      }
      if (host !== active.sourceHost) return { host, item: null, id: null, after: true };
    }
    return undefined;
  }

  #reorderItems(): Widget[] {
    const items: Widget[] = [];
    const visit = (node: WidgetNode): void => {
      for (const child of node.childNodes) {
        if (!(child instanceof Widget)) continue;
        if (child !== this && child.#reorderOptions) continue;
        if (child.#reorderItemId !== null) items.push(child);
        else visit(child);
      }
    };
    visit(this);
    return items;
  }

  static #showReorderDrop(active: ReorderActive, drop: ReorderDrop | undefined): void {
    // A foreign drag past the last item appends (target null): the line
    // goes after the strip's last item, so the end is visibly a place too.
    const item = drop?.item ?? (drop ? drop.host.#reorderItems().at(-1) : undefined);
    const after = drop?.item ? drop.after : true;
    if (
      active.visual &&
      drop &&
      item === active.visual.item &&
      after === active.visual.after &&
      (drop.host.#reorderOptions?.axis ?? "x") === active.visual.axis
    ) {
      active.drop = drop;
      return;
    }
    Widget.#clearReorderDrop(active);
    active.drop = drop;
    if (!drop || !item) return;
    const axis = drop.host.#reorderOptions?.axis ?? "x";
    const restore: ReorderBorders = {
      borderTop: item.state.paint.borderTop,
      borderRight: item.state.paint.borderRight,
      borderBottom: item.state.paint.borderBottom,
      borderLeft: item.state.paint.borderLeft,
    };
    const edge = { width: 2, color: colorPaint(accentColor(0.95)), pattern: "solid" as const };
    item.paint(
      axis === "y"
        ? after
          ? { borderBottom: edge }
          : { borderTop: edge }
        : after
          ? { borderRight: edge }
          : { borderLeft: edge },
    );
    active.visual = { item, axis, after, restore };
  }

  static #clearReorderDrop(active: ReorderActive): void {
    const visual = active.visual;
    if (!visual) return;
    if (visual.item.lifecycle !== "disposed") visual.item.paint(visual.restore);
    active.visual = undefined;
  }

  static #armReorder(active: ReorderActive): void {
    if (active.armed) return;
    active.armed = true;
    if (active.holdTimer !== undefined) {
      clearTimeout(active.holdTimer);
      active.holdTimer = undefined;
    }
    if (active.sourceItem.lifecycle !== "disposed") {
      active.sourceItem.paint({ opacity: 0.4, cursor: "grabbing" });
    }
  }

  static #finishReorder(active: ReorderActive): void {
    if (active.holdTimer !== undefined) {
      clearTimeout(active.holdTimer);
      active.holdTimer = undefined;
    }
    Widget.#clearReorderDrop(active);
    if (active.sourceItem.lifecycle !== "disposed") active.sourceItem.paint(active.restore);
    active.drop = undefined;
    if (Widget.#reorderActive === active) Widget.#reorderActive = null;
  }

  /** The typography with `changes` applied: a key set to undefined goes,
   *  and a typography left with no keys is none. */
  #typography(changes: Partial<NonNullable<PaintState["typography"]>>): this {
    const merged: Record<string, unknown> = { ...this.state.paint.typography, ...changes };
    const next = Object.fromEntries(Object.entries(merged).filter(([, v]) => v !== undefined));
    return this.paint({
      typography: Object.keys(next).length
        ? (next as NonNullable<PaintState["typography"]>)
        : undefined,
    });
  }

  /** A caller's look for a state (`hover`, `active`…): laid over the
   *  widget's own, so the widget restyling itself keeps it. */
  #stateStyle(state: keyof NamedPaintStates, style: Style): this {
    const overrides = this.paintStateOverrides();
    return this.setStateOverrides({
      ...overrides,
      [state]: layerRefinement(overrides[state], styleRefinement(style)),
    });
  }

  /** A widget's own look for one of its states (set as it builds or
   *  restyles itself): a caller's `hover`, `active`… go over it and stay
   *  through a later restyle. What `style` sets merges into the state's own. */
  protected paintState(state: keyof NamedPaintStates, style: Style): this {
    const own = this.ownPaintStates();
    return this.paint({
      states: { ...own, [state]: layerRefinement(own[state], styleRefinement(style)) },
    });
  }
}

/** An axis Fixed at `size`, keeping the min and max it had. */
function fixedAt(current: AxisSizing | undefined, size: number): AxisSizing {
  return Sizing.fixed(size, { min: current?.min, max: current?.max });
}

/** A length in pixels (0 for anything else). */
function pixels(value: Length | undefined): number {
  return value?.unit === "px" ? value.value : 0;
}
