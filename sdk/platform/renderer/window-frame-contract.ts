// Renderer-neutral contract for an application window frame.
//
// The browser frame, titlebar controls, and pointer mechanics are renderer
// details. The window manager sees only these options, value events, and
// commands. In particular, this module contains no element, event, style
// sheet, or other browser-owned type.

import type { WindowResizeEdge } from "./window-resize.ts";
import type {
  RenderSnapshot,
  RgbColor,
  WidgetEventResponse,
  WidgetId,
  WidgetKind,
  WindowFramePaperAppearance,
} from "./types.ts";
import type { CanvasPixels } from "./canvas-values-contract.ts";
export type { WindowFramePaperAppearance, WindowFramePaperPalette } from "./types.ts";

export type WindowFrameDispose = () => void;

/** A window frame's place and size on the desktop, in pixels. */
export interface WindowFrameRect {
  /** The frame's left edge. */
  readonly left: number;
  /** The frame's top edge. */
  readonly top: number;
  /** The frame's width. */
  readonly width: number;
  /** The frame's height. */
  readonly height: number;
}

/** A frame length in target-coordinate pixels or as a percentage of the
 * target containing extent. Null clears authored geometry to the host default. */
export type WindowFrameLength =
  | number
  | { readonly unit: "percent"; readonly value: number }
  | null;

export interface WindowFrameGeometry {
  readonly left?: WindowFrameLength;
  readonly top?: WindowFrameLength;
  readonly width?: WindowFrameLength;
  readonly height?: WindowFrameLength;
  readonly zIndex?: number | null;
}

/** Complete authored frame geometry. Null means the host default is in use. */
export interface WindowFrameAuthoredGeometry {
  readonly left: WindowFrameLength;
  readonly top: WindowFrameLength;
  readonly width: WindowFrameLength;
  readonly height: WindowFrameLength;
  readonly zIndex: number | null;
}

const lengthGeometryKeys = ["left", "top", "width", "height"] as const;

/** Validates a complete geometry patch before host mutation. Omitted fields
 * are no-ops; an explicitly present undefined is the legacy spelling of reset
 * and is canonicalized to null. */
export function normalizeWindowFrameGeometry(geometry: WindowFrameGeometry): WindowFrameGeometry {
  const normalized: {
    left?: WindowFrameLength;
    top?: WindowFrameLength;
    width?: WindowFrameLength;
    height?: WindowFrameLength;
    zIndex?: number | null;
  } = {};
  for (const key of lengthGeometryKeys) {
    if (!Object.prototype.hasOwnProperty.call(geometry, key)) continue;
    const value: unknown = geometry[key] ?? null;
    if (value !== null) {
      if (
        typeof value !== "number" &&
        (typeof value !== "object" ||
          !("unit" in value) ||
          value.unit !== "percent" ||
          !("value" in value) ||
          typeof value.value !== "number")
      )
        throw new Error(`Unsupported frame ${key} length`);
      const number = typeof value === "number" ? value : value.value;
      if (typeof number !== "number") throw new Error(`Unsupported frame ${key} length`);
      if (!Number.isFinite(number)) throw new Error(`Frame ${key} must be finite`);
      if ((key === "width" || key === "height") && number < 0)
        throw new Error(`Frame ${key} must be nonnegative`);
      normalized[key] = typeof value === "number" ? value : { unit: "percent", value: number };
    } else normalized[key] = null;
  }
  if (Object.prototype.hasOwnProperty.call(geometry, "zIndex")) {
    const zIndex = geometry.zIndex ?? null;
    if (zIndex !== null && (!Number.isFinite(zIndex) || !Number.isInteger(zIndex)))
      throw new Error("Frame zIndex must be a finite integer");
    normalized.zIndex = zIndex;
  }
  return normalized;
}

export function resolveWindowFrameLength(
  value: WindowFrameLength | undefined,
  containingExtent: number,
): number | null | undefined {
  if (value === null || value === undefined || typeof value === "number") return value;
  const resolved = (value.value * containingExtent) / 100;
  if (!Number.isFinite(resolved)) throw new Error("Resolved frame length must be finite");
  return resolved;
}

/**
 * An opaque reference to one renderer-owned bundle of application styles.
 * The DOM renderer is responsible for minting and resolving these values;
 * the window protocol never transports individual native style sheets.
 */
/** The complete configuration currently accepted by the window frame host. */
export interface WindowFrameOptions {
  readonly name: string;
  readonly label?: string;
  readonly labelSuffix?: string;
  readonly group?: string;
  readonly groupLead?: boolean;
  /** Keep subordinate members visible when the application stacks its group on phones. */
  readonly mobileGroupStack?: boolean;
  /** Show the close control on a subordinate cluster member. */
  readonly independentClose?: boolean;
  /** Mobile separator rendered between stacked cluster members. */
  readonly mobileClusterSeparator?: "subtle" | "strong";
  readonly minId?: string;
  readonly dockTo?: string;
  readonly dockSide?: "top" | "bottom" | "left" | "right";
  readonly dockAlign?: "start" | "center" | "end";
  readonly dockFitHeight?: boolean | string;
  readonly dockFitWidth?: boolean;

  /** Dialog chrome and size policy, independent of modality/ownership. */
  readonly dialog?: "alert" | "resizable" | "floating";
  /** A parent-attached sheet has no titlebar and leaves a viewport margin. */
  readonly sheet?: boolean;
  readonly noResize?: boolean;
  readonly resizeY?: boolean;
  readonly noClose?: boolean;
  readonly noMinimize?: boolean;
  readonly noMaximize?: boolean;
  readonly noCollapse?: boolean;
  readonly noTitlebar?: boolean;
  readonly dragAnywhere?: boolean;
  readonly noActivate?: boolean;
  /** It comes in front without the keyboard, which it gets once the user goes
   *  to it. */
  readonly opensInactive?: boolean;
  readonly noTaskButton?: boolean;
  readonly utility?: boolean;
  readonly compact?: boolean;
  readonly sticky?: boolean;
  readonly alwaysOnTop?: boolean;

  readonly minWidth?: number | "content";
  /** How wide an alert may get for what is in it: 440 unless it says, and
   *  never as wide as the desktop. */
  readonly maxWidth?: number;
  readonly minHeight?: number | "content";
  readonly aspectBody?: string;

  readonly document?: boolean;
  readonly documentIcon?: string;
  readonly paper?: boolean;
  readonly mobile?: boolean;

  readonly minimized?: boolean;
  readonly width?: number;
  readonly height?: number;
  readonly left?: number;
  readonly top?: number;
}

/** Validate the numeric geometry admitted by an initial Window snapshot.
 * Mount-time options intentionally remain narrower than geometry commands. */
export function validateWindowFrameInitialGeometry(options: WindowFrameOptions): void {
  if (options.paper !== undefined && typeof options.paper !== "boolean")
    throw new Error("window frame paper option must be boolean");
  if (options.dialog !== undefined && !["alert", "resizable", "floating"].includes(options.dialog))
    throw new Error("window frame dialog option must be alert, resizable, or floating");
  if (options.mobileGroupStack !== undefined && typeof options.mobileGroupStack !== "boolean")
    throw new Error("window frame mobileGroupStack option must be boolean");
  if (options.sheet !== undefined && typeof options.sheet !== "boolean")
    throw new Error("window frame sheet option must be boolean");
  const geometry: {
    left?: WindowFrameLength;
    top?: WindowFrameLength;
    width?: WindowFrameLength;
    height?: WindowFrameLength;
  } = {};
  for (const key of lengthGeometryKeys) {
    const value = options[key];
    if (value === undefined) continue;
    if (typeof value !== "number") throw new Error(`Initial frame ${key} must be numeric`);
    geometry[key] = value;
  }
  normalizeWindowFrameGeometry(geometry);
}

/** Preflight every Window embedded in a retained snapshot before realization. */
export function validateWindowFrameSnapshotGeometry(snapshot: RenderSnapshot): void {
  if (snapshot.state.content.windowFrame)
    validateWindowFrameInitialGeometry(snapshot.state.content.windowFrame);
  for (const child of snapshot.children) validateWindowFrameSnapshotGeometry(child);
}

function copyPaperColor(value: unknown, name: string, opaque = false): RgbColor {
  if (!value || typeof value !== "object")
    throw new Error(`window paper ${name} must be a valid${opaque ? " opaque" : ""} RGB color`);
  const rgb: unknown = "rgb" in value ? value.rgb : undefined;
  const opacity = "opacity" in value ? value.opacity : undefined;
  if (!Array.isArray(rgb))
    throw new Error(`window paper ${name} must be a valid${opaque ? " opaque" : ""} RGB color`);
  const channels: readonly unknown[] = rgb;
  const red = channels[0],
    green = channels[1],
    blue = channels[2];
  if (
    channels.length !== 3 ||
    typeof red !== "number" ||
    typeof green !== "number" ||
    typeof blue !== "number" ||
    typeof opacity !== "number" ||
    !Number.isFinite(red) ||
    red < 0 ||
    red > 255 ||
    !Number.isFinite(green) ||
    green < 0 ||
    green > 255 ||
    !Number.isFinite(blue) ||
    blue < 0 ||
    blue > 255 ||
    !Number.isFinite(opacity) ||
    opacity < 0 ||
    opacity > 1 ||
    (opaque && opacity !== 1)
  )
    throw new Error(`window paper ${name} must be a valid${opaque ? " opaque" : ""} RGB color`);
  return Object.freeze({
    rgb: Object.freeze([red, green, blue] as const),
    opacity,
  });
}

/** Validate and own one coherent paper appearance before retained mutation. */
export function copyWindowFramePaperAppearance(value: unknown): WindowFramePaperAppearance {
  if (!value || typeof value !== "object")
    throw new Error("window paper appearance must be an object");
  const colorId = "colorId" in value ? value.colorId : undefined;
  const palette = "palette" in value ? value.palette : undefined;
  if (colorId !== null && typeof colorId !== "string")
    throw new Error("window paper color id must be a string or null");
  if (!palette || typeof palette !== "object") throw new Error("window paper palette is required");
  const accent = "accent" in palette ? palette.accent : undefined;
  const paper = "paper" in palette ? palette.paper : undefined;
  const ink = "ink" in palette ? palette.ink : undefined;
  const lineColor = "lineColor" in palette ? palette.lineColor : undefined;
  const thumb = "thumb" in palette ? palette.thumb : undefined;
  return Object.freeze({
    colorId,
    palette: Object.freeze({
      accent: copyPaperColor(accent, "accent", true),
      paper: copyPaperColor(paper, "paper"),
      ink: copyPaperColor(ink, "ink"),
      lineColor: copyPaperColor(lineColor, "line color"),
      thumb: copyPaperColor(thumb, "thumb"),
    }),
  });
}

/** Own every paper appearance in a snapshot before a renderer mutates its tree. */
export function copyWindowFramePaperSnapshot(snapshot: RenderSnapshot): RenderSnapshot {
  // One read: an appearance may be a getter.
  const { windowPaper, ...content } = snapshot.state.content;
  if (windowPaper !== undefined && snapshot.kind !== "application-window")
    throw new Error("window paper appearance requires an application-window");
  let children: RenderSnapshot[] | null = null;
  for (let index = 0; index < snapshot.children.length; index++) {
    const child = snapshot.children[index] as RenderSnapshot;
    const copy = copyWindowFramePaperSnapshot(child);
    if (children) children.push(copy);
    else if (copy !== child) {
      children = snapshot.children.slice(0, index);
      children.push(copy);
    }
  }
  // A subtree with no paper appearance in it has nothing to own: it stays
  // the object it was, which the scene knows it by.
  if (windowPaper === undefined) return children ? { ...snapshot, children } : snapshot;
  return {
    ...snapshot,
    state: {
      ...snapshot.state,
      content: { ...content, windowPaper: copyWindowFramePaperAppearance(windowPaper) },
    },
    children: children ?? snapshot.children,
  };
}

/** Validate an exact application-body content size before host mutation. */
export function validateWindowFrameBodySize(width: number, height: number): void {
  if (!Number.isFinite(width) || width <= 0)
    throw new Error("Window body width must be finite and positive");
  if (!Number.isFinite(height) || height <= 0)
    throw new Error("Window body height must be finite and positive");
}

/** Mount-time identity and persisted state represented by the frame host. */
export interface WindowFrameIdentity {
  readonly app: string;
  readonly instanceKey?: string | number | null;
  readonly startClosed?: boolean;
  readonly userClosed?: boolean;
}

/** Limits on a window's content-area size, in pixels: what a guest program
 *  asks of its own window (a Wayland toplevel's min and max). 0 on an axis
 *  leaves it unbounded. */
export interface WindowContentSizeLimits {
  readonly minWidth: number;
  readonly minHeight: number;
  readonly maxWidth: number;
  readonly maxHeight: number;
}

/** How far past each side of its frame a window takes the pointer, in pixels. */
export interface WindowInputMargins {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** The most a window's input margin may be, in pixels: room to grab an edge
 *  by. Nothing shows there, so a wider one would take presses meant for what
 *  the user sees behind the window. */
export const MAX_INPUT_MARGIN = 32;

/** `margins` as far as a window may have them. */
export function boundedInputMargins(margins: WindowInputMargins | null): WindowInputMargins | null {
  if (!margins) return null;
  const side = (value: number) =>
    Number.isFinite(value) ? Math.min(MAX_INPUT_MARGIN, Math.max(0, value)) : 0;
  return {
    left: side(margins.left),
    top: side(margins.top),
    right: side(margins.right),
    bottom: side(margins.bottom),
  };
}

/** Renderer-owned appearance and stacking policy for a mounted window. */
/** How a window's frame and taskbar button look and stack; a field left out stays as it is. */
export interface WindowFrameAppearance {
  /** Whether the window draws its own title bar (the desktop draws none). */
  readonly clientDecorated?: ClientDecoration;
  /** Whether the window stacks on its own rather than with its group. */
  readonly independentStack?: boolean;
  /** Whether the window is detached from its group's cluster. */
  readonly detached?: boolean;
  /** The group of windows it belongs to (null: none). */
  readonly group?: string | null;
  /** Whether it leads its group (the group's taskbar button is its). */
  readonly groupLead?: boolean;
  /** Whether closing it leaves the rest of its group open. */
  readonly independentClose?: boolean;
  /** The rule between it and the window above it in a stacked (mobile) group. */
  readonly mobileClusterSeparator?: "subtle" | "strong" | null;
  /** Its icon: a `px-` glyph name (null: its app's). */
  readonly icon?: string | null;
  /** An image to use as its icon, by URL (null: none). */
  readonly iconImage?: string | null;
  /**
   * The window's own icon as pixels (a guest program's), shown where `iconImage` would be.
   *
   * @wren-ts-only A window icon as raw pixels is for programs that produce pixels themselves
   * (an emulator's guest windows); a Wren program names its icon with setIcon.
   */
  readonly iconPixels?: CanvasPixels | null;
  /** What its taskbar button says (null: its title). */
  readonly taskLabel?: string | null;
  /** Limits the frame's resize grip keeps the content area within (null: none). */
  readonly contentSizeLimits?: WindowContentSizeLimits | null;
  /**
   * How far past its frame the window takes the pointer (null: not at all), for one that
   * draws its own shadow and resizes by it; at most 32 pixels a side. In the browser's own windows what is drawn past
   * the frame takes the pointer by itself.
   */
  readonly inputMargins?: WindowInputMargins | null;
}

/** Complete accepted state projected by the semantic Window owner. */
export interface WindowFrameProjectionState {
  readonly visible: boolean;
  readonly minimized: boolean;
  readonly active: boolean;
  readonly closed: boolean;
  readonly collapsed: boolean;
  readonly maximized: boolean;
  readonly attention: boolean;
  /** Shared window-budget policy reports sustained main-thread stalls. */
  readonly notResponding: boolean;
  readonly offDesktop: boolean;
  readonly taskButtonHidden: boolean;
  readonly pinned: boolean;
  /** The window holds changes saved nowhere yet (an edited draft): its close
   *  control carries the unsaved mark and closing it asks first. */
  readonly unsaved: boolean;
}

export type WindowFramePresentationPart = Extract<
  WidgetKind,
  "window-titlebar" | "window-resize" | "window-collapse"
>;

/** Restrictive realized presentation derived from immutable frame intent and
 * one accepted state. Missing fields preserve authored presentation. */
export function windowFramePartPresentation(
  options: Pick<WindowFrameOptions, "paper">,
  state: Pick<WindowFrameProjectionState, "active">,
  part: WindowFramePresentationPart,
): { readonly hidden?: true; readonly opacity?: 0; readonly pointerEvents?: "none" } {
  if (options.paper !== true) return {};
  if (part === "window-collapse") return { hidden: true };
  if (state.active) return {};
  return part === "window-titlebar" ? { hidden: true } : { opacity: 0, pointerEvents: "none" };
}

/** Per-attachment monotonic input for a prepared Window realization. */
export interface WindowFrameProjectionInput {
  readonly id: WidgetId;
  readonly revision: number;
  readonly expectedAcceptedRevision: number;
  readonly state: Readonly<WindowFrameProjectionState>;
}

export interface PreparedWindowFrameProjection {
  /** Apply the prevalidated realization without public callbacks. */
  commit(this: void): void;
  /** Restore the prior accepted realization after a prepublication failure. */
  rollback(this: void): void;
  /** Publish presentation work; a superseded token is a successful no-op. */
  publish(this: void): void;
}

export interface WindowFrameRendererContract<TTree> {
  prepareWindowFrameProjection(
    tree: TTree,
    input: WindowFrameProjectionInput,
  ): PreparedWindowFrameProjection;
  /** Postcommit cleanup for renderer-owned generic/legacy input state only.
   * Explicit generic capture is released silently; tracked generic gestures
   * may publish their existing cancel fact. Migrated controls and focus are
   * owned by shared GUI coordinators. */
  releaseWindowLegacyInput(
    tree: TTree,
    input: {
      readonly id: WidgetId;
      readonly bodyOnly: boolean;
      /** Exact accepted frame projection whose unavailable subtree is retired. */
      readonly acceptedRevision: number;
    },
  ): void;
}

/** Where a window-level context-menu gesture landed, in window pixels. */
export interface WindowFrameContextSample {
  readonly x: number;
  readonly y: number;
  /** The right-click landed on the titlebar itself, its title included, not
   *  a caption button. Shared window policy offers the frame menu there. */
  readonly titlebar: boolean;
  /** It landed on a document window's title icon (the file's proxy), where
   *  shared window policy offers the file's path menu instead. */
  readonly titleIcon: boolean;
}

/** Answers a frame right-click: `prevent-default` keeps the desktop's own menu
 *  away, `consume` also keeps the click from the frame's other listeners. */
export type WindowFrameContextHandler = (
  sample: WindowFrameContextSample,
) => WidgetEventResponse | undefined;

export interface WindowFrameTitleEdit {
  readonly initial: string;
  readonly onCommit: (next: string) => void;
  readonly onCancel: () => void;
}

export interface WindowDragStart {
  readonly pointer: { readonly x: number; readonly y: number };
  readonly frame: WindowFrameRect;
}

export interface WindowDragMove {
  readonly frame: WindowFrameRect;
  readonly delta: { readonly x: number; readonly y: number };
  /** The device scale the renderer placed this step at
   *  (`windowDragPosition`): windows carried with it follow the same grid. */
  readonly scale: number;
}

export interface WindowGestureEnd {
  readonly frame: WindowFrameRect;
}

export interface WindowResizeStart {
  readonly frame: WindowFrameRect;
}

export type WindowFrameIntent =
  | { readonly type: "close"; readonly anchor?: WindowFrameRect }
  | { readonly type: "minimize" }
  | { readonly type: "maximize" }
  | { readonly type: "collapse" }
  | { readonly type: "snap-menu"; readonly anchor: WindowFrameRect }
  | { readonly type: "activate" }
  | { readonly type: "key-handler-changed" };

/** Value-only events emitted by the frame and its gesture controls. */
export type WindowFrameEvent =
  | { readonly type: "intent"; readonly intent: WindowFrameIntent }
  | { readonly type: "drag-start"; readonly gesture: WindowDragStart }
  | { readonly type: "drag-move"; readonly gesture: WindowDragMove }
  | { readonly type: "drag-end"; readonly gesture: WindowGestureEnd }
  | { readonly type: "resize-start"; readonly gesture: WindowResizeStart }
  | { readonly type: "resize-move"; readonly gesture: WindowGestureEnd }
  | { readonly type: "resize-end"; readonly gesture: WindowGestureEnd }
  | { readonly type: "geometry-settled"; readonly frame: WindowFrameRect };

/** Who decides how large a window is while it is resized: one that shows
 *  another program's picture is only as large as what that has drawn. The Skia
 *  renderer's; the DOM renderer refuses one. */
export interface WindowFramePacer {
  /** The window is wanted at `frame`: pulled by `edge`, or (null) by an
   *  animation. Answers where it is now; `waiting`: its next picture is still
   *  to come, and an animation goes no further until it is there. */
  frame(
    frame: WindowFrameRect,
    edge: WindowResizeEdge | null,
  ): { readonly frame: WindowFrameRect; readonly waiting: boolean };
  /** It was let go, or the animation is over. */
  end(): void;
}

export type WindowFramePositionClamp = (
  left: number,
  top: number,
) => {
  readonly left: number;
  readonly top: number;
};

/** What a window draws around itself: nothing, its whole frame with the shadow,
 *  or a frame whose shadow the desktop draws. */
export type ClientDecoration = boolean | "no-shadow";

/** A live policy source, sampled for each gesture step. */
export type WindowFrameBooleanSource = () => boolean;

/** How a group member moved by another window's drag presents its motion. */
export type WindowCarriedPhase = "carried" | "settling";

/** Commands a renderer can execute for the frame host. */
export type WindowFrameCommand =
  | { readonly type: "configure"; readonly identity: WindowFrameIdentity }
  | { readonly type: "set-appearance"; readonly appearance: WindowFrameAppearance }
  | { readonly type: "set-owner"; readonly ownerId: number | null }
  | { readonly type: "detach" }
  /** A group member moved by another window's drag: "carried" while that drag
   *  runs (it follows with no transition), "settling" for the glide into its
   *  final place, null once settled. */
  | { readonly type: "set-carried"; readonly phase: WindowCarriedPhase | null }
  /** The pointer, pressed at a place in the window's own content, moves the
   *  window from here on, as a press on its titlebar would (a window whose
   *  program draws its titlebar). Nothing when that pointer is not down. */
  | {
      readonly type: "begin-drag";
      readonly pointerId: number;
      readonly x: number;
      readonly y: number;
    }
  | { readonly type: "set-geometry"; readonly geometry: WindowFrameGeometry }
  | {
      readonly type: "move-to";
      readonly left: number;
      readonly top: number;
      readonly durationMs: number;
    }
  | { readonly type: "read-frame" }
  | { readonly type: "read-authored-geometry" }
  | {
      readonly type: "on-context-menu";
      readonly handler: WindowFrameContextHandler;
    }
  | { readonly type: "set-title"; readonly title: string | null }
  | { readonly type: "set-body-size"; readonly width: number; readonly height: number }
  | { readonly type: "activate" }
  | { readonly type: "set-drag-clamp"; readonly clamp: WindowFramePositionClamp | null }
  | { readonly type: "set-pacer"; readonly pacer: WindowFramePacer | null }
  | {
      readonly type: "set-snap-to-grid";
      readonly source: WindowFrameBooleanSource | null;
    };

export type WindowFrameCommandResult =
  | { readonly type: "none" }
  | { readonly type: "frame"; readonly frame: WindowFrameRect }
  | { readonly type: "authored-geometry"; readonly geometry: WindowFrameAuthoredGeometry }
  | { readonly type: "dispose"; readonly dispose: WindowFrameDispose }
  | { readonly type: "completion"; readonly completion: Promise<void> };

export type WindowFrameCommandHandler = (command: WindowFrameCommand) => WindowFrameCommandResult;

export type WindowFrameEventSink = (event: WindowFrameEvent) => void;
