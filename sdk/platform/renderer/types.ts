import type { WidgetId } from "./widget-id-contract.ts";
export type { WidgetId } from "./widget-id-contract.ts";
import type { LayoutState } from "./layout-state.ts";
export type { Length, Insets, LayoutState } from "./layout-state.ts";
import type { TypographyState, PaintState } from "./paint-contract.ts";
export type {
  BorderState,
  ShadowState,
  FocusRingPlacement,
  OutlineState,
  GradientStop,
  LinearGradientState,
  RepeatingGradientStop,
  RepeatingLinearGradientState,
  RadialGradientState,
  TransformState,
  MotionProperty,
  MotionState,
  AnimationState,
  PaintRefinementState,
  NamedPaintStates,
  TypographyState,
  PaintRecipe,
  EdgeStrokeState,
  PreviewState,
  PaintState,
} from "./paint-contract.ts";
import type { RgbColor, ThemeColor } from "./color-contract.ts";
export type { RgbColor, ThemeColor, AdaptiveColor } from "./color-contract.ts";
import type { Rect } from "./geometry-contract.ts";
export type { Rect } from "./geometry-contract.ts";
import type { PainterCommand } from "../drawing/recording-surface.ts";
import type { DrawingTarget, DrawingPicture } from "../drawing/thread.ts";
import type { EditorChrome } from "./editor-chrome-contract.ts";
import type {
  PrepareRichEditingHost,
  RichEditingHost,
  RichEditingTrace,
} from "./rich-editing-host.ts";
import type { EditingRequest, EditingPresentation, EditingPointerRun } from "./editing-contract.ts";
// Renderer-neutral retained UI protocol (#950).
//
// This vocabulary is deliberately closed and semantic. It must not grow
// generic tag, attribute, selector, class, style-property, or native-call
// operations. Concrete renderers choose native representation privately.

import type {
  RichTextAction,
  RichTextContextMenuSample,
  RichTextEmbedClick,
  RichTextHistoryStep,
  RichTextInputSample,
  RichTextPasteSample,
  RichTextPasteVerdict,
  RichTextProfile,
  RichTextResult,
  RichTextSelection,
} from "./rich-text-contract.ts";
import type {
  CodeEditorAction,
  CodeEditorBounds,
  CodeEditorHover,
  CodeEditorResult,
  CodeEditorSelection,
  CodeEditorState,
} from "./code-editor-contract.ts";
import type { MediaPlayerAction } from "./media-player-contract.ts";
import type {
  CheckExecutorConfig,
  CheckHostInputContract,
  CheckRendererContract,
} from "./check-control-contract.ts";
import type {
  SliderExecutionContract,
  SliderHostInputContract,
  SliderRendererContract,
} from "./slider-control-contract.ts";
import type { PdfHighlightPlacement, PdfPageState } from "./pdf-page-contract.ts";
import type { GlyphSpec } from "./glyph-contract.ts";
import type { WebViewMessage, WebViewSandbox } from "./web-view-contract.ts";
import {
  RENDERER_SNAPSHOT_ADMISSION,
  type RendererSnapshotAdmission,
} from "./renderer-admission.ts";
import { RENDERER_ROOT_RETIREMENT } from "../desktop-input-routing.ts";
import type {
  TerminalKey,
  TerminalMark,
  TerminalNotification,
  TerminalSearchResult,
  TerminalSurfaceAction,
  TerminalSurfaceSize,
  TerminalSurfaceReady,
  TerminalSurfaceState,
  TerminalViewport,
} from "./terminal-surface-contract.ts";
import type {
  ExternalDropFile,
  FileDragSnapshot,
  FileDropPoint,
} from "./file-transfer-contract.ts";
import type {
  VectorCanvasAction,
  VectorCanvasBounds,
  VectorCanvasDoubleClick,
  VectorCanvasPointerSample,
  VectorCanvasScene,
} from "./vector-canvas-contract.ts";
import type { WindowFrameOptions, WindowFrameRendererContract } from "./window-frame-contract.ts";
import type { KeyInput } from "../keyboard.ts";
import type { CanvasPixels, CanvasWorkerTransfer } from "./canvas-values-contract.ts";
export type { CanvasPixels, CanvasWorkerTransfer } from "./canvas-values-contract.ts";
import type {
  WindowFrameCommand,
  WindowFrameCommandResult,
  WindowFrameEvent,
} from "./window-frame-contract.ts";
export type {
  EngineSurfaceKind,
  EngineSurfaceLoad,
  EngineSurfaceLocation,
  EngineSurfaceLocationChange,
} from "./engine-surface-contract.ts";
export type { MediaPlayerAction, MediaPlayerTime } from "./media-player-contract.ts";
export type {
  InteractiveTerminalState,
  TerminalConsoleState,
  TerminalKey,
  TerminalMark,
  TerminalNotification,
  TerminalSearchResult,
  TerminalSurfaceAction,
  TerminalSurfaceOptions,
  TerminalSurfaceSize,
  TerminalSurfaceReady,
  TerminalSurfaceState,
  TerminalViewport,
} from "./terminal-surface-contract.ts";
export type {
  ExternalDropFile,
  FileDragSnapshot,
  FileDragRefusal,
  FileDragExport,
  FileDragEntry,
  FileDragSource,
  FileDropTarget,
} from "./file-transfer-contract.ts";

export type {
  RichTextAction,
  RichTextContextMenuSample,
  RichTextEmbedClick,
  RichTextEmbedInfo,
  RichTextFormatCommand,
  RichTextFormatState,
  RichTextInputSample,
  RichTextLinkInfo,
  RichTextPasteSample,
  RichTextPasteVerdict,
  RichTextProfile,
  RichTextRange,
  RichTextResult,
  RichTextSelection,
} from "./rich-text-contract.ts";
export type {
  CodeEditorAction,
  CodeEditorCollaborationId,
  CodeEditorCompletionMember,
  CodeEditorCompletionScope,
  CodeEditorCompletionSymbol,
  CodeEditorCompletionType,
  CodeEditorContextCompletion,
  CodeEditorContextOption,
  CodeEditorDataTip,
  CodeEditorDiagnostic,
  CodeEditorFoldRange,
  CodeEditorHighlight,
  CodeEditorInlayHint,
  CodeEditorSemanticModifier,
  CodeEditorSemanticToken,
  CodeEditorSemanticType,
  CodeEditorSignature,
  CodeEditorSignatureHelp,
  CodeEditorSignatureParameter,
  CodeEditorHistory,
  CodeEditorHistoryStep,
  CodeEditorHover,
  CodeEditorLanguage,
  CodeEditorResult,
  CodeEditorBounds,
  CodeEditorSelection,
  CodeEditorSelectionRange,
  CodeEditorState,
  CodeEditorTestMark,
  CodeEditorTextEdit,
} from "./code-editor-contract.ts";
export type {
  VectorCanvasAction,
  VectorCanvasBounds,
  VectorCanvasColorStop,
  VectorCanvasDoubleClick,
  VectorCanvasEffect,
  VectorCanvasHit,
  VectorCanvasHitKind,
  VectorCanvasModifiers,
  VectorCanvasNode,
  VectorCanvasPointerSample,
  VectorCanvasPaint,
  VectorCanvasPathPoint,
  VectorCanvasScene,
  VectorCanvasState,
  VectorCanvasStroke,
  VectorCanvasTextEdit,
  VectorCanvasTextEditor,
  VectorCanvasTransform,
} from "./vector-canvas-contract.ts";
export type { GlyphComposite, GlyphIcon, GlyphSpec } from "./glyph-contract.ts";
export type { WebViewMessage, WebViewSandbox } from "./web-view-contract.ts";
export type {
  WindowDragMove,
  WindowDragStart,
  WindowFrameBooleanSource,
  WindowFrameCommand,
  WindowFrameCommandHandler,
  WindowFrameCommandResult,
  WindowFrameAppearance,
  WindowFrameDispose,
  WindowFrameEvent,
  WindowFrameEventSink,
  WindowFrameGeometry,
  WindowFrameIdentity,
  WindowFrameIntent,
  WindowFrameLength,
  WindowFrameOptions,
  WindowFramePositionClamp,
  WindowFrameProjectionInput,
  WindowFrameProjectionState,
  WindowFrameRect,
  WindowFrameRendererContract,
  PreparedWindowFrameProjection,
  WindowFrameTitleEdit,
  WindowGestureEnd,
  WindowResizeStart,
} from "./window-frame-contract.ts";

/** The closed set of text styles (`Text.style`). */
export type TextStyle =
  | "body"
  | "inline"
  | "bold"
  | "code"
  | "codeBlock"
  | "caption"
  | "section"
  | "heading1"
  | "heading2"
  | "heading3"
  | "heading4"
  | "heading5"
  | "heading6";

export type WidgetKind =
  | "application-window"
  | "window-body"
  | "surface"
  | "window-close"
  | "window-minimize"
  | "window-maximize"
  | "window-collapse"
  | "window-resize"
  | "window-titlebar"
  | "window-title"
  | "window-title-label"
  | "box"
  | "row"
  | "column"
  | "grid"
  | "stack"
  | "scroll-view"
  | "text"
  | "icon"
  | "link"
  | "image"
  | "separator"
  | "badge"
  | "button"
  | "text-field"
  | "text-area"
  | "checkbox"
  | "radio"
  | "slider"
  | "progress"
  | "list"
  | "tree"
  | "popover"
  | "canvas"
  | "rich-text-editor"
  | "code-editor"
  | "media-player"
  | "web-view"
  | "engine-surface"
  | "terminal-surface"
  | "pdf-page"
  | "vector-canvas";

/** The colours of a paper window (a sticky note). */
export interface WindowFramePaperPalette {
  /** The title band and the frame's edge. */
  readonly accent: RgbColor;
  /** The sheet. */
  readonly paper: RgbColor;
  /** The text. */
  readonly ink: RgbColor;
  /** The ruled lines. */
  readonly lineColor: RgbColor;
  /** The scroll bar's thumb. */
  readonly thumb: RgbColor;
}

/** The paper a paper window is drawn on: its colour's id and its palette. */
export interface WindowFramePaperAppearance {
  /** The id of the paper's colour ("yellow"), or null for none. */
  readonly colorId: string | null;
  /** The colours it is drawn in. */
  readonly palette: WindowFramePaperPalette;
}

/** Native-canvas configuration that stays value-only in retained state. The
 * renderer owns the actual element and drawing surface; imperative callers
 * request that surface through CanvasSurfaceAction. */
/** `unclaimed` is a canvas whose mode is not chosen yet (the toolkit Canvas
 * claims lazily); a renderer lets it take one profile, once. `drawing` holds
 * persistent artwork painted with closed Painter commands. */
export type CanvasSurfaceProfile = "unclaimed" | "blit" | "drawing" | "worker" | "mirror";

export interface CanvasSurfaceState {
  /** Closed realization family claimed before the widget enters a renderer.
   * A backend may admit individual profiles without claiming Canvas/WebGL
   * parity. */
  readonly profile: CanvasSurfaceProfile;
  readonly width?: number;
  readonly height?: number;
  readonly fixed: boolean;
  readonly pixelated: boolean;
  /** Keep keyboard focus on an engine/game canvas when its owning window
   *  chrome receives pointer or focus activity. Realization stays private to
   *  the renderer; applications only declare the input policy. */
  readonly refocusWithinWindow?: boolean;
  /** Every pixel this canvas presents is fully opaque (a WebGL context made
   *  with `alpha: false`, an engine framebuffer). A PROMISE, not a request: a
   *  compositing renderer uses it to let the window hide the ones behind it,
   *  so a false claim leaves those windows frozen while still visible. */
  readonly opaque?: boolean;
}

/** What a worker binds to a transferred canvas surface. `offscreen` needs a
 *  real OffscreenCanvas (a 2D context, CanvasKit, an engine's own glue);
 *  `webgl` binds only WebGL through `openWorkerWebGL` (sdk/lib/webgl.ts),
 *  which a renderer without OffscreenCanvas can realize on its own surface;
 *  `webgl2` is the same for a WebGL2 context. `webgl-or-software` asks for a
 *  WebGL surface where the host has worker WebGL and accepts a software one
 *  where it has not: the worker then receives an OffscreenCanvas it may find
 *  no WebGL on, or a native pixel surface, and draws the pixels itself (a
 *  host without worker WebGL refuses plain `webgl`). */
export type CanvasWorkerContext = "offscreen" | "webgl" | "webgl2" | "webgl-or-software";

/** Active text-input state and IME candidate-window anchor rect reported by a
 *  text-accepting Canvas in its own CSS logical coordinates. */
export interface CanvasTextInputArea {
  readonly editable: boolean;
  readonly composing: boolean;
  readonly caret: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  } | null;
}

export type CanvasSurfaceAction =
  | { readonly type: "begin-drawing"; readonly width: number; readonly height: number }
  | { readonly type: "drawing-picture"; readonly value: DrawingPicture }
  | {
      readonly type: "set-backing";
      readonly width: number;
      readonly height: number;
    }
  | {
      readonly type: "transfer-to-worker";
      readonly width: number;
      readonly height: number;
      /** What the worker binds to the surface it receives. */
      readonly context: CanvasWorkerContext;
    }
  | { readonly type: "worker-frame-committed" }
  | {
      /** Show a live, scaled picture of another window (a taskbar preview).
       *  `frameId` is `Window.frameId()`. The renderer keeps that window's
       *  picture live while mirrored, even if it is minimized. */
      readonly type: "mirror-window";
      readonly frameId: WidgetId;
      readonly maxWidth: number;
      readonly maxHeight: number;
    }
  | { readonly type: "stop-mirror" }
  | {
      readonly type: "blit-pixels";
      readonly data: CanvasPixels;
      readonly x: number;
      readonly y: number;
      readonly dirty?: readonly [number, number, number, number];
      readonly destWidth?: number;
      readonly destHeight?: number;
    }
  | { readonly type: "draw"; readonly commands: readonly PainterCommand[] }
  | {
      readonly type: "read-pixels";
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
    }
  | { readonly type: "write-pixels"; readonly pixels: CanvasPixels }
  /** All of the artwork, or its upper-left `width` by `height` pixels. */
  | { readonly type: "encode-png"; readonly width?: number; readonly height?: number }
  | { readonly type: "decode-image"; readonly bytes: Uint8Array }
  | { readonly type: "request-pointer-lock" }
  | { readonly type: "exit-pointer-lock" }
  | { readonly type: "set-text-input-area"; readonly area: CanvasTextInputArea | null };

/** How one range of a widget's styled text differs from the widget's own
 *  typography. Every field is optional: an absent field inherits the
 *  widget's. `scale` multiplies the widget's font size; mixed sizes on one
 *  line share a baseline and the line is as tall as its tallest range. */
export interface TextRangeFormat {
  /** The range's weight: "normal", "bold", or a number (400 normal, 700 bold). */
  readonly weight?: "normal" | "bold" | number;
  /** The range is italic. */
  readonly italic?: boolean;
  /** Explicit slant takes precedence over the legacy italic flag. */
  readonly fontStyle?: "normal" | "italic" | "oblique";
  /** The range is underlined. */
  readonly underline?: boolean;
  /** How the underline is drawn: "dotted" (solid when absent). */
  readonly underlineStyle?: "dotted";
  /** The range is struck through. */
  readonly strike?: boolean;
  /** The range's text colour. */
  readonly foreground?: ThemeColor;
  /** The colour behind the range. */
  readonly background?: ThemeColor;
  /** Pad and round the background into a chip (inline code). */
  readonly chip?: boolean;
  /** The range's size, as a multiple of the widget's font size. */
  readonly scale?: number;
  /** The range's typeface role. */
  readonly family?: TypographyState["family"];
  /** How opaque the range is, 0 to 1. */
  readonly opacity?: number;
  /** The range is raised ("super") or lowered ("sub"). */
  readonly baseline?: "super" | "sub";
}

/** A link inside styled text: where it goes and how it looks while the
 *  pointer is over it. Ranges refer to it by index. */
export interface TextLinkState {
  /** The address the link opens. */
  readonly href: string;
  /** How the link's ranges look while the pointer is over them. */
  readonly hover?: TextRangeFormat;
}

/** One range of styled text. `start`/`end` are UTF-16 offsets into
 *  `StyledTextState.text`. An icon range covers exactly one U+FFFC and draws
 *  the named pixel icon in its place, sized to the text. */
export interface TextRangeState {
  /** Where the range starts: a UTF-16 offset into the text. */
  readonly start: number;
  /** Where the range ends (exclusive). */
  readonly end: number;
  /** How the range differs from the widget's own typography. */
  readonly format: TextRangeFormat;
  /** The link the range belongs to: an index into `links`. */
  readonly link?: number;
  /** The pixel icon the range draws in place of its one U+FFFC. */
  readonly icon?: string;
  /** A label set inside the icon (a badge run): the icon sized to the
   *  line, the label fitted inside it. */
  readonly badge?: TextBadgeState;
}

/** A badge's label: what it shows inside its icon, what it reads as aloud,
 *  and its colour (the range's foreground when absent). */
export interface TextBadgeState {
  /** The short text set inside the icon. */
  readonly label: string;
  /** What the badge reads as aloud. */
  readonly spoken: string;
  /** The label's colour; the range's foreground when absent. */
  readonly labelColor?: ThemeColor;
}

/** A widget's text as plain text plus sorted, non-overlapping styled
 *  ranges. Text outside every range is drawn in the widget's own style. */
export interface StyledTextState {
  /** The plain text. */
  readonly text: string;
  /** The styled ranges, sorted and non-overlapping. */
  readonly ranges: readonly TextRangeState[];
  /** The links the ranges refer to. */
  readonly links: readonly TextLinkState[];
}

export interface ContentState {
  /** Renderer-owned frame configuration for a semantic application window. */
  readonly windowFrame?: WindowFrameOptions;
  /** Concrete per-window paper color data, independent of native styling. */
  readonly windowPaper?: WindowFramePaperAppearance;
  /** Renderer-owned body surface configuration. */
  readonly surface?: SurfaceState;
  readonly text?: string;
  /** Styled ranges over `text` (runs, inline icons, links). Absent for
   *  plain text, which every renderer draws exactly as before. */
  readonly styledText?: StyledTextState;
  /** Leading title text, kept separate from semantic suffix children. */
  readonly windowTitleLabel?: string;
  /** Marks a pressable title pill (any app window's: a press opens the
   *  Command Palette). A press on it that never became a drag is reported
   *  as a press; its double-click is not the titlebar's maximize. */
  readonly documentTitle?: boolean;
  /** Marks a document window's title icon, the file's proxy: a right-click
   *  on it is reported as the icon's (`WindowFrameContextSample.titleIcon`). */
  readonly windowTitleIcon?: boolean;
  readonly elementId?: string;
  readonly headingLevel?: 1 | 2 | 3 | 4 | 5 | 6;
  /** What a `text` widget is: a block, a run in a line, a caption, a
   *  heading…; the renderer realizes the matching element at creation. */
  readonly textStyle?: TextStyle;
  readonly icon?: string;
  /** Destination of a semantic Link; activation goes through UiEnvironment.links. */
  readonly linkHref?: string;
  readonly glyph?: GlyphState;
  readonly imageSource?: string;
  readonly imageAlt?: string;
  readonly imageFit?: "contain" | "scale-down" | "cover" | "fill";
  /** Load the picture only once it is near the view. */
  readonly imageDeferred?: boolean;
  readonly mediaType?: "audio" | "video";
  readonly mediaSource?: string;
  readonly mediaVolume?: number;
  readonly mediaPlaybackRate?: number;
  readonly mediaMuted?: boolean;
  readonly mediaFit?: "contain" | "cover" | "fill";
  readonly mediaPixelated?: boolean;
  readonly webSource?: string;
  readonly webDocument?: string;
  /** Give an embedded document the desktop's page chrome in the host web engine. */
  readonly webDesktopChrome?: boolean;
  /** The program of the page may not use the network: nobody can use the page
   *  before its renderer hears of the links in it. */
  readonly webHeld?: boolean;
  /** What the page may do; absent, the page is not sandboxed. */
  readonly webSandbox?: WebViewSandbox;
  readonly richTextProfile?: RichTextProfile;
  /** A rich-text editor's HTML given before it was mounted (a form's Load
   *  sets it before the window shows): the renderer loads it on attach. */
  readonly richTextHtml?: string;
  readonly codeEditor?: CodeEditorState;
  readonly terminalSurface?: TerminalSurfaceState;
  readonly tooltip?: string;
  readonly canvasSurface?: CanvasSurfaceState;
  readonly pdfPage?: PdfPageState;
  readonly vectorCanvas?: VectorCanvasScene;
}

export interface SurfaceState {
  /** Keep the surface contents isolated from document CSS. */
  readonly shadow: boolean;
  /** Optional finite compatibility marker stamped by the renderer. */
  readonly marker?: "context-menu" | "desktop";
  /** Where the surface sits: on the desktop, beneath every window
   *  (`desktop`), instead of over them. Placement only: input and
   *  isolation are unchanged. */
  readonly layer?: "desktop";
  /** Theme-aware backdrop opacity, expressed as light/dark values. */
  readonly backdrop?: { readonly light: number; readonly dark: number };
}

export interface GlyphState {
  readonly spec: GlyphSpec | null;
  /** Optional theme-aware shadow behind the picture. */
  readonly shadow?: ThemeColor;
  readonly metrics: {
    readonly box: number;
    readonly icon: number;
    readonly overlay?: number;
    readonly overlayOffset?: number;
    readonly inside?: number;
    readonly badge?: number;
    readonly accent?: number;
  };
  readonly inheritForeground?: boolean;
  readonly isAlias: boolean;
  readonly isShared: boolean;
  readonly isSyncing: boolean;
}

/** A span of selected text: from start up to (not including) end, and which way it was made. */
export interface TextSelection {
  /** Where it starts, a character offset. */
  readonly start: number;
  /** Where it ends (exclusive), a character offset. */
  readonly end: number;
  /** Which end the caret is at: "forward", "backward" or "none". */
  readonly direction?: "forward" | "backward" | "none";
}

/** What moved a slider: the pointer (a drag or a track click), a key (or an
 *  assistive step), or the program. */
export type SliderCause = "pointer" | "key" | "program";

/** How a slider mark is drawn on the track: "solid" a filled bar, "hollow" an
 *  outline, "hatched" a diagonally hatched box, "none" nothing (a label only). */
export type SliderMarkTone = "solid" | "hollow" | "hatched" | "none";

/** A mark on a slider's track at one value, optionally labelled under it. */
export interface SliderMark {
  /** The value the mark stands at. */
  readonly value: number;
  /** How it is drawn: "solid" (the default), "hollow", "hatched" or "none". */
  readonly tone?: SliderMarkTone;
  /** Text drawn under the track, centred on the mark. */
  readonly label?: string;
  /** Whether PageUp/PageDown stop at it (true when left out). */
  readonly pageStop?: boolean;
}

/** One piece of a slider's piecewise scale: the values from `from` to `to`
 *  take `share` of the track (shares are relative to their sum). */
export interface SliderSegment {
  /** The value the piece starts at. */
  readonly from: number;
  /** The value the piece ends at. */
  readonly to: number;
  /** How much of the track it takes, relative to the other pieces. */
  readonly share: number;
}

export interface ControlState {
  readonly value?: string;
  readonly buttonType?: "button" | "submit" | "reset";
  /** No `"color"`: the toolkit's own `ColorPicker` replaced the native colour
   *  input everywhere (roadmap I9), and leaving the value in this union is the
   *  only thing that could let it back in. Deleting it makes the compiler the
   *  gate — `scripts/check-no-native-color-input.mjs` covers the raw-text
   *  routes a type cannot see. */
  readonly inputType?: "text" | "url" | "date" | "time" | "number" | "password";
  /** The field holds a secret, also while the user has it shown: it was ever a
   *  password field, or was marked (`Input.secret`). Nothing draws it differently; whoever keeps a
   *  picture or a description of the screen leaves it out. */
  readonly secret?: boolean;
  readonly checked?: boolean;
  readonly group?: string;
  readonly selected?: boolean;
  readonly enabled?: boolean;
  readonly readOnly?: boolean;
  readonly required?: boolean;
  readonly placeholder?: string;
  readonly maxLength?: number;
  readonly autocomplete?: "on" | "off";
  readonly autocapitalize?: "none" | "sentences" | "words" | "characters";
  /** Whether a keyboard may replace words it thinks are misspelled
   *  (`text-entry.ts`). Absent: the host's default, which corrects prose. */
  readonly autocorrect?: boolean;
  readonly spellcheck?: boolean;
  readonly inputMode?: "numeric";
  readonly rows?: number;
  readonly autoGrowRows?: number;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  /** Slider only: how far PageUp/PageDown move the value. Omitted, a page is
   *  a tenth of the range (never less than one step). */
  readonly pageStep?: number;
  /** Slider only: the axis its track runs along. "horizontal" (the default)
   *  maps min to the left edge; "vertical" maps min to the BOTTOM edge, as a
   *  volume fader reads. Keys are axis-independent — Up/Right increase,
   *  Down/Left decrease — so only geometry (layout, hit testing, thumb
   *  placement) reads this. There is no inverted flag: a top-is-min slider has
   *  no caller yet, and adding one means keys that follow the thumb. */
  readonly orientation?: "horizontal" | "vertical";
  /** Slider only: marks drawn on the track (under the thumb), with optional
   *  labels in a row under it. PageUp/PageDown step between the marks whose
   *  `pageStop` is not false. Absent or empty: no marks. */
  readonly marks?: readonly SliderMark[];
  /** Slider only: a piecewise-linear scale mapping values to track positions
   *  (`slider-scale.ts`). Absent or empty: linear. Validated by the widget,
   *  which also refuses a min/max change that would leave it unmatched;
   *  geometry maps linearly while a renderer has seen only one of the two
   *  updates. */
  readonly scale?: readonly SliderSegment[];
  readonly progress?: number | null;
  /** Who executes a plain Tab / Shift+Tab press while this control holds
   *  focus.
   *
   *  "traverse" (the default) — shared focus policy moves focus to the next
   *  tab stop, the classic form-control behaviour.
   *
   *  "input" — the control consumes Tab as INPUT: a text-editing surface that
   *  indents, dedents, or accepts a completion with it. Shared focus policy
   *  then does not execute traversal for an unmodified Tab, so the control's
   *  own executor is the only one that acts on the key. Escape-then-Tab is
   *  the guaranteed keyboard escape route back to traversal, so focus is
   *  never trapped. A chord (Ctrl/Alt/Meta + Tab) always traverses.
   *
   *  This is a declared property of the control, never a guess about what
   *  kind of widget it is: the kernel reads the declaration and knows nothing
   *  about editors. */
  readonly tabKey?: "traverse" | "input";
  /** Who executes Undo and Redo in a rich-text editor, from its keys and from
   *  commands alike.
   *
   *  "editor" (the default) — its own session, from its own history.
   *
   *  "program" — the program keeps the history (a shared page's): the kernel
   *  admits the request as it would an edit and reports it as a
   *  "rich-text-history" event instead. */
  readonly undoExecutor?: "editor" | "program";
  /** This control is a sequential focus stop in shared traversal.
   *
   *  For a capability widget whose focusable native peer (an editor's
   *  content element, a terminal's input) is created privately below the
   *  renderer, so the renderer cannot report it as a native tab stop. Shared
   *  policy admits the declared stop in document order; a focus request for
   *  it is forwarded by the renderer to the capability's native peer, and the
   *  peer's focus gained/lost is reported back as an ordinary focus
   *  observation on this control. */
  readonly focusStop?: boolean;
  /** What a pointer press does to the keyboard focus.
   *
   *  "focus" (the default) — the pressed control takes the focus, as a form
   *  button does.
   *
   *  "keep" — the press activates the control and the focus stays where it
   *  was: a toolbar button, which acts on what the keyboard is already on
   *  (a document, a game board, the focused editor) and never takes it. The
   *  control is still a Tab stop. Shared button, check and slider policy
   *  then requests no press focus, and a renderer whose native peer takes
   *  focus on press (a DOM `<button>`) prevents that default.
   *
   *  "take" — makes a focus stop of a widget that has no native press focus
   *  of its own (an editing surface drawn on a canvas): shared policy
   *  requests its focus on a primary press. */
  readonly pressFocus?: "focus" | "keep" | "take";
  /** A button its window presses for a key nothing else took: "default"
   *  for Enter (unless a button or a multi-line field has the focus),
   *  "cancel" for Escape. Shared policy finds the first eligible one in the
   *  window, after the focused control, the window's shortcuts and access
   *  keys have had the key. */
  readonly windowAction?: "default" | "cancel";
}

export interface SemanticsState {
  readonly role?:
    | "tooltip"
    | "button"
    | "checkbox"
    | "dialog"
    | "heading"
    | "group"
    | "grid"
    | "gridcell"
    | "table"
    | "rowgroup"
    | "cell"
    | "columnheader"
    | "list"
    | "listbox"
    | "listitem"
    | "link"
    | "menu"
    | "menuitem"
    | "navigation"
    | "option"
    | "progressbar"
    | "radio"
    | "radiogroup"
    | "row"
    | "search"
    | "separator"
    | "slider"
    | "status"
    | "tab"
    | "tablist"
    | "tabpanel"
    | "toolbar"
    | "textbox"
    | "tree"
    | "treeitem";
  readonly label?: string;
  readonly description?: string;
  /** Exclude the whole subtree from focus, hit testing and accessibility. */
  readonly inert?: boolean;
  readonly focusable?: boolean;
  readonly tabIndex?: number;
  readonly orientation?: "horizontal" | "vertical";
  readonly valueNow?: number;
  readonly valueMin?: number;
  readonly valueMax?: number;
  /** Human-readable alternative to a control's numeric value. */
  readonly valueText?: string;
  readonly disabled?: boolean;
  readonly busy?: boolean;
  readonly expanded?: boolean;
  /** Pressing this control opens a menu (`aria-haspopup`). A tool button
   *  with it draws the menu caret; the widget never draws one itself. */
  readonly hasPopup?: "menu";
  readonly pressed?: boolean;
  readonly checked?: boolean;
  readonly selected?: boolean;
  /** A tree/listbox/grid whose rows select as a set (`aria-selected` each). */
  readonly multiselectable?: boolean;
  readonly current?: boolean;
  readonly hidden?: boolean;
  readonly capturesInput?: boolean;
  readonly live?: "off" | "polite" | "assertive";
  /** The letter or digit (lowercase) whose Alt chord is this control's
   *  access key — the `&x` in its caption (`aria-keyshortcuts`). */
  readonly accessKey?: string;
  /** A label's control: its access key moves the focus there. */
  readonly accessTarget?: WidgetId;
  /** Related mounted widgets; each renderer resolves its own accessibility peers. */
  readonly controls?: WidgetId;
  readonly activeDescendant?: WidgetId;
  readonly describedBy?: WidgetId;
  /** A field that shows a password in its own way: it is told as one, and
   *  neither what is in it nor how long it is. */
  readonly protected?: boolean;
}

export interface InteractionState {
  readonly "window-frame"?: boolean;
  readonly press?: boolean;
  readonly outsidePress?: boolean;
  /** A floating root driven by the widget that has the focus (a list of
   *  suggestions under a field, a hint): keys go on there, so nothing in it
   *  ever has the focus, and where it is a window of its own, that never
   *  takes the keyboard. */
  readonly keysWithOpener?: boolean;
  readonly contextPress?: boolean;
  readonly input?: boolean;
  readonly change?: boolean;
  /** Shared text-control policy resolves an edited Enter or blur into one change. */
  readonly textCommit?: boolean;
  readonly pointer?: boolean;
  readonly wheel?: boolean;
  readonly keyboard?: boolean;
  /** The keys (`KeyboardEvent.key` values) a keyboard control handles itself.
   *  Absent: every key. Plain-key shortcuts step aside only for these. */
  readonly localKeys?: readonly string[];
  /** Focused canvas accepts committed text and IME preedit values. */
  readonly textInput?: boolean;
  readonly focus?: boolean;
  readonly scroll?: boolean;
  readonly resize?: boolean;
  readonly visibility?: { readonly root: WidgetId; readonly marginPx: number };
  readonly drag?: boolean;
  readonly dragBlock?: boolean;
  readonly drop?: boolean;
  readonly fileDragSource?: boolean;
  readonly fileDropTarget?: boolean;
  /** What gets the files let go on it (`FileDropTarget.into`). */
  readonly fileDropInto?: string;
  /** A file drag this drop target accepts is over it (shared policy: the
   *  toolkit decides acceptance; renderers only show it). */
  readonly fileDropActive?: boolean;
  readonly link?: boolean;
  readonly imageLoad?: boolean;
  readonly imageError?: boolean;
  /** Report the word under a double-click (any text widget). */
  readonly word?: boolean;
  readonly richTextInput?: boolean;
  readonly richTextError?: boolean;
  readonly richTextPaste?: boolean;
  readonly richTextSelection?: boolean;
  readonly richTextLink?: boolean;
  readonly richTextContextMenu?: boolean;
  readonly richTextEmbed?: boolean;
  readonly richTextEmbedGeometry?: boolean;
  readonly richTextUrlPolicy?: boolean;
  readonly richTextHistory?: boolean;
  readonly codeEditorChange?: boolean;
  readonly codeEditorSelection?: boolean;
  readonly codeEditorFocus?: boolean;
  readonly codeEditorBreakpoint?: boolean;
  readonly codeEditorBreakpointsMoved?: boolean;
  readonly codeEditorHover?: boolean;
  readonly codeEditorDataTipLink?: boolean;
  readonly codeEditorCompletion?: boolean;
  readonly codeEditorChrome?: boolean;
  readonly codeEditorHoverPosition?: boolean;
  readonly codeEditorCodeAction?: boolean;
  readonly codeEditorTestMark?: boolean;
  readonly codeEditorSubmit?: boolean;
  readonly codeEditorHistory?: boolean;
  readonly webViewNavigation?: boolean;
  readonly webViewLoad?: boolean;
  readonly webViewMessage?: boolean;
  readonly terminalData?: boolean;
  readonly terminalResize?: boolean;
  readonly terminalReady?: boolean;
  readonly terminalError?: boolean;
  readonly terminalTitle?: boolean;
  readonly terminalBell?: boolean;
  readonly terminalCwd?: boolean;
  readonly terminalClipboard?: boolean;
  readonly terminalNotification?: boolean;
  readonly terminalLink?: boolean;
  readonly terminalMarks?: boolean;
  readonly terminalViewport?: boolean;
  readonly terminalSearch?: boolean;
  readonly terminalKey?: boolean;
  readonly mediaLoaded?: boolean;
  readonly mediaTime?: boolean;
  readonly mediaPlaying?: boolean;
  readonly mediaPlayResult?: boolean;
  readonly pdfPageHighlight?: boolean;
  readonly canvasPointerLock?: boolean;
  readonly canvasWorkerFrame?: boolean;
  readonly vectorCanvasPointer?: boolean;
  readonly vectorCanvasDoubleClick?: boolean;
}

export interface WidgetState {
  readonly layout: LayoutState;
  readonly paint: PaintState;
  readonly content: ContentState;
  readonly control: ControlState;
  readonly semantics: SemanticsState;
  readonly interactions: InteractionState;
}

export interface RenderSnapshot {
  readonly id: WidgetId;
  readonly kind: WidgetKind;
  readonly state: WidgetState;
  readonly children: readonly RenderSnapshot[];
}

export type RenderPatch =
  | {
      readonly type: "layout";
      readonly id: WidgetId;
      readonly changes: Partial<LayoutState>;
    }
  | {
      readonly type: "paint";
      readonly id: WidgetId;
      readonly changes: Partial<PaintState>;
    }
  | {
      readonly type: "content";
      readonly id: WidgetId;
      readonly changes: Partial<ContentState>;
    }
  | {
      readonly type: "control";
      readonly id: WidgetId;
      readonly changes: Partial<ControlState>;
    }
  | {
      readonly type: "semantics";
      readonly id: WidgetId;
      readonly changes: Partial<SemanticsState>;
    }
  | {
      readonly type: "interactions";
      readonly id: WidgetId;
      readonly changes: Partial<InteractionState>;
    }
  | {
      readonly type: "children";
      readonly id: WidgetId;
      readonly children: readonly RenderSnapshot[];
    }
  | { readonly type: "release"; readonly id: WidgetId; readonly preserve: true }
  | { readonly type: "dispose"; readonly id: WidgetId };

/** Closed page setup for `Widget.print()` (roadmap I15).
 *
 *  Everything is optional: with no preference expressed the browser's own
 *  print defaults apply. `title` becomes the document title for the duration
 *  of the print — the browser's page header and its "Save as PDF" filename. */
export interface PrintOptions {
  readonly title?: string;
  readonly orientation?: "portrait" | "landscape";
  readonly margin?: "normal" | "narrow" | "none";
}

export type RenderCommand =
  | {
      readonly type: "focus";
      readonly id: WidgetId;
      readonly preventScroll?: boolean;
    }
  | { readonly type: "blur"; readonly id: WidgetId }
  | { readonly type: "activate"; readonly id: WidgetId }
  | { readonly type: "measure"; readonly id: WidgetId }
  /** Measure the untransformed layout box, in renderer viewport coordinates. */
  | { readonly type: "measure-layout"; readonly id: WidgetId }
  | {
      readonly type: "scroll-into-view";
      readonly id: WidgetId;
      readonly block: "nearest" | "start" | "center" | "end";
    }
  | {
      readonly type: "scroll-to";
      readonly id: WidgetId;
      readonly left: number;
      readonly top: number;
      /** Animate the scroll where the renderer can (otherwise it jumps). */
      readonly smooth?: boolean;
    }
  | { readonly type: "scroll-to-end"; readonly id: WidgetId }
  /** Read a scroller's offsets and extents (for the shared scroll policy). */
  | { readonly type: "scroll-metrics"; readonly id: WidgetId }
  | {
      readonly type: "print";
      readonly id: WidgetId;
      readonly options: PrintOptions;
    }
  | { readonly type: "read-text-selection"; readonly id: WidgetId }
  | {
      readonly type: "set-text-selection";
      readonly id: WidgetId;
      readonly selection: TextSelection;
    }
  | {
      readonly type: "capture-pointer";
      readonly id: WidgetId;
      readonly pointerId: number;
    }
  | {
      readonly type: "release-pointer";
      readonly id: WidgetId;
      readonly pointerId: number;
    }
  | {
      readonly type: "write-clipboard";
      readonly id: WidgetId;
      readonly text: string;
    }
  | {
      readonly type: "window-frame";
      readonly id: WidgetId;
      readonly command: WindowFrameCommand;
    }
  | {
      readonly type: "rich-text";
      readonly id: WidgetId;
      readonly action: RichTextAction;
    }
  | {
      readonly type: "code-editor";
      readonly id: WidgetId;
      readonly action: CodeEditorAction;
    }
  | {
      readonly type: "web-view-post-message";
      readonly id: WidgetId;
      readonly message: WebViewMessage;
      readonly transfer: readonly ArrayBuffer[];
    }
  | {
      readonly type: "terminal-surface";
      readonly id: WidgetId;
      readonly action: TerminalSurfaceAction;
    }
  | {
      readonly type: "media-player";
      readonly id: WidgetId;
      readonly action: MediaPlayerAction;
    }
  | {
      readonly type: "canvas-surface";
      readonly id: WidgetId;
      readonly action: CanvasSurfaceAction;
    }
  | {
      readonly type: "vector-canvas";
      readonly id: WidgetId;
      readonly action: VectorCanvasAction;
    };

/** A widget's realized overflow and, when it scrolls, its offsets and
 *  extents in pixels. */
export interface ScrollMetrics {
  /** The overflow it is realized with across: recipe defaults applied, and a
   *  visible axis computed to auto when the other axis scrolls or clips. */
  readonly overflowX: "visible" | "hidden" | "auto" | "scroll";
  /** The same, down. */
  readonly overflowY: "visible" | "hidden" | "auto" | "scroll";
  /** How far it is scrolled across. */
  readonly scrollLeft: number;
  /** How far it is scrolled down. */
  readonly scrollTop: number;
  /** The width of what shows (inside borders and scrollbars). */
  readonly clientWidth: number;
  /** The height of what shows (inside borders and scrollbars). */
  readonly clientHeight: number;
  /** The width of everything it scrolls. */
  readonly scrollWidth: number;
  /** The height of everything it scrolls. */
  readonly scrollHeight: number;
}

export type RenderResult =
  | { readonly type: "canvas-drawing"; readonly target: DrawingTarget }
  | { readonly type: "none" }
  /** Whether a scroll command changed an offset. False means no scroll event will follow. */
  | { readonly type: "scrolled"; readonly moved: boolean }
  | { readonly type: "scroll-metrics"; readonly metrics: ScrollMetrics }
  | { readonly type: "window-frame"; readonly result: WindowFrameCommandResult }
  | { readonly type: "rect"; readonly rect: Rect }
  | {
      readonly type: "text-selection";
      readonly selection: TextSelection | null;
    }
  | { readonly type: "rich-text"; readonly result: RichTextResult }
  | { readonly type: "code-editor"; readonly result: CodeEditorResult }
  | { readonly type: "terminal-size"; readonly size: TerminalSurfaceSize }
  | { readonly type: "terminal-marks"; readonly marks: readonly TerminalMark[] }
  | { readonly type: "terminal-viewport"; readonly viewport: TerminalViewport }
  /** CSS size a window mirror took; 0×0 when the window cannot be mirrored. */
  | { readonly type: "canvas-mirror"; readonly width: number; readonly height: number }
  | {
      readonly type: "canvas-transfer";
      readonly transfer: CanvasWorkerTransfer;
    }
  | { readonly type: "canvas-pixels"; readonly pixels: CanvasPixels }
  | { readonly type: "canvas-bytes"; readonly bytes: Uint8Array }
  | { readonly type: "canvas-size"; readonly width: number; readonly height: number }
  | {
      readonly type: "vector-canvas-measure";
      readonly bounds: VectorCanvasBounds | null;
    }
  | { readonly type: "vector-canvas-png"; readonly bytes: Promise<Uint8Array> }
  /** A print under way: settles once it has ended — printed or cancelled
   *  (the native print panel), or the live UI restored (the browser). */
  | { readonly type: "print-task"; readonly value: Promise<void> };

/** The modifier keys held during an event: shift, ctrl, alt and meta. */
export interface EventModifiers {
  /** Whether Shift was held. */
  readonly shift: boolean;
  /** Whether Alt (Option) was held. */
  readonly alt: boolean;
  /** Whether Control was held. */
  readonly ctrl: boolean;
  /** Whether Meta (Command) was held. */
  readonly meta: boolean;
}

/** Text values delivered to a focused canvas independently of physical keys. */
export type CanvasTextInput =
  | {
      /** A committed text value, ready for insertion. */
      readonly type: "text";
      /** Text committed by the input method. */
      readonly text: string;
    }
  | {
      /** A provisional input-method composition. */
      readonly type: "preedit";
      /** The current provisional text. */
      readonly text: string;
      /** Caret position within the provisional text, in UTF-16 units. */
      readonly start: number;
      /** Selected length after the caret, in UTF-16 units. */
      readonly length: number;
    }
  | {
      /** Discard the current provisional composition without inserting it. */
      readonly type: "cancel-composition";
    };

export type WidgetEvent =
  | {
      readonly type: "window-frame";
      readonly id: WidgetId;
      readonly event: WindowFrameEvent;
    }
  | {
      /** The kind of event. */
      readonly type: "press";
      /** The widget's id. */
      readonly id: WidgetId;
      /** Which mouse button: 0 the main one, 1 the middle, 2 the secondary. */
      readonly button: number;
      /** Where the pointer was, in pixels from the left of the window. */
      readonly clientX: number;
      /** Where the pointer was, in pixels from the top of the window. */
      readonly clientY: number;
      /** How many clicks in a row this one completes (2 for a double-click). */
      readonly clickCount: number;
      /** Physical pointer that began this click; absent for keyboard or assistive presses. */
      readonly pointerId?: number;
      /** Whether this press selected a different window as the key target. */
      readonly activatedWindow?: boolean;
      /** What pointed: "mouse", "pen" or "touch". */
      readonly pointerType?: "mouse" | "touch" | "pen" | "unknown";
      /** The widget's rectangle when it happened. */
      readonly bounds: Rect;
      /** The modifier keys held. */
      readonly modifiers: EventModifiers;
    }
  | {
      readonly type: "outside-press";
      readonly id: WidgetId;
      readonly clientX: number;
      readonly clientY: number;
      /** Semantic widgets at the physical press target, nearest first.
       * Includes owning ancestors across surfaces; never native element IDs.
       * Empty when the press does not hit a realized widget. */
      readonly targetWidgets: readonly WidgetId[];
    }
  | {
      readonly type: "context-press";
      readonly id: WidgetId;
      readonly clientX: number;
      readonly clientY: number;
      readonly modifiers: EventModifiers;
    }
  | {
      readonly type: "input";
      readonly id: WidgetId;
      readonly value: string;
      /** A slider's: what moved it (absent for other controls). */
      readonly cause?: SliderCause;
    }
  | {
      readonly type: "text-input";
      readonly id: WidgetId;
      readonly input: CanvasTextInput;
    }
  | {
      readonly type: "change";
      readonly id: WidgetId;
      readonly value: string;
      readonly checked: boolean | null;
      /** A slider's: what settled it (absent for other controls). */
      readonly cause?: SliderCause;
    }
  | {
      /** The kind of event. */
      readonly type: "key";
      /** The widget's id. */
      readonly id: WidgetId;
      /** Whether the key went "down" or "up". */
      readonly kind: "down" | "up";
      /** The key's value ("a", "Enter", "ArrowUp"). */
      readonly key: string;
      /** The physical key ("KeyA", "Enter"), whatever the layout. */
      readonly code: string;
      /** The key's number (65 for A), 0 when the platform has none. */
      readonly keyCode?: number;
      /** Which of a pair of keys (left or right Shift): 0 standard, 1 left, 2 right, 3 keypad. */
      readonly location?: number;
      /** Whether the focus is in a text field. */
      readonly inText?: boolean;
      /** Whether the focus is in a control that uses the key itself (a slider's arrows). */
      readonly inLocalControl?: boolean;
      /** Whether the key is repeating because it is held down. */
      readonly repeat: boolean;
      /** Whether an input method is composing text. */
      readonly composing: boolean;
      /** The modifier keys held. */
      readonly modifiers: EventModifiers;
    }
  | { readonly type: "focus"; readonly id: WidgetId; readonly focused: boolean }
  | { readonly type: "link"; readonly id: WidgetId; readonly href: string }
  | { readonly type: "image-load"; readonly id: WidgetId }
  | { readonly type: "image-error"; readonly id: WidgetId }
  | {
      readonly type: "file-drag-prepare";
      readonly id: WidgetId;
    }
  | {
      readonly type: "file-drag-start";
      readonly id: WidgetId;
    }
  | {
      readonly type: "file-drag-end";
      readonly id: WidgetId;
    }
  | {
      /** A drag whose export the source refused has left the desktop. */
      readonly type: "file-drag-refused";
      readonly id: WidgetId;
    }
  | {
      readonly type: "file-drop-over";
      readonly id: WidgetId;
      readonly paths: readonly string[];
      readonly itemId?: string;
      readonly point?: FileDropPoint;
      readonly external: boolean;
    }
  | { readonly type: "file-drop-leave"; readonly id: WidgetId }
  | {
      readonly type: "file-drop-error";
      readonly id: WidgetId;
      readonly error: unknown;
      readonly targetRevision?: number;
    }
  | {
      readonly type: "file-drop";
      readonly id: WidgetId;
      /** Exact toolkit target captured before asynchronous external reads. */
      readonly targetRevision?: number;
      /** Where it was dropped, in client coordinates, and the keys held. */
      readonly point: FileDropPoint;
      readonly drop:
        | { readonly type: "internal"; readonly paths: readonly string[]; readonly itemId?: string }
        | {
            readonly type: "external";
            readonly files: readonly ExternalDropFile[];
          };
    }
  | {
      readonly type: "word";
      readonly id: WidgetId;
      readonly word: string;
      readonly x: number;
      readonly y: number;
    }
  | {
      readonly type: "rich-text-input";
      readonly id: WidgetId;
      readonly sample: RichTextInputSample;
    }
  | {
      readonly type: "rich-text-error";
      readonly id: WidgetId;
      readonly error: unknown;
    }
  | {
      readonly type: "rich-text-paste";
      readonly id: WidgetId;
      readonly sample: RichTextPasteSample;
    }
  | {
      readonly type: "rich-text-selection";
      readonly id: WidgetId;
      readonly selection: RichTextSelection | null;
    }
  | {
      readonly type: "rich-text-link";
      readonly id: WidgetId;
      readonly href: string;
    }
  | {
      readonly type: "rich-text-context-menu";
      readonly id: WidgetId;
      readonly sample: RichTextContextMenuSample;
    }
  | {
      readonly type: "rich-text-embed";
      readonly id: WidgetId;
      readonly embed: RichTextEmbedClick | null;
    }
  | {
      readonly type: "rich-text-embed-geometry";
      readonly id: WidgetId;
      readonly geometry: { readonly id: string; readonly rect: Rect } | null;
    }
  | {
      readonly type: "rich-text-url-policy";
      readonly id: WidgetId;
      readonly href: string;
    }
  /** Undo or Redo was asked for, and the program executes it
   *  (`ControlState.undoExecutor`). */
  | {
      readonly type: "rich-text-history";
      readonly id: WidgetId;
      readonly action: "undo" | "redo";
      /** The step the last edit before it is in. */
      readonly step?: RichTextHistoryStep;
    }
  | {
      readonly type: "code-editor-change";
      readonly id: WidgetId;
      readonly document: string;
      readonly userEdit: boolean;
      /** Set on the way to an app worker: the `documentWrites` the edit was
       *  made on. */
      readonly documentWrites?: number;
    }
  | {
      readonly type: "code-editor-selection";
      readonly id: WidgetId;
      readonly selection: CodeEditorSelection;
    }
  | {
      readonly type: "code-editor-hover-position";
      readonly id: WidgetId;
      readonly offset: number | null;
    }
  | { readonly type: "code-editor-chrome"; readonly id: WidgetId; readonly chrome: EditorChrome }
  | { readonly type: "code-editor-focus"; readonly id: WidgetId }
  | { readonly type: "code-editor-breakpoint"; readonly id: WidgetId; readonly line: number }
  /** An edit moved breakpoint lines (they follow the text): the new set. */
  | {
      readonly type: "code-editor-breakpoints-moved";
      readonly id: WidgetId;
      readonly lines: readonly number[];
      /** Set on the way to an app worker, as for `code-editor-change`. */
      readonly documentWrites?: number;
      readonly breakpointWrites?: number;
    }
  /** With dataTips on: the pointer rests on an expression, or left it (null). */
  | {
      readonly type: "code-editor-hover";
      readonly id: WidgetId;
      readonly hover: CodeEditorHover | null;
    }
  /** The link in the data tip for this 1-based place was clicked. */
  | {
      readonly type: "code-editor-data-tip-link";
      readonly id: WidgetId;
      readonly line: number;
      readonly col: number;
    }
  /** The completion list opened or closed. */
  | {
      readonly type: "code-editor-completion";
      readonly id: WidgetId;
      readonly open: boolean;
    }
  /** A lightbulb was clicked: its 1-based line, and where it is drawn in
   *  the page's client coordinates (a menu opens under it). */
  | {
      readonly type: "code-editor-code-action";
      readonly id: WidgetId;
      readonly line: number;
      readonly bounds: CodeEditorBounds;
    }
  /** A test's ▶ was clicked: its 1-based line, and where it is drawn in
   *  the page's client coordinates. */
  | {
      readonly type: "code-editor-test-mark";
      readonly id: WidgetId;
      readonly line: number;
      readonly bounds: CodeEditorBounds;
    }
  /** A command line's Enter: the document as submitted. */
  | {
      readonly type: "code-editor-submit";
      readonly id: WidgetId;
      readonly document: string;
    }
  /** A command line's Up on its first line or Down on its last. */
  | {
      readonly type: "code-editor-history";
      readonly id: WidgetId;
      readonly direction: "previous" | "next";
    }
  | {
      readonly type: "web-view-navigation";
      readonly id: WidgetId;
      readonly navigation:
        | { readonly type: "link"; readonly href: string }
        | {
            readonly type: "form";
            readonly verb: "GET" | "POST";
            readonly fields: Readonly<Record<string, string>>;
            readonly action: string;
          };
    }
  | { readonly type: "web-view-load"; readonly id: WidgetId }
  | {
      readonly type: "web-view-message";
      readonly id: WidgetId;
      readonly message: WebViewMessage;
    }
  | {
      readonly type: "terminal-data";
      readonly id: WidgetId;
      readonly bytes: Uint8Array;
    }
  | {
      readonly type: "terminal-resize";
      readonly id: WidgetId;
      readonly size: TerminalSurfaceSize;
    }
  | {
      readonly type: "terminal-ready";
      readonly id: WidgetId;
      readonly state: TerminalSurfaceReady;
    }
  | {
      readonly type: "terminal-error";
      readonly id: WidgetId;
      readonly message: string;
    }
  | {
      readonly type: "terminal-title";
      readonly id: WidgetId;
      readonly title: string;
    }
  | { readonly type: "terminal-bell"; readonly id: WidgetId }
  | {
      readonly type: "terminal-cwd";
      readonly id: WidgetId;
      readonly path: string;
    }
  | {
      readonly type: "terminal-clipboard";
      readonly id: WidgetId;
      readonly text: string;
    }
  | {
      readonly type: "terminal-notification";
      readonly id: WidgetId;
      readonly notification: TerminalNotification;
    }
  | {
      readonly type: "terminal-link";
      readonly id: WidgetId;
      readonly url: string;
    }
  | {
      readonly type: "terminal-marks";
      readonly id: WidgetId;
      readonly marks: readonly TerminalMark[];
    }
  | {
      readonly type: "terminal-viewport";
      readonly id: WidgetId;
      readonly viewport: TerminalViewport;
    }
  | {
      readonly type: "terminal-search";
      readonly id: WidgetId;
      readonly result: TerminalSearchResult;
    }
  | {
      readonly type: "terminal-key";
      readonly id: WidgetId;
      readonly key: TerminalKey;
    }
  | { readonly type: "media-loaded"; readonly id: WidgetId }
  | {
      readonly type: "media-time";
      readonly id: WidgetId;
      readonly currentTime: number;
      readonly duration: number;
    }
  | {
      readonly type: "media-playing";
      readonly id: WidgetId;
      readonly playing: boolean;
    }
  | {
      readonly type: "media-play-result";
      readonly id: WidgetId;
      readonly requestId: number;
      readonly error: string | null;
    }
  | {
      readonly type: "pdf-page-highlight";
      readonly id: WidgetId;
      readonly placement: PdfHighlightPlacement;
    }
  | {
      readonly type: "canvas-pointer-lock";
      readonly id: WidgetId;
      readonly locked: boolean;
    }
  | {
      /** The frame callback for a worker-owned canvas: sent at the start of
       *  the display frame after a commit, as the cue to draw the next one.
       *  It paces the worker; it does not confirm the commit was presented. */
      readonly type: "canvas-worker-frame";
      readonly id: WidgetId;
    }
  | {
      readonly type: "vector-canvas-pointer";
      readonly id: WidgetId;
      readonly sample: VectorCanvasPointerSample;
    }
  | {
      readonly type: "vector-canvas-double-click";
      readonly id: WidgetId;
      readonly click: VectorCanvasDoubleClick;
    }
  | {
      readonly type: "scroll";
      readonly id: WidgetId;
      readonly left: number;
      readonly top: number;
      readonly width: number;
      readonly height: number;
    }
  | {
      /** The kind of event. */
      readonly type: "resize";
      /** The widget's id. */
      readonly id: WidgetId;
      /** The width, in pixels. */
      readonly width: number;
      /** The height, in pixels. */
      readonly height: number;
    }
  | {
      readonly type: "visibility";
      readonly id: WidgetId;
      readonly visible: boolean;
    }
  | {
      /** The kind of event. */
      readonly type: "pointer";
      /** The widget's id. */
      readonly id: WidgetId;
      /** "down", "move", "up", "cancel", "enter" or "leave". */
      readonly phase: "down" | "move" | "up" | "cancel" | "enter" | "leave";
      /** Which pointer (one per finger or pen). */
      readonly pointerId: number;
      /** "mouse", "touch", "pen" or "unknown". */
      readonly pointerType: "mouse" | "touch" | "pen" | "unknown";
      /** It is the primary pointer (the mouse, or the first finger). */
      readonly primary: boolean;
      /** The button that changed: 0 primary, 1 middle, 2 secondary. */
      readonly button: number;
      /** The buttons held, as bits (1 primary, 2 secondary, 4 middle). */
      readonly buttons: number;
      /** The click count (2 for a double-click), where the platform has one. */
      readonly detail?: number;
      /** Where the pointer was, in pixels from the left of the window. */
      readonly clientX: number;
      /** Where the pointer was, in pixels from the top of the window. */
      readonly clientY: number;
      /** How far it moved across since the last event. */
      readonly movementX: number;
      /** How far it moved down since the last event. */
      readonly movementY: number;
      /** A pen's pressure, 0 to 1. */
      readonly pressure: number;
      /** The widget's rectangle when it happened. */
      readonly bounds: Rect;
      /** The modifier keys held. */
      readonly modifiers: EventModifiers;
    }
  | {
      /** The kind of event. */
      readonly type: "wheel";
      /** The widget's id. */
      readonly id: WidgetId;
      /** How far the wheel scrolled sideways. */
      readonly deltaX: number;
      /** How far the wheel scrolled up or down. */
      readonly deltaY: number;
      /** The length's unit ("px", "em", "percent"…) or keyword ("auto", "fill"). */
      readonly unit: "pixel" | "line" | "page";
      /** Where the pointer was, in pixels from the left of the window. */
      readonly clientX: number;
      /** Where the pointer was, in pixels from the top of the window. */
      readonly clientY: number;
      /** The widget's rectangle when it happened. */
      readonly bounds: Rect;
      /** The modifier keys held. */
      readonly modifiers: EventModifiers;
      /**
       * True when the host knows this is a pinch (Safari's trackpad gesture):
       * `deltaY` is then −100 × ln(the step's scale), so spreading the fingers
       * gives a negative `deltaY`, as a wheel turned up does. Absent where the
       * host cannot tell: a Chromium or Firefox pinch arrives as a wheel with
       * `modifiers.ctrl` in pixels, in the same units, and cannot be told from
       * Ctrl held over a smooth-scrolling mouse.
       */
      readonly pinch?: boolean;
    }
  | {
      /** The kind of event. */
      readonly type: "drag";
      /** The widget's id. */
      readonly id: WidgetId;
      /** "start", "move", "end" or "cancel". */
      readonly phase: "start" | "move" | "end" | "cancel";
      /** Which pointer (one per finger or pen). */
      readonly pointerId: number;
      /** "mouse", "touch", "pen" or "unknown". */
      readonly pointerType: "mouse" | "touch" | "pen" | "unknown";
      /** Where the drag started, across the window. */
      readonly startX: number;
      /** Where the drag started, down the window. */
      readonly startY: number;
      /** Where the pointer is, across the window. */
      readonly clientX: number;
      /** Where the pointer is, down the window. */
      readonly clientY: number;
      /** How far it has moved across since the start. */
      readonly deltaX: number;
      /** How far it has moved down since the start. */
      readonly deltaY: number;
      /** How far it moved across since the last event. */
      readonly stepX: number;
      /** How far it moved down since the last event. */
      readonly stepY: number;
      /** The widget's rectangle when it happened. */
      readonly bounds: Rect;
      /** The modifier keys held. */
      readonly modifiers: EventModifiers;
    };

export type WidgetEventResponse =
  | { readonly type: "ignored" }
  | { readonly type: "prevent-default" }
  | { readonly type: "stop-propagation" }
  | { readonly type: "consume" }
  | {
      readonly type: "file-drag-start";
      readonly paths: readonly string[];
      readonly itemId?: string;
      readonly export: FileDragSnapshot | null;
      /** The source refused to export these items (an alias among them). */
      readonly exportRefused?: true;
    }
  | {
      readonly type: "file-drop-over";
      readonly accepted: boolean;
      readonly targetRevision?: number;
      readonly effect: "copy" | "move" | "link" | "none";
    }
  | { readonly type: "rich-text-paste"; readonly verdict: RichTextPasteVerdict }
  | { readonly type: "rich-text-url-policy"; readonly allowed: boolean };

/** Closed adapter input for shared Button behavior. Public widget events remain
 * the existing WidgetEvent union and are dispatched by the GUI coordinator.
 * Operation IDs come from one monotonic per-mount allocator shared by every
 * Button route; all phases of one interaction carry the same ID. */
export type ButtonControlInput =
  | {
      /** Shared-execution/custom-control pointer input. Native peers report
       * their completed click through button-native-activation instead. */
      readonly type: "button-pointer";
      readonly id: WidgetId;
      readonly operation: number;
      readonly phase: "down" | "up" | "cancel";
      readonly inside: boolean;
      readonly sample: Omit<
        Extract<WidgetEvent, { readonly type: "pointer" }>,
        "type" | "id" | "phase"
      >;
    }
  | {
      readonly type: "button-native-pointer";
      readonly id: WidgetId;
      readonly operation: number;
      readonly phase: "down" | "cancel";
      readonly pointerId: number;
    }
  | {
      readonly type: "button-key";
      readonly id: WidgetId;
      readonly operation: number;
      readonly sample: Omit<Extract<WidgetEvent, { readonly type: "key" }>, "type" | "id">;
    }
  | {
      readonly type: "button-native-activation";
      readonly id: WidgetId;
      readonly operation: number;
      readonly cause: "pointer" | "keyboard" | "programmatic" | "assistive";
      readonly sample: Omit<Extract<WidgetEvent, { readonly type: "press" }>, "type" | "id">;
    }
  | {
      readonly type: "button-programmatic-activation";
      readonly id: WidgetId;
      readonly operation: number;
    };

export type KeyValueSample = Omit<KeyInput, "preventDefault" | "stopPropagation" | "consume">;

export interface RendererInputConfig {
  readonly keyboardDelivery: "broker" | "direct";
  readonly tabExecutor: "shared" | "native-peer";
  /** Who focuses a container focus stop (a list, grid, tree or table: a
   *  `focusStop`/`tabIndex` widget with no executor of its own) when a primary
   *  press lands inside it. `"shared"` makes the kernel request it
   *  (`#focusPressedSurface`); `"native-peer"` leaves it to the platform, as a
   *  browser focuses the nearest focusable element on mousedown. */
  readonly pressFocusExecutor: "shared" | "native-peer";
  readonly buttonExecutor: {
    readonly pointer: "shared" | "native-peer";
    readonly key: "shared" | "native-peer";
    readonly programmatic: "shared" | "native-peer";
  };
  readonly checkExecutor: CheckExecutorConfig;
  readonly sliderExecutor: SliderExecutionContract;
  /** Who executes a focused text control's editing keys — clipboard chords
   *  included. `"shared"` runs the toolkit's editing session
   *  (`sdk/gui/internal/text-editing.ts`), reached through the renderer's
   *  `keyDefault`, which hands the key to its projection of that session.
   *  `"native-peer"` leaves text fields to the platform's own controls and
   *  their clipboard events; what that delegation must match is
   *  `TEXT_FIELD_DELEGATION` (`sdk/gui/internal/text-field-delegation.ts`). */
  readonly editingExecutor: "shared" | "native-peer";
  /** Who scrolls for a wheel turn, a scrolling key, and focus moving to a
   *  control out of view. `"shared"` runs the toolkit's scroll policy
   *  (`sdk/gui/internal/scroll-policy.ts`), which asks for `scroll-metrics`
   *  and issues `scroll-to` / `scroll-into-view`. `"native-peer"` lets the
   *  platform do it: a browser's own wheel scrolling keeps trackpad momentum,
   *  gesture latching and smooth animation, its keyboard scrolling follows
   *  the last pressed node, and `focus()` reveals unless `preventScroll` —
   *  with the same line, page and edge steps the shared policy uses. */
  readonly scrollExecutor: {
    readonly wheel: "shared" | "native-peer";
    readonly key: "shared" | "native-peer";
    readonly reveal: "shared" | "native-peer";
  };
}

export interface FocusObservation {
  readonly id: WidgetId;
  readonly focused: boolean;
}

export interface HostFocusRequest {
  readonly token: number;
  readonly id: WidgetId | null;
  /** When clearing focus during subtree retirement, release only this owner.
   * Hosts must treat a different active owner as a confirmed no-op. */
  readonly releaseId?: WidgetId;
  readonly preventScroll?: boolean;
  readonly focusVisible: boolean;
}

export type HostFocusRequestResult = "confirmed" | "pending" | "rejected";

export interface KeyDeliveryResult {
  readonly handled: boolean;
  readonly response: WidgetEventResponse;
  readonly nativeDefault: "allow" | "suppress";
}

export interface KeyDefaultResult {
  readonly handled: boolean;
  readonly nativeDefault: "allow" | "suppress";
}

export interface ButtonControlResult extends KeyDeliveryResult {
  readonly effect:
    | { readonly type: "none" }
    | {
        readonly type: "request-native-activation";
        readonly operation: number;
      };
}

export interface NativeButtonKeyCorrelation {
  readonly id: WidgetId;
  readonly operation: number;
  readonly key: " " | "Enter";
  readonly phase: "down" | "up" | "cancel";
}

/** @internal Read-only identity of a held keyboard operation accepted by the shared
 * mounted coordinator. Values are snapshots; renderers must not infer key
 * policy from them. */
export interface HeldKeyOperationReceipt {
  readonly coordinator: "button" | "check" | "slider";
  readonly operation: number;
}

/** Hover over a renderer-owned subcontrol (for example an editor's format bar).
 * The renderer reports geometry; shared UI owns all tooltip behavior. */
export interface TooltipHoverObservation {
  readonly id: WidgetId;
  readonly hint: {
    readonly text: string;
    readonly bounds: Rect;
    readonly pointerType: "mouse" | "pen" | "touch" | "unknown";
  } | null;
}

export interface WidgetHostInputSink extends CheckHostInputContract, SliderHostInputContract {
  tooltip(observation: TooltipHoverObservation): void;
  /** Attach one projection to the mounted shared rich-text owner. */
  attachRichEditing?(
    id: WidgetId,
    prepare: PrepareRichEditingHost,
    trace?: RichEditingTrace,
  ): RichEditingHost;
  /** Execute a closed editing operation in the mounted shared toolkit owner. */
  editing?(id: WidgetId, request: EditingRequest): EditingPresentation;
  /** Prepare visual navigation in that same mounted owner before ordered dispatch. */
  prepareEditingNavigation?(
    id: WidgetId,
    session: EditingPresentation["session"],
    right: boolean,
    extend: boolean,
  ): Promise<void>;
  /** Host editing effects share the environment's awaited retirement barrier. */
  retireEditingWork?(work: Promise<void>): void;
  prepareEditingPointer?(
    id: WidgetId,
    session: EditingPresentation["session"],
    offset: number,
  ): Promise<readonly EditingPointerRun[]>;
  /** Shared keyboard focus ownership, independent of window activation chrome. */
  editingFocused?(id: WidgetId): boolean;
  /** Whether the widget has the environment's keyboard focus: a plain read,
   *  which lays nothing out (`editingFocused` may). */
  holdsFocus?(id: WidgetId): boolean;
  event(event: WidgetEvent): WidgetEventResponse;
  /** The host ended a pointer's stream without reporting a final sample
   *  (focus loss, a cancelled desktop input session). Shared gestures on it,
   *  such as a drag, end with "cancel". `null` ends every pointer's. */
  cancelPointerGestures(pointerId: number | null): void;
  /** Tests a current physical retained path before a host performs a user
   * interaction default. `targetWidgets` is nearest target first. */
  userInteractionEligible(ownerId: WidgetId, targetWidgets: readonly WidgetId[]): boolean;
  observeFocus(observation: FocusObservation): void;
  resolveFocus(token: number, confirmed: boolean): void;
  key(sample: KeyInput): KeyDeliveryResult;
  /** A wheel turn its target's handlers left alone (renderers whose
   *  `scrollExecutor.wheel` is shared). The host reports the deltas and, for
   *  line units, its own line step; the shared policy picks the scrollers and
   *  scrolls them. True when anything moved. */
  wheel(sample: WheelScrollReport): boolean;
  /** The deepest widget a primary pointer press landed on. Keyboard scrolling
   *  starts there when the press came after the last focus change, as a
   *  browser scrolls from the node last pressed. */
  observePointerPress(id: WidgetId): void;
  /** A pointer went down. Shared policy tells every widget that hears
   *  outside presses, in every root of the environment, unless it is on
   *  `targetWidgets` — so a popup in one root closes on a press in another
   *  without the renderer knowing about either. Report every pointer-down
   *  this renderer sees, wherever it lands. */
  pointerDown(report: PointerDownReport): WidgetEventResponse;
  /** @internal Pure snapshot of the mounted coordinator's live ownership. */
  heldKeyOperations(id: WidgetId): readonly HeldKeyOperationReceipt[];
  button(input: ButtonControlInput): ButtonControlResult;
  beginButtonOperation(
    id: WidgetId,
    route: "pointer" | "keyboard" | "programmatic" | "native-observation",
  ): number;
}

export interface PointerDownReport {
  /** Names the physical press. A renderer that reports one press from
   *  several roots (each DOM tree listens on the document) gives every
   *  report the same number; the press is heard once. */
  readonly press: number;
  readonly clientX: number;
  readonly clientY: number;
  /** Semantic widgets at the physical press target, nearest first, owning
   *  ancestors across surfaces included. Empty when it hit no widget. */
  readonly targetWidgets: readonly WidgetId[];
}

export interface WheelScrollReport {
  readonly id: WidgetId;
  readonly deltaX: number;
  readonly deltaY: number;
  readonly unit: "pixel" | "line" | "page";
  /** Pixels per line on this host; required for line units. */
  readonly lineStep?: number;
  readonly modifiers: EventModifiers;
}

export type WidgetEventSink = (event: WidgetEvent) => WidgetEventResponse;

export interface WidgetRenderer<TTarget, TTree>
  extends
    CheckRendererContract<TTree>,
    SliderRendererContract<TTree>,
    WindowFrameRendererContract<TTree> {
  readonly inputConfig: RendererInputConfig;
  /** The renderer shows a WebView's page itself (the DOM's iframe). Without
   *  it, a WebView draws its page with the desktop's web engine on a Canvas. */
  readonly nativeWebContent?: boolean;
  /** @internal Pure preflight before initial ownership or subtree insertion effects. */
  [RENDERER_SNAPSHOT_ADMISSION]?(request: RendererSnapshotAdmission<TTarget, TTree>): void;
  /** @internal Last cancellation opportunity before shared input coordinators stop. */
  [RENDERER_ROOT_RETIREMENT]?(tree: TTree): void;
  mount(
    root: RenderSnapshot,
    target: TTarget,
    events: WidgetEventSink,
    inputs: WidgetHostInputSink,
  ): TTree;
  apply(tree: TTree, patches: readonly RenderPatch[]): void;
  command(tree: TTree, command: RenderCommand): RenderResult;
  /** Executes the retained mechanical key behavior after shared public and
   * shortcut stages. It must not re-enter the host key-input sink. */
  keyDefault?(tree: TTree, id: WidgetId, sample: KeyValueSample): KeyDefaultResult;
  /** A key went down in this tree: keyboard cues show from now on, so a
   *  control focused by a click wears its focus ring (`focus-ring.ts`). A
   *  renderer that watches the keyboard itself (the DOM's) needs none. */
  keyboardUsed?(tree: TTree): void;
  /** The renderer's default for a key while nothing in the tree has focus
   * (after shared public and shortcut stages): a renderer that keeps a text
   * selection of its own copies it here. */
  unfocusedKeyDefault?(tree: TTree, sample: KeyValueSample): KeyDefaultResult;
  /** Prepare correlation before allowing the original native Button key default. */
  prepareButtonKey?(tree: TTree, correlation: NativeButtonKeyCorrelation): void;
  requestButtonActivation?(tree: TTree, id: WidgetId, operation: number): void;
  projectButtonPressed?(tree: TTree, id: WidgetId, pressed: boolean): void;
  requestFocus?(tree: TTree, request: HostFocusRequest): HostFocusRequestResult;
  /** Mechanical realization facts only; `displayed` means participation in
   * the presented tree, including legacy collapsed/hidden frame state. It
   * excludes viewport intersection, clipping, occlusion, pointer-events,
   * enabled state, focusability, and hit-test policy. The frame dependency is
   * retired when semantic frame presentation moves above renderers in Step 5. */
  readInputAvailability?(
    tree: TTree,
    id: WidgetId,
  ): { readonly attached: boolean; readonly displayed: boolean };
  /** Resolve when renderer-owned asynchronous realization for a widget is complete. */
  whenReady?(tree: TTree, id: WidgetId): Promise<void>;
  unmount(tree: TTree): void;
}
