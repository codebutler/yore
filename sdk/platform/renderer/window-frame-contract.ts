// Renderer-neutral contract for an application window frame.
//
// The browser frame, titlebar controls, and pointer mechanics are renderer
// details. The window manager sees only these options, value events, and
// commands. In particular, this module contains no element, event, style
// sheet, or other browser-owned type.

export type WindowFrameDispose = () => void;

export interface WindowFrameRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** A CSS-compatible authored length accepted by the existing window API. */
export type WindowFrameLength = number | string | null;

export interface WindowFrameGeometry {
  readonly left?: WindowFrameLength;
  readonly top?: WindowFrameLength;
  readonly width?: WindowFrameLength;
  readonly height?: WindowFrameLength;
  readonly zIndex?: WindowFrameLength;
}

declare const windowFrameStyleResource: unique symbol;

/**
 * An opaque reference to one renderer-owned bundle of application styles.
 * The DOM renderer is responsible for minting and resolving these values;
 * the window protocol never transports individual native style sheets.
 */
export interface WindowFrameStyleResource {
  readonly id: string;
  readonly [windowFrameStyleResource]: true;
}

/** The complete configuration currently accepted by the window frame host. */
export interface WindowFrameOptions {
  readonly name: string;
  readonly label?: string;
  readonly labelSuffix?: string;
  readonly group?: string;
  readonly groupLead?: boolean;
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

  readonly noResize?: boolean;
  readonly resizeY?: boolean;
  readonly noClose?: boolean;
  readonly noMinimize?: boolean;
  readonly noMaximize?: boolean;
  readonly noTitlebar?: boolean;
  readonly dragAnywhere?: boolean;
  readonly noActivate?: boolean;
  readonly noTaskButton?: boolean;
  readonly utility?: boolean;
  readonly compact?: boolean;
  readonly sticky?: boolean;
  readonly alwaysOnTop?: boolean;

  readonly minWidth?: number | "content";
  readonly minHeight?: number | "content";
  readonly aspectBody?: string;

  readonly document?: boolean;
  readonly documentIcon?: string;
  readonly skin?: string;
  readonly mobile?: boolean;

  readonly minimized?: boolean;
  readonly width?: number;
  readonly height?: number;
  readonly left?: number;
  readonly top?: number;

  /** Renderer-owned bundle adopted by the isolated application body. */
  readonly appStyles?: WindowFrameStyleResource;
}

/** Mount-time identity and persisted state represented by the frame host. */
export interface WindowFrameIdentity {
  readonly app: string;
  readonly classNames?: string;
  readonly instanceKey?: string | number | null;
  readonly trayId?: string;
  readonly startClosed?: boolean;
  readonly userClosed?: boolean;
}

/** Renderer-owned appearance and stacking policy for a mounted window. */
export interface WindowFrameAppearance {
  readonly clientDecorated?: boolean;
  readonly independentStack?: boolean;
  readonly detached?: boolean;
  readonly group?: string | null;
  readonly groupLead?: boolean;
  readonly independentClose?: boolean;
  readonly mobileClusterSeparator?: "subtle" | "strong" | null;
  readonly icon?: string | null;
  readonly iconImage?: string | null;
  readonly taskLabel?: string | null;
}

/** Read-only state exposed to programs without exposing the frame host. */
export interface WindowFrameState {
  readonly visible: boolean;
  readonly minimized: boolean;
  readonly active: boolean;
  readonly closed: boolean;
  readonly maximized?: boolean;
  readonly taskButtonHidden?: boolean;
  /** Value-level taskbar/workspace policy state. */
  readonly attention?: boolean;
  readonly offDesktop?: boolean;
}

/** The finite palette consumed by the paper window skin and note body. */
export interface WindowFramePaperPalette {
  readonly accent: string;
  readonly paper: string;
  readonly ink: string;
  readonly lineColor: string;
  readonly thumb: string;
}

/** Coordinates and cancellation for a window-level context-menu gesture. */
export interface WindowFrameContextSample {
  readonly clientX: number;
  readonly clientY: number;
  readonly preventDefault: () => void;
}

export interface WindowFrameKeyInfo {
  readonly key: string;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
  readonly inText: boolean;
  readonly inLocalControl?: boolean;
  readonly preventDefault: () => void;
}

export type WindowFrameKeyHandler = (event: WindowFrameKeyInfo) => boolean | void;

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
}

export interface WindowGestureEnd {
  readonly frame: WindowFrameRect;
}

export interface WindowResizeStart {
  readonly frame: WindowFrameRect;
}

export type WindowFrameIntent =
  | { readonly type: "close" }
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

export type WindowFramePositionClamp = (
  left: number,
  top: number,
) => {
  readonly left: number;
  readonly top: number;
};

/** A live policy source, sampled for each gesture step. */
export type WindowFrameBooleanSource = () => boolean;

/** Commands a renderer can execute for the frame host. */
export type WindowFrameCommand =
  | { readonly type: "configure"; readonly identity: WindowFrameIdentity }
  | { readonly type: "set-appearance"; readonly appearance: WindowFrameAppearance }
  | { readonly type: "set-owner"; readonly ownerId: number | null }
  | { readonly type: "detach" }
  | { readonly type: "reveal"; readonly sheetOwnsAppear: boolean }
  | { readonly type: "set-geometry"; readonly geometry: WindowFrameGeometry }
  | {
      readonly type: "move-to";
      readonly left: number;
      readonly top: number;
      readonly durationMs: number;
    }
  | { readonly type: "read-frame" }
  | { readonly type: "read-state" }
  | { readonly type: "set-geometry-persistence-key"; readonly key: string | null }
  | { readonly type: "set-paper-color"; readonly colorId: string | null }
  | { readonly type: "read-paper-color" }
  | { readonly type: "set-paper-palette"; readonly palette: WindowFramePaperPalette }
  | { readonly type: "read-pinned" }
  | { readonly type: "set-pinned"; readonly pinned: boolean }
  | {
      readonly type: "on-context-menu";
      readonly handler: (sample: WindowFrameContextSample) => void;
    }
  | { readonly type: "set-visibility"; readonly visible: boolean }
  | { readonly type: "set-title"; readonly title: string | null }
  | { readonly type: "set-key-handler"; readonly handler: WindowFrameKeyHandler | null }
  | { readonly type: "begin-title-edit"; readonly edit: WindowFrameTitleEdit }
  | { readonly type: "set-body-size"; readonly width: number; readonly height: number }
  | { readonly type: "activate" }
  | { readonly type: "set-active"; readonly active: boolean }
  | { readonly type: "toggle-collapse" }
  | { readonly type: "set-drag-clamp"; readonly clamp: WindowFramePositionClamp | null }
  | {
      readonly type: "set-snap-to-grid";
      readonly source: WindowFrameBooleanSource | null;
    };

export type WindowFrameCommandResult =
  | { readonly type: "none" }
  | { readonly type: "frame"; readonly frame: WindowFrameRect }
  | { readonly type: "state"; readonly state: WindowFrameState }
  | { readonly type: "paper-color"; readonly colorId: string | null }
  | { readonly type: "pinned"; readonly pinned: boolean }
  | { readonly type: "dispose"; readonly dispose: WindowFrameDispose }
  | { readonly type: "completion"; readonly completion: Promise<void> }
  | { readonly type: "title-edit"; readonly dispose: WindowFrameDispose };

export type WindowFrameCommandHandler = (command: WindowFrameCommand) => WindowFrameCommandResult;

export type WindowFrameEventSink = (event: WindowFrameEvent) => void;
