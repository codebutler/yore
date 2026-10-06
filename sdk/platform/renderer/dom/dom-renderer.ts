import { flagLog, perfPhase } from "../../perf-debug.ts";
import { PROGRESS_DEFAULTS, PROGRESS_INDETERMINATE_RECIPE } from "../progress-defaults.ts";
import type { UiEnvironmentServices } from "../../ui-environment.ts";
import { cssCursor } from "./css-cursor.ts";
import { WINDOW_BODY_LAYOUT } from "../frame-defaults.ts";
import { domFontFamily } from "./dom-fonts.ts";
import { renderStyledText, STYLED_TEXT_CSS } from "./dom-styled-text.ts";
import { documentHtml, readDocument } from "./rich-text-document.ts";
import { coreFontStackNames } from "../../font-assets.ts";
import { themeChannelVar } from "./theme-channel.ts";
import { cssColor as color } from "./css-color.ts";
import { schemeAt } from "./computed-color.ts";
import { applyColorScheme } from "./color-scheme-preview.ts";
import { supportsTextSelection } from "../../text-selection.ts";
// Private DOM realization for the retained UI protocol (#950).
//
// Browser nodes and browser-shaped operations stop here. The renderer keeps
// one stable native node per mounted widget identity and updates it in place;
// child reconciliation moves existing nodes instead of rebuilding subtrees.

import {
  BUTTON_DEFAULTS,
  DATA_TABLE_HEADER_DEFAULTS,
  DATA_TABLE_HEADER_SORTABLE_DEFAULTS,
  GHOST_BUTTON_DEFAULTS,
  SEGMENTED_BAR_DEFAULTS,
  SEGMENTED_ITEM_DEFAULTS,
  SEGMENTED_PILL_BAR_DEFAULTS,
  SEGMENTED_PILL_ITEM_DEFAULTS,
  STATUS_BAR_DEFAULTS,
  TAB_DEFAULTS,
  TABS_DEFAULTS,
  TABS_SUBTLE_DEFAULTS,
  TAB_SUBTLE_DEFAULTS,
  TABS_CONNECTED_DEFAULTS,
  TAB_CONNECTED_DEFAULTS,
  TAB_PANEL_DEFAULTS,
  TINT_BUTTON_DEFAULTS,
  TOOL_BUTTON_DEFAULTS,
  TOOLBAR_DEFAULTS,
} from "../widget-defaults.ts";

import type {
  CanvasSceneState,
  CanvasPrimitive,
  CanvasFill,
  CameraSourceAction,
  CodeEditorAction,
  ContentState,
  ControlState,
  EngineSurfaceAction,
  FlashConsoleAction,
  HtmlDocumentPopover,
  HtmlDocumentResource,
  Insets,
  InteractionState,
  LayoutState,
  Length,
  PaintState,
  PaintRefinementState,
  RichTextAction,
  RichTextEmbedInfo,
  RichTextProfile,
  RichTextResult,
  Rect,
  RenderCommand,
  RenderPatch,
  RenderResult,
  WidgetEventResponse,
  WidgetEventSink,
  WidgetHostInputSink,
  WidgetRenderer,
  RendererInputConfig,
  NativeButtonKeyCorrelation,
  HostFocusRequest,
  HostFocusRequestResult,
  RenderSnapshot,
  RgbColor,
  SemanticsState,
  TerminalSurfaceAction,
  TerminalSurfaceSize,
  TerminalMark,
  TerminalViewport,
  ThemeColor,
  WidgetId,
  WidgetKind,
  Wasm4ConsoleAction,
  ExternalDropFile,
  GlyphSpec,
  WebViewMessage,
} from "../types.ts";
import { attachRichText, type EmbedInfo, type RichTextSurface } from "./rich-text.ts";
import { richTextOptions } from "./rich-text-recipes.ts";
import { pdfBytesFromTallElement } from "./pdf-raster.ts";
import { printSubtree } from "./print.ts";
import { CodeEditorSurface } from "./code-editor.ts";
import { wireIframeNav } from "./web-view-navigation.ts";
import { EngineSurface } from "./engine-surface.ts";
import { AssistantCharacterSurface } from "./assistant-character.ts";
import { DomCanvasSurface } from "./canvas-surface.ts";
import type { CanvasKitLoader } from "../canvas-presentation.ts";
import { validateCanvasSceneState } from "../canvas-surface-contract.ts";
import { CameraSource } from "../../camera-source.ts";
import { TerminalSurface, type TerminalSurfaceEvents } from "./terminal-surface.ts";
import { DomSheetSurface } from "./sheet-surface.ts";
import { DomSlidePaintLayer, DomSlideObjectView } from "./slide-content.ts";
import { DomSlideSurface } from "./slide-surface.ts";
import { VectorCanvasSurface } from "./vector-canvas-surface.ts";
import { createWasm4ConsoleSurface, type Wasm4ConsoleSurface } from "../../vendors/wasm4.ts";
import { createFlashConsoleSurface, type FlashConsoleSurface } from "../../vendors/flash.ts";
import { createPdfPageHost } from "../../vendors/pdfjs.ts";
import type { PdfViewerSurface } from "../pdf-viewer-contract.ts";
import { isDesktopBackgroundTarget } from "../../input.ts";
import { eventInText, wordAtPoint } from "./dom.ts";
import { tabDbg } from "../../tab-routing-debug.ts";
import { installDomStyles } from "./dom-styles.ts";
import { layeredBaseSheets } from "./app-styles.ts";
import { clickRouteIndex, shouldRouteAtRoot } from "../event-routing.ts";
import {
  applyWindowFrameDetach,
  applyWindowFrameOwner,
  DomWindowFrameAttachment,
  paintResizeGrip,
} from "./window-frame-renderer.ts";
import {
  SURFACE_HOST_CLASS,
  DESKTOP_HOST_CLASS,
  DESKTOP_ICON_HOST_CLASS,
  WINDOW_BODY_HOST_CLASS,
  WINDOW_FRAME_HOST_CLASS,
  windowFrameHostClass,
  type WindowFrameHostKind,
} from "./host-classes.ts";
import type {
  PreparedWindowFrameProjection,
  WindowFrameProjectionInput,
} from "../window-frame-contract.ts";
import {
  copyWindowFramePaperAppearance,
  copyWindowFramePaperSnapshot,
  validateWindowFrameSnapshotGeometry,
} from "../window-frame-contract.ts";
import {
  validateGridAutoFillLayoutInput,
  validateGridAutoFillSnapshot,
} from "../layout-contract.ts";
import { windowHandle, type WindowHandle } from "./window.ts";
import { hostsEnabled, invalidateHostedDescendant } from "./compositor.ts";
import { attachDomTooltip, installDomTooltips } from "./dom-tooltips.ts";
import { paintGlyph } from "./glyph-painter.ts";
import { ModalHost, modalHostElement } from "./dialog-host.ts";
import { registerDomWindowEffectIdentity } from "./dom-window-effects.ts";
import { Z_LAYERS } from "../../z-bands.ts";
import type {
  CheckControlEffect,
  CheckControlResult,
  CheckObservation,
  NativeCheckKeyCorrelation,
  CheckProjectionValue,
  CheckRendererContract,
  PreparedCheckProjection,
} from "../check-control-contract.ts";
import type {
  NativeSliderKeyCorrelation,
  PreparedSliderProjection,
  SliderControlResult,
  SliderInputCause,
  SliderProjectionValue,
  SliderRendererContract,
} from "../slider-control-contract.ts";

installDomStyles();
installDomTooltips();

interface Attachment {
  readonly id: WidgetId;
  reportedChecked?: boolean;
  checkIsolationApplied: boolean;
  readonly kind: WidgetKind;
  readonly element: HTMLElement;
  readonly controlElement: HTMLElement | null;
  readonly contentElement: HTMLElement | null;
  readonly contentRoot: ShadowRoot | null;
  readonly windowFrame: DomWindowFrameAttachment | null;
  windowBody: HTMLElement | null;
  windowContent: HTMLElement | null;
  surfaceBackdropRestore: string | undefined;
  readonly documentRoot: ShadowRoot | null;
  documentStyles: string | null;
  documentResources: readonly HtmlDocumentResource[];
  documentPopover: HtmlDocumentPopover | null;
  documentPopoverElement: HTMLElement | null;
  richText: RichTextSurface | null;
  richTextProfile: RichTextProfile | null;
  codeEditor: CodeEditorSurface | null;
  engineSurface: EngineSurface | null;
  terminalSurface: TerminalSurface | null;
  sheetSurface: DomSheetSurface | null;
  slideSurface: DomSlideSurface | null;
  slidePaintLayer: DomSlidePaintLayer | null;
  slideObjectView: DomSlideObjectView | null;
  vectorCanvasSurface: VectorCanvasSurface | null;
  assistantCharacter: AssistantCharacterSurface | null;
  canvasSurface: DomCanvasSurface | null;
  cameraSource: CameraSource | null;
  wasm4Console: Wasm4ConsoleSurface | null;
  flashConsole: FlashConsoleSurface | null;
  pdfViewerSurface: PdfViewerSurface | null;
  /** Forwards a focus request to a capability's private native peer (an
   *  editor's content element, a terminal's input). Null for widgets whose
   *  host element or control element is itself the focusable peer. */
  capabilityFocus: (() => void) | null;
  autoGrowRows: number | null;
  readonly capabilityDisposers: Array<() => void>;
  parent: WidgetId | null;
  children: WidgetId[];
  iconClass: string | null;
  glyphSpec: GlyphSpec | null;
  tooltipText: string | null;
  tooltipDispose: (() => void) | null;
  interactions: Partial<InteractionState>;
  visibilityObserver: IntersectionObserver | null;
  fileDragDisposer: (() => void) | null;
  fileDragBlobUrl: string | null;
  titleLabelEditCancel: ((emit: boolean) => void) | null;
  nativeButtonPointerOperations?: Map<number, { operation: number; ready: boolean }>;
  nativeButtonKeyOperation?: { operation: number; key: " " | "Enter" };
  nativeButtonProgrammaticOperation?: number;
  nativeCheckPointerOperations?: Map<number, { operation: number; ready: boolean }>;
  nativeCheckKeyOperation?: number;
  nativeCheckProgrammaticOperation?: number;
  nativeCheckSettlement?: { operation: number; timer: number | null };
  sliderProjection?: {
    issuedRevision: number;
    acceptedRevision: number;
    accepted: SliderProjectionValue | null;
    token: object | null;
  };
  sliderIsolation?: { disabled: boolean; tabIndex: string | null };
  sliderIsolationApplied?: boolean;
  nativeSliderOperations?: Map<
    number,
    {
      operation: number;
      cause: SliderInputCause;
      pointerId?: number;
      phase: "active" | "up" | "failed";
      inputSeen: boolean;
      timer: number | null;
    }
  >;
  nativeSliderPointers?: Map<number, number>;
  nativeSliderKeyDefault?: number;
  nativeSliderLastInput?: number;
}

interface TerminalSurfaceLease {
  readonly surface: TerminalSurface;
  owner: Attachment | null;
}

const terminalSurfaceLeases = new Map<WidgetId, TerminalSurfaceLease>();

function preserveTerminalSurface(attachment: Attachment): void {
  const lease = terminalSurfaceLeases.get(attachment.id);
  if (lease?.owner !== attachment) return;
  lease.owner = null;
  queueMicrotask(() => {
    const current = terminalSurfaceLeases.get(attachment.id);
    if (current !== lease || current.owner) return;
    terminalSurfaceLeases.delete(attachment.id);
    current.surface.dispose();
  });
}

interface DragTrack {
  readonly attachment: Attachment;
  readonly pointerType: "mouse" | "touch" | "pen" | "unknown";
  readonly startX: number;
  readonly startY: number;
  lastX: number;
  lastY: number;
}

// Native drag details are deliberately confined to this renderer. The
// semantic contract carries paths and bytes, never MIME/DataTransfer objects.
const FILE_PATHS_TYPE = "application/x-grid-path";
const FILE_ITEM_TYPE = "application/x-yore-item-id";
// HTML dragover protects DataTransfer values. Keep only the current native
// gesture's payload so another root can negotiate that same real drop.
const activeFileDrags = new WeakMap<
  Document,
  {
    source: Attachment;
    paths: readonly string[];
    itemId?: string;
  }
>();
function fileDragPayload(data: DataTransfer | null, document: Document) {
  const active = activeFileDrags.get(document);
  const types = Array.from(data?.types ?? []);
  if (active && (types.includes(FILE_PATHS_TYPE) || types.includes(FILE_ITEM_TYPE)))
    return { paths: active.paths, itemId: active.itemId };
  return { paths: filePaths(data), itemId: data?.getData(FILE_ITEM_TYPE) || undefined };
}

const DOWNLOAD_URL_TYPE = "DownloadURL";

function filePaths(data: DataTransfer | null): readonly string[] {
  if (!data || !data.types.includes(FILE_PATHS_TYPE)) return [];
  const value = data.getData(FILE_PATHS_TYPE);
  return value ? value.split("\n").filter(Boolean) : [];
}

function hasFiles(data: DataTransfer | null): boolean {
  return Boolean(data && data.types.includes("Files"));
}

function safeDownloadName(name: string): string {
  return name.replace(/:/g, "_");
}

function absoluteDownloadUrl(url: string): string {
  try {
    return new URL(url, location.href).href;
  } catch {
    return url;
  }
}

// Project shared semantic defaults into the existing low-specificity recipe
// rules. Authored inline styles and named refinements retain their precedence.
export function buttonRecipeCss(): string {
  const { layout, paint, disabled } = BUTTON_DEFAULTS;
  const padding = layout.padding;
  const type = paint.typography;
  const border = paint.border;
  const focus = paint.states.focus.outline;
  return `
[data-yore-recipe="button"] { box-sizing:${layout.boxSizing}; min-width:${length(layout.minWidth)}; border:${border.width}px ${border.pattern} ${color(border.color)}; border-radius:${paint.radius}px; padding:${padding.top}px ${padding.right}px ${padding.bottom}px ${padding.left}px; background:${color(paint.background)}; color:${color(paint.foreground)}; font-family:inherit; text-align:${type.align}; font-size:${type.size}px; letter-spacing:${type.letterSpacing}em; line-height:${length(type.lineHeight)}; cursor:var(--cursor-${paint.cursor}, ${paint.cursor}); }
[data-yore-recipe="button"]:hover:not(:disabled) { background:${color(paint.states.hover.background)}; }
[data-yore-recipe="button"]:active:not(:disabled) { background:${color(paint.states.pressed.background)}; }
[data-yore-recipe="button"]:focus-visible { outline:${focus.width}px ${focus.pattern} ${color(focus.color)}; outline-offset:${focus.offset}px; }
[data-yore-recipe="button"]:disabled { opacity:${disabled.opacity}; cursor:var(--cursor-${disabled.cursor}, ${disabled.cursor}); pointer-events:${disabled.pointerEvents}; }
${toolButtonRecipeCss()}
${tintButtonRecipeCss()}
${ghostButtonRecipeCss()}
`;
}

function toolButtonRecipeCss(): string {
  const { layout, paint, semanticPressed, disabled, disabledDirectIcon } = TOOL_BUTTON_DEFAULTS;
  const padding = layout.padding;
  const type = paint.typography;
  const border = paint.border;
  const selectedBorder = semanticPressed.border;
  return `
[data-yore-recipe="tool-button"] { box-sizing:${layout.boxSizing}; display:${layout.inline ? "inline-" : ""}flex; align-items:${layout.align}; justify-content:${layout.justify}; flex:${layout.grow} ${layout.shrink} auto; min-width:${length(layout.minWidth)}; gap:${layout.gap}px; border:${border.width}px ${border.pattern} ${color(border.color)}; border-radius:${paint.radius}px; padding:${padding.top}px ${padding.right}px ${padding.bottom}px ${padding.left}px; background:${color(paint.background)}; color:${color(paint.foreground)}; font-family:${domFontFamily(type.family)}; text-align:${type.align}; font-size:${type.size}px; letter-spacing:${type.letterSpacing}em; line-height:${length(type.lineHeight)}; cursor:var(--cursor-${paint.cursor}, ${paint.cursor}); }
[data-yore-recipe="tool-button"]:hover:not(:disabled) { background:${color(paint.states.hover.background)}; }
[data-yore-recipe="tool-button"]:active:not(:disabled) { background:${color(paint.states.pressed.background)}; }
[data-yore-recipe="tool-button"][aria-pressed="true"] { background:${color(semanticPressed.background)}; border-color:${color(selectedBorder.color)}; }
[data-yore-recipe="tool-button"]:disabled { opacity:${disabled.opacity}; cursor:var(--cursor-${disabled.cursor}, ${disabled.cursor}); pointer-events:${disabled.pointerEvents}; }
[data-yore-recipe="tool-button"]:disabled:has(> .px-icon) { background:${color(disabledDirectIcon.background)} !important; }
`;
}

function tintButtonRecipeCss(): string {
  const { layout, paint, disabled } = TINT_BUTTON_DEFAULTS;
  const padding = layout.padding;
  const type = paint.typography;
  const border = paint.border;
  return `
[data-yore-recipe="tint-button"] { box-sizing:${layout.boxSizing}; min-width:${length(layout.minWidth)}; border:${border.width}px ${border.pattern} ${color(border.color)}; border-radius:${paint.radius}px; padding:${padding.top}px ${padding.right}px ${padding.bottom}px ${padding.left}px; background:${color(paint.background)}; color:${color(paint.foreground)}; font-family:inherit; text-align:${type.align}; font-size:${type.size}px; letter-spacing:${type.letterSpacing}em; line-height:${type.lineHeight}; cursor:var(--cursor-${paint.cursor}, ${paint.cursor}); }
[data-yore-recipe="tint-button"]:hover:not(:disabled) { background:${color(paint.states.hover.background)}; }
[data-yore-recipe="tint-button"]:active:not(:disabled) { background:${color(paint.states.pressed.background)}; }
[data-yore-recipe="tint-button"]:disabled { opacity:${disabled.opacity}; cursor:var(--cursor-${disabled.cursor}, ${disabled.cursor}); pointer-events:${disabled.pointerEvents}; }
`;
}

function ghostButtonRecipeCss(): string {
  const { layout, paint, disabled } = GHOST_BUTTON_DEFAULTS;
  const padding = layout.padding;
  const type = paint.typography;
  const border = paint.border;
  return `
[data-yore-recipe="ghost-button"] { box-sizing:${layout.boxSizing}; min-width:${length(layout.minWidth)}; border:${border.width}px ${border.pattern} ${color(border.color)}; border-radius:${paint.radius}px; padding:${padding.top}px ${padding.right}px ${padding.bottom}px ${padding.left}px; background:${color(paint.background)}; color:${color(paint.foreground)}; font-family:inherit; text-align:${type.align}; font-size:${type.size}px; letter-spacing:${type.letterSpacing}em; line-height:${length(type.lineHeight)}; cursor:var(--cursor-${paint.cursor}, ${paint.cursor}); }
[data-yore-recipe="ghost-button"]:disabled { opacity:${disabled.opacity}; }
`;
}

function tabsSegmentedRecipeCss(): string {
  const segmentedBar = SEGMENTED_BAR_DEFAULTS;
  const segmented = SEGMENTED_ITEM_DEFAULTS;
  const pillBar = SEGMENTED_PILL_BAR_DEFAULTS;
  const pill = SEGMENTED_PILL_ITEM_DEFAULTS;
  const tabs = TABS_DEFAULTS;
  const tab = TAB_DEFAULTS;
  const subtleTabs = TABS_SUBTLE_DEFAULTS;
  const subtleTab = TAB_SUBTLE_DEFAULTS;
  const rule = (value: { width: number; pattern: string; color: ThemeColor }) =>
    `${value.width}px ${value.pattern} ${color(value.color)}`;
  const pad = (value: Insets) =>
    `${value.top}px ${value.right}px ${value.bottom}px ${value.left}px`;
  const line = (value: number | Length | "normal") =>
    typeof value === "number" ? `${value}` : value === "normal" ? value : length(value);
  const item = segmented.paint;
  const itemType = item.typography;
  const pillPaint = pill.paint;
  const pillType = pillPaint.typography;
  const tabPaint = tab.paint;
  const subtlePaint = subtleTab.paint;
  return `
[data-yore-recipe="segmented-bar"] { box-sizing:${segmentedBar.layout.boxSizing}; display:flex; align-items:${segmentedBar.layout.align}; justify-content:${segmentedBar.layout.justify}; border-bottom:${rule(segmentedBar.paint.borderBottom)}; }
[data-yore-recipe="segmented-item"] { box-sizing:${segmented.layout.boxSizing}; display:block; min-width:${length(segmented.layout.minWidth)}; border:${rule(item.border)}; border-radius:${borderRadius(item.radius)}; background:${color(item.background)}; color:${color(item.foreground)}; padding:${pad(segmented.layout.padding)}; font-family:inherit; text-align:${itemType.align}; font-size:${itemType.size}px; letter-spacing:${itemType.letterSpacing}em; line-height:${line(itemType.lineHeight)}; cursor:var(--cursor-${item.cursor}, ${item.cursor}); }
[data-yore-recipe="segmented-item"][aria-pressed="true"] { background:${color(segmented.semanticPressed.background)}; }
[data-yore-recipe="segmented-item"]:disabled { opacity:${segmented.disabled.opacity}; }
[data-yore-recipe="segmented-pill-bar"] { box-sizing:${pillBar.layout.boxSizing}; display:flex; align-items:${pillBar.layout.align}; gap:${pillBar.layout.gap}px; }
[data-yore-recipe="segmented-pill-item"] { box-sizing:${pill.layout.boxSizing}; display:block; flex:${pill.layout.grow} ${pill.layout.shrink} ${length(pill.layout.basis)}; min-width:${length(pill.layout.minWidth)}; border:${rule(pillPaint.border)}; border-radius:${borderRadius(pillPaint.radius)}; padding:${pad(pill.layout.padding)}; background:${color(pillPaint.background)}; color:${color(pillPaint.foreground)}; font-family:inherit; text-align:${pillType.align}; font-size:${pillType.size}px; letter-spacing:${pillType.letterSpacing}em; line-height:${line(pillType.lineHeight)}; cursor:var(--cursor-${pillPaint.cursor}, ${pillPaint.cursor}); }
[data-yore-recipe="segmented-pill-item"][data-yore-first-sibling] { border-radius:${borderRadius(pill.firstSibling.radius)}; }
[data-yore-recipe="segmented-pill-item"][data-yore-last-sibling] { border-radius:${borderRadius(pill.lastSibling.radius)}; }
[data-yore-recipe="segmented-pill-item"]:not([data-yore-first-sibling]) { border-left:${rule(pill.nonFirstSibling.borderLeft)}; }
[data-yore-recipe="segmented-pill-item"]:hover { background:${color(pillPaint.states.hover.background)}; }
[data-yore-recipe="segmented-pill-item"][aria-pressed="true"] { border-color:${color(pill.semanticPressed.border.color)}; background:${color(pill.semanticPressed.background)}; color:${color(pill.semanticPressed.foreground)}; }
[data-yore-recipe="segmented-pill-item"]:disabled { opacity:${pill.disabled.opacity}; }
${tabsCss("tabs", tabs)}
${tabCss("tab", tabPaint, tab.layout, tab.semanticSelected)}
${tabsCss("tabs-subtle", subtleTabs)}
${tabCss("tab-subtle", subtlePaint, subtleTab.layout, subtleTab.semanticSelected)}
${connectedTabsCss()}
`;

  // Connected tabs (see TABS_CONNECTED_DEFAULTS). No overflow declaration:
  // the selected tab's overhang must paint over the strip's rule, which a
  // scroll container would clip.
  function connectedTabsCss() {
    const strip = TABS_CONNECTED_DEFAULTS;
    const tab = TAB_CONNECTED_DEFAULTS;
    const panel = TAB_PANEL_DEFAULTS;
    const paint = tab.paint;
    const type = paint.typography;
    const hover = paint.states.hover;
    const focus = paint.states.focus.outline;
    const selected = tab.semanticSelected;
    const lifted = tab.semanticSelectedLayout;
    return `[data-yore-recipe="tabs-connected"] { box-sizing:${strip.layout.boxSizing}; display:flex; flex-wrap:nowrap; align-items:flex-end; gap:${strip.layout.gap}px; padding:${pad(strip.layout.padding)}; border-bottom:${rule(strip.paint.borderBottom)}; background:${color(strip.paint.background)}; }
[data-yore-recipe="tab-connected"] { box-sizing:${tab.layout.boxSizing}; display:inline-flex; align-items:${tab.layout.align}; flex:${tab.layout.grow} ${tab.layout.shrink} ${length(tab.layout.basis)}; min-width:${length(tab.layout.minWidth)}; gap:${tab.layout.gap}px; margin:${pad(tab.layout.margin)}; border:${rule(paint.border)}; border-bottom:${rule(paint.borderBottom)}; border-radius:${borderRadius(paint.radius)}; padding:${pad(tab.layout.padding)}; background:${color(paint.background)}; color:${color(paint.foreground)}; font-family:${domFontFamily(type.family)}; text-align:${type.align}; font-size:${type.size}px; white-space:${type.nowrap ? "nowrap" : "normal"}; outline:${paint.outline}; cursor:var(--cursor-${paint.cursor}, ${paint.cursor}); }
[data-yore-recipe="tab-connected"]:hover { background:${color(hover.background)}; color:${color(hover.foreground)}; }
[data-yore-recipe="tab-connected"][aria-selected="true"] { margin:${pad(lifted.margin)}; padding:${pad(lifted.padding)}; border-color:${color(selected.border.color)}; border-bottom:${rule(selected.borderBottom)}; background:${color(selected.background)}; color:${color(selected.foreground)}; }
[data-yore-recipe="tab-connected"]:focus-visible { outline:${focus.width}px ${focus.pattern} ${color(focus.color)}; outline-offset:${focus.offset}px; }
[data-yore-recipe="tab-panel"] { box-sizing:${panel.layout.boxSizing}; border-top:${rule(panel.paint.borderTop)}; border-right:${rule(panel.paint.borderRight)}; border-bottom:${rule(panel.paint.borderBottom)}; border-left:${rule(panel.paint.borderLeft)}; background:${color(panel.paint.background)}; }`;
  }

  function tabsCss(recipe: string, value: typeof TABS_DEFAULTS | typeof TABS_SUBTLE_DEFAULTS) {
    return `[data-yore-recipe="${recipe}"] { box-sizing:${value.layout.boxSizing}; display:flex; flex-wrap:${value.layout.wrap ? "wrap" : "nowrap"}; gap:${value.layout.gap}px; padding:${pad(value.layout.padding)}; border-bottom:${rule(value.paint.borderBottom)}; background:${color(value.paint.background)}; overflow-x:${value.layout.overflowX}; overflow-y:${value.layout.overflowY}; scrollbar-width:${value.paint.scrollbar}; }`;
  }

  function tabCss(
    recipe: string,
    paint: typeof TAB_DEFAULTS.paint | typeof TAB_SUBTLE_DEFAULTS.paint,
    layout: typeof TAB_DEFAULTS.layout | typeof TAB_SUBTLE_DEFAULTS.layout,
    selected: typeof TAB_DEFAULTS.semanticSelected | typeof TAB_SUBTLE_DEFAULTS.semanticSelected,
  ) {
    const type = paint.typography;
    const focus = paint.states.focus.outline;
    return `
[data-yore-recipe="${recipe}"] { box-sizing:${layout.boxSizing}; display:inline-flex; align-items:${layout.align}; flex:${layout.grow} ${layout.shrink} ${length(layout.basis)}; gap:${layout.gap}px; margin:${pad(layout.margin)}; border:${rule(paint.border)}; border-bottom:${rule(paint.borderBottom)}; border-radius:${borderRadius(paint.radius)}; padding:${pad(layout.padding)}; background:${color(paint.background)}; color:${color(paint.foreground)}; font-family:${domFontFamily(type.family)}; text-align:${type.align}; font-size:${type.size}px; white-space:${type.nowrap ? "nowrap" : "normal"}; outline:${paint.outline}; cursor:var(--cursor-${paint.cursor}, ${paint.cursor}); }
[data-yore-recipe="${recipe}"]:hover { color:${color(paint.states.hover.foreground)}; }
[data-yore-recipe="${recipe}"][aria-selected="true"] { border-color:${color(selected.border.color)}; border-bottom:${rule(selected.borderBottom)}; background:${color(selected.background)}; color:${color(selected.foreground)}; font-weight:${selected.weight}; }
[data-yore-recipe="${recipe}"]:focus-visible { outline:${focus.width}px ${focus.pattern} ${color(focus.color)}; outline-offset:${focus.offset}px; }`;
  }
}

function statusHeaderRecipeCss(): string {
  const status = STATUS_BAR_DEFAULTS;
  const header = DATA_TABLE_HEADER_DEFAULTS.paint;
  const sortable = DATA_TABLE_HEADER_SORTABLE_DEFAULTS;
  const padding = status.layout.padding;
  return `
[data-yore-recipe="data-table-header"], [data-yore-recipe="data-table-header-sortable"] { background-color:${color(header.background)}; background-image:${linearGradient(header.linearGradient)}; }
[data-yore-recipe="data-table-header-sortable"]:hover { background-image:${linearGradient(sortable.paint.states.hover.linearGradient)}; }
[data-yore-recipe="status-bar"] { box-sizing:${status.layout.boxSizing}; display:flex; align-items:${status.layout.align}; min-height:${length(status.layout.minHeight)}; padding:${padding.top}px ${padding.right}px ${padding.bottom}px ${padding.left}px; border-top:${status.paint.borderTop.width}px ${status.paint.borderTop.pattern} ${color(status.paint.borderTop.color)}; background:${color(status.paint.background)}; color:${color(status.paint.foreground)}; font-size:${status.paint.typography.size}px; white-space:${status.paint.typography.nowrap ? "nowrap" : "normal"}; }
`;
}

const RETAINED_CSS =
  STYLED_TEXT_CSS +
  `
[hidden] { display:none !important; }
[data-yore-file-drop-active] { outline:1px solid rgb(var(--c-accent) / .85); outline-offset:-1px; }
[data-yore-animation="marquee"] { will-change:transform; }
@keyframes yore-retained-marquee { from { transform:translateX(0); } to { transform:translateX(-50%); } }
[data-yore-animation="pulse"] { will-change:opacity; }
@keyframes yore-retained-pulse { 0%,100% { opacity:.85; } 50% { opacity:1; } }
[data-yore-animation="attention"] { will-change:opacity,transform; }
@keyframes yore-widget-attention { 0%,100% { opacity:1; transform:scale(1); } 50% { opacity:.6; transform:scale(1.3); } }
[data-yore-animation="background-pulse"] { will-change:background-color; }
@keyframes yore-widget-background-pulse { 0%,100% { background-color:var(--yore-animation-from); } 50% { background-color:var(--yore-animation-to); } }
@media (prefers-reduced-motion:reduce) { [data-yore-animation] { animation:none !important; } }
[data-yore-recipe="link"] { color:inherit; }
#preview-stamp { z-index:var(--z-desktop); text-shadow:0 1px 0 rgb(var(--c-bg) / .5); }
[data-yore-recipe="window"] { box-sizing:border-box; }
[data-yore-recipe="toolbar"] { box-sizing:${TOOLBAR_DEFAULTS.layout.boxSizing}; display:flex; align-items:${TOOLBAR_DEFAULTS.layout.align}; min-width:${length(TOOLBAR_DEFAULTS.layout.minWidth)}; min-height:${length(TOOLBAR_DEFAULTS.layout.minHeight)}; gap:${TOOLBAR_DEFAULTS.layout.gap}px; padding:${TOOLBAR_DEFAULTS.layout.padding.top}px ${TOOLBAR_DEFAULTS.layout.padding.right}px ${TOOLBAR_DEFAULTS.layout.padding.bottom}px ${TOOLBAR_DEFAULTS.layout.padding.left}px; border-bottom:${TOOLBAR_DEFAULTS.paint.borderBottom.width}px ${TOOLBAR_DEFAULTS.paint.borderBottom.pattern} ${color(TOOLBAR_DEFAULTS.paint.borderBottom.color)}; background:${color(TOOLBAR_DEFAULTS.paint.background)}; overflow-x:${TOOLBAR_DEFAULTS.layout.overflowX}; overflow-y:${TOOLBAR_DEFAULTS.layout.overflowY}; }
${buttonRecipeCss()}
[data-yore-recipe="input"] { box-sizing:border-box; min-width:0; height:26px; border:1px solid rgb(var(--c-accent) / .4); border-radius:0; padding:4px 8px; background:var(--bg-input); color:rgb(var(--c-fg)); font-family:${domFontFamily("ui")}; font-size:16px; letter-spacing:.03em; outline:none; }
input[data-yore-recipe="input"]:focus { border-color:rgb(var(--c-accent) / .8); }
textarea[data-yore-recipe="input"] { width:100%; height:auto; padding:4px 6px; color:rgb(var(--c-fg) / .9); font-family:${domFontFamily("ui")}; font-size:14px; letter-spacing:.03em; }
textarea[data-yore-recipe="input"]:focus { border-color:rgb(var(--c-accent) / .4); outline:1px solid rgb(var(--c-accent) / .6); outline-offset:-1px; }
[data-yore-recipe="select"] { box-sizing:border-box; display:inline-block; position:relative; min-width:0; border:1px solid rgb(var(--c-accent) / .4); border-radius:0; padding:4px 22px 4px 6px; background:var(--bg-input); color:rgb(var(--c-fg) / .9); font-family:${domFontFamily("ui")}; font-size:14px; letter-spacing:.03em; line-height:18px; outline:none; cursor:var(--cursor-pointer, pointer); user-select:none; }
[data-yore-recipe="select"]:hover { background:rgb(var(--c-accent) / .05); }
[data-yore-recipe="select"]:focus-within { outline:1px solid rgb(var(--c-accent) / .6); outline-offset:-1px; }
[data-yore-recipe="listbox"] { box-sizing:border-box; display:flex; flex-direction:column; min-width:120px; max-height:360px; overflow-y:auto; border:1px solid rgb(var(--c-accent) / .55); background:var(--bg-window); color:rgb(var(--c-fg)); box-shadow:2px 2px 0 rgb(var(--c-accent) / .2); padding:2px 0; font-family:${domFontFamily("ui")}; font-size:14px; pointer-events:auto; }
[data-yore-recipe="list-row"] { box-sizing:border-box; }
[data-yore-recipe="scroll-region"] { position:relative; }
${statusHeaderRecipeCss()}
${tabsSegmentedRecipeCss()}
[data-yore-recipe="taskbar-start"] { background:var(--bg-start); }
[data-yore-recipe="taskbar-start"]:hover { background:rgb(var(--c-accent) / .12); }
[data-yore-recipe="taskbar-start"]:active { background:rgb(var(--c-accent) / .18); }
[data-yore-recipe="taskbar-start"][aria-pressed="true"] { background:rgb(var(--c-accent) / .18); }
[data-yore-recipe="throbber"] { perspective:80px; }
[data-yore-recipe="throbber"] .px-icon { transform-style:preserve-3d; }
[data-yore-recipe="throbber"][aria-busy="true"] .px-icon, [data-yore-recipe="throbber"]:hover .px-icon { animation:yore-retained-throbber-spin 1.6s linear infinite; }
[data-yore-recipe="throbber"]:hover:not([aria-busy="true"]) .px-icon { animation-duration:.9s; }
[data-yore-recipe="throbber"]:hover { cursor:var(--cursor-pointer, pointer); }
@keyframes yore-retained-throbber-spin { from { transform:rotateX(-12deg) rotateY(0deg); } to { transform:rotateX(-12deg) rotateY(360deg); } }
@media (prefers-reduced-motion:reduce) { [data-yore-recipe="throbber"] .px-icon { animation:none !important; } }
[data-yore-recipe="progress"], [data-yore-recipe="progress-chunky"] { box-sizing:border-box; display:block; width:100%; height:${PROGRESS_DEFAULTS.height}px; appearance:none; border:1px solid rgb(var(--c-accent) / ${PROGRESS_DEFAULTS.borderOpacity}); border-radius:0; overflow:hidden; background:var(--bg-input); }
[data-yore-recipe="progress-chunky"] { height:${PROGRESS_DEFAULTS.chunkyHeight}px; border-color:rgb(var(--c-fg) / .4); }
[data-yore-recipe="progress"]::-webkit-progress-bar, [data-yore-recipe="progress-chunky"]::-webkit-progress-bar { background:var(--bg-input); }
[data-yore-recipe="progress"]::-webkit-progress-value { background:rgb(var(--c-accent) / ${PROGRESS_DEFAULTS.fillOpacity}); transition:width ${PROGRESS_DEFAULTS.transitionMs}ms linear; }
[data-yore-recipe="progress-chunky"]::-webkit-progress-value { background:repeating-linear-gradient(90deg, rgb(var(--c-accent) / ${PROGRESS_DEFAULTS.chunkyOpacity}) 0 ${PROGRESS_DEFAULTS.chunkWidth}px, transparent ${PROGRESS_DEFAULTS.chunkWidth}px ${PROGRESS_DEFAULTS.chunkPeriod}px); transition:width ${PROGRESS_DEFAULTS.transitionMs}ms linear; }
@property --yore-progress-phase { syntax:"<length>"; inherits:true; initial-value:0px; }
[data-yore-recipe^="progress"]:indeterminate, [data-yore-recipe^="progress"]:indeterminate::-webkit-progress-bar { background-image:linear-gradient(${PROGRESS_INDETERMINATE_RECIPE.angleDegrees}deg, rgb(var(--c-accent) / ${PROGRESS_INDETERMINATE_RECIPE.hatchOpacity}) ${PROGRESS_INDETERMINATE_RECIPE.stops[0] * 100}%, transparent ${PROGRESS_INDETERMINATE_RECIPE.stops[0] * 100}% ${PROGRESS_INDETERMINATE_RECIPE.stops[1] * 100}%, rgb(var(--c-accent) / ${PROGRESS_INDETERMINATE_RECIPE.hatchOpacity}) ${PROGRESS_INDETERMINATE_RECIPE.stops[1] * 100}% ${PROGRESS_INDETERMINATE_RECIPE.stops[2] * 100}%, transparent ${PROGRESS_INDETERMINATE_RECIPE.stops[2] * 100}%); background-position:var(--yore-progress-phase) 0; background-size:${PROGRESS_INDETERMINATE_RECIPE.tileSize}px ${PROGRESS_INDETERMINATE_RECIPE.tileSize}px; }
[data-yore-recipe^="progress"]:indeterminate { background-color:transparent; }
[data-yore-recipe^="progress"]:indeterminate::-webkit-progress-bar { background-color:rgb(var(--c-accent) / ${PROGRESS_INDETERMINATE_RECIPE.trackOpacity}); }
[data-yore-recipe^="progress"]:indeterminate { animation:var(--yore-progress-animation, yore-retained-progress-march ${PROGRESS_INDETERMINATE_RECIPE.periodMs}ms linear infinite); }
[data-yore-recipe^="progress"]:indeterminate::-webkit-progress-bar { animation:none; }
@keyframes yore-retained-progress-march { to { --yore-progress-phase:${PROGRESS_INDETERMINATE_RECIPE.travelX}px; } }
[data-yore-recipe="paper-window"] { box-sizing:border-box; background:var(--sticky-paper); color:var(--sticky-ink); }
[data-yore-recipe="ruled-note"] { box-sizing:border-box; min-width:0; border:0; resize:none; padding:8px 12px; background:repeating-linear-gradient(to bottom, transparent 0, transparent calc(1.5em - 1px), var(--sticky-line-color) calc(1.5em - 1px), var(--sticky-line-color) 1.5em) 0 8px repeat local, var(--sticky-paper); color:inherit; font-family:'Comic Neue',cursive; font-size:16px; line-height:1.5; outline:none; }
[data-yore-recipe="empty-state"] { position:absolute; inset:0; box-sizing:border-box; display:flex; flex-direction:column; align-items:center; justify-content:center; padding:20px; text-align:center; color:rgb(var(--c-fg) / .5); font-style:italic; pointer-events:none; }
[data-yore-recipe="card-table-scene"], [data-yore-recipe="card-table-felt"] { box-sizing:content-box; touch-action:none; }
[data-yore-recipe="card-table-felt"] { background:radial-gradient(circle at 30% 20%, rgb(var(--c-accent) / .08), transparent 60%),radial-gradient(circle at 70% 80%, rgb(var(--c-accent) / .1), transparent 55%),rgb(var(--c-accent) / .05); }
[data-yore-recipe="card-pile"], [data-yore-recipe="card-pile-clear"] { box-sizing:border-box; border:1px solid rgb(var(--c-accent) / .35); border-radius:4px; background:rgb(var(--c-accent) / .03); }
[data-yore-recipe="card-pile-clear"] { border:0; background:transparent; }
[data-yore-recipe="icon-grid"] { position:relative; box-sizing:border-box; align-content:start; justify-content:start; overflow:auto; background-image:linear-gradient(to right, rgb(var(--c-accent) / .02) 1px, transparent 1px),linear-gradient(to bottom, rgb(var(--c-accent) / .02) 1px, transparent 1px); background-size:10px 10px; }
[data-yore-recipe="icon-grid-tile"] { box-sizing:border-box; display:flex; flex-direction:column; align-items:center; justify-content:flex-start; min-width:0; padding:6px 4px; color:rgb(var(--c-fg) / .85); text-align:center; cursor:var(--cursor-pointer, pointer); user-select:none; touch-action:manipulation; }
[data-yore-recipe="icon-grid-tile"][aria-selected="true"] { background:rgb(var(--c-accent) / .18); outline:1px dashed rgb(var(--c-accent) / .55); }
[data-yore-recipe="icon-grid-tile"][data-yore-file-drop-active] { background:rgb(var(--c-accent) / .28); outline-offset:0; }
.yore-window:not(.active) [data-yore-recipe="icon-grid-tile"][aria-selected="true"] { background:rgb(var(--c-fg) / .08); outline-color:rgb(var(--c-fg) / .35); }
[data-yore-recipe="icon-grid-tile"][aria-disabled="true"] { opacity:.45; cursor:default; }
[data-yore-recipe="playing-card"] { box-sizing:border-box; border:1px solid light-dark(rgb(20 30 60 / .55), rgb(220 230 245 / .4)); border-radius:4px; }
[data-yore-recipe="playing-card-back"] { position:absolute; inset:2px; border-radius:3px; background:repeating-linear-gradient(45deg, rgb(var(--c-accent) / .55) 0 4px, rgb(var(--c-accent) / .85) 4px 8px),repeating-linear-gradient(-45deg, transparent 0 6px, rgb(var(--c-accent) / .18) 6px 12px),rgb(var(--c-accent) / .6); }
[data-yore-recipe="card-status"] { font-family:${domFontFamily("ui")}; }
[data-yore-recipe="lcd-device-shell"] { box-sizing:border-box;width:220px;padding:22px 18px 16px;border:1px solid rgb(var(--c-accent) / .5);border-radius:50% / 22%;background:radial-gradient(ellipse at 30% 18%,rgb(255 255 255 / .5) 0%,transparent 55%),linear-gradient(180deg,rgb(var(--c-accent) / .12) 0%,rgb(var(--c-accent) / .04) 100%),var(--bg-window);box-shadow:inset 0 1px 0 rgb(255 255 255 / .4),inset 0 -2px 0 rgb(0 0 0 / .05),2px 2px 0 rgb(var(--c-accent) / .18);position:relative;display:flex;flex-direction:column;align-items:center;gap:14px;}
[data-yore-recipe="lcd-bezel"] { box-sizing:border-box;width:168px;height:112px;border:2px solid rgb(var(--c-accent) / .65);border-radius:4px;background:#6c7860;box-shadow:inset 0 2px 4px rgb(0 0 0 / .35),inset 0 -1px 0 rgb(255 255 255 / .08);position:relative;overflow:hidden;}
[data-yore-recipe="lcd-glow"] { position:absolute;inset:0;background:radial-gradient(ellipse at 50% 40%,light-dark(#c8d7a8,#aac28a) 0%,light-dark(#9eb084,#7c9268) 75%,light-dark(#889a72,#647a52) 100%);}
[data-yore-recipe="lcd-button"] { box-sizing:border-box;width:32px;height:32px;min-width:auto;padding:3px 12px;border:1px solid rgb(var(--c-accent) / .55);border-radius:50%;background:radial-gradient(circle at 35% 30%,rgb(255 255 255 / .45) 0%,transparent 55%),var(--bg-button);box-shadow:0 1px 0 rgb(255 255 255 / .35) inset,0 -1px 0 rgb(0 0 0 / .08) inset,1px 1px 0 rgb(var(--c-accent) / .18);color:rgb(var(--c-fg) / .85);font-family:${domFontFamily("ui")};font-size:14px;cursor:var(--cursor-pointer,pointer);transition:transform 80ms,box-shadow 80ms;}
[data-yore-recipe="lcd-button"]:hover:not(:disabled) { background:rgb(var(--c-accent) / .1); }
[data-yore-recipe="lcd-button"]:active:not(:disabled) { transform:translateY(1px);box-shadow:0 1px 1px rgb(0 0 0 / .15) inset,1px 1px 0 rgb(var(--c-accent) / .18); }
[data-yore-recipe="lcd-brand"] { margin-top:-2px;color:rgb(var(--c-fg) / .55);font-family:${domFontFamily("ui")};font-size:11px;letter-spacing:.2em;text-transform:uppercase; }
[data-yore-paint-hover~="background"]:hover:not(:disabled) { background-color:var(--yore-hover-background) !important; }
[data-yore-paint-hover~="foreground"]:hover:not(:disabled) { color:var(--yore-hover-foreground) !important; }
[data-yore-paint-hover~="border"]:hover:not(:disabled) { border:var(--yore-hover-border) !important; }
[data-yore-paint-hover~="borderBottom"]:hover:not(:disabled) { border-bottom:var(--yore-hover-borderBottom) !important; }
[data-yore-paint-hover~="shadow"]:hover:not(:disabled) { box-shadow:var(--yore-hover-shadow) !important; }
[data-yore-paint-hover~="opacity"]:hover:not(:disabled) { opacity:var(--yore-hover-opacity) !important; }
[data-yore-paint-hover~="weight"]:hover:not(:disabled) { font-weight:var(--yore-hover-weight) !important; }
[data-yore-paint-hover~="transform"]:hover:not(:disabled) { transform:var(--yore-hover-transform) !important; }
[data-yore-paint-hover~="linearGradient"]:hover:not(:disabled) { background-image:var(--yore-hover-linearGradient) !important; }
[data-yore-paint-hover~="cursor"]:hover:not(:disabled) { cursor:var(--yore-hover-cursor) !important; }
*:hover > [data-yore-paint-parentHover~="background"] { background-color:var(--yore-parentHover-background) !important; }
*:hover > [data-yore-paint-parentHover~="foreground"] { color:var(--yore-parentHover-foreground) !important; }
*:hover > [data-yore-paint-parentHover~="border"] { border:var(--yore-parentHover-border) !important; }
*:hover > [data-yore-paint-parentHover~="borderBottom"] { border-bottom:var(--yore-parentHover-borderBottom) !important; }
*:hover > [data-yore-paint-parentHover~="shadow"] { box-shadow:var(--yore-parentHover-shadow) !important; }
*:hover > [data-yore-paint-parentHover~="opacity"] { opacity:var(--yore-parentHover-opacity) !important; }
*:hover > [data-yore-paint-parentHover~="weight"] { font-weight:var(--yore-parentHover-weight) !important; }
*:hover > [data-yore-paint-parentHover~="transform"] { transform:var(--yore-parentHover-transform) !important; }
*:hover > [data-yore-paint-parentHover~="linearGradient"] { background-image:var(--yore-parentHover-linearGradient) !important; }
*:hover > [data-yore-paint-parentHover~="cursor"] { cursor:var(--yore-parentHover-cursor) !important; }
[data-yore-paint-pressed~="background"]:active:not(:disabled) { background-color:var(--yore-pressed-background) !important; }
[data-yore-paint-pressed~="foreground"]:active:not(:disabled) { color:var(--yore-pressed-foreground) !important; }
[data-yore-paint-pressed~="border"]:active:not(:disabled) { border:var(--yore-pressed-border) !important; }
[data-yore-paint-pressed~="borderBottom"]:active:not(:disabled) { border-bottom:var(--yore-pressed-borderBottom) !important; }
[data-yore-paint-pressed~="shadow"]:active:not(:disabled) { box-shadow:var(--yore-pressed-shadow) !important; }
[data-yore-paint-pressed~="opacity"]:active:not(:disabled) { opacity:var(--yore-pressed-opacity) !important; }
[data-yore-paint-pressed~="weight"]:active:not(:disabled) { font-weight:var(--yore-pressed-weight) !important; }
[data-yore-paint-pressed~="transform"]:active:not(:disabled) { transform:var(--yore-pressed-transform) !important; }
[data-yore-paint-pressed~="linearGradient"]:active:not(:disabled) { background-image:var(--yore-pressed-linearGradient) !important; }
[data-yore-paint-pressed~="cursor"]:active:not(:disabled) { cursor:var(--yore-pressed-cursor) !important; }
/* The repeated :is raises selected to the same specificity as hover's
 * :hover:not(:disabled); source order then preserves the retained contract
 * that signal-selected paint wins while the pointer rests on the row. */
[data-yore-paint-selected~="background"]:is([aria-selected="true"],[aria-pressed="true"]):is([aria-selected="true"],[aria-pressed="true"]) { background-color:var(--yore-selected-background) !important; }
[data-yore-paint-selected~="foreground"]:is([aria-selected="true"],[aria-pressed="true"]):is([aria-selected="true"],[aria-pressed="true"]) { color:var(--yore-selected-foreground) !important; }
[data-yore-paint-selected~="border"]:is([aria-selected="true"],[aria-pressed="true"]):is([aria-selected="true"],[aria-pressed="true"]) { border:var(--yore-selected-border) !important; }
[data-yore-paint-selected~="borderBottom"]:is([aria-selected="true"],[aria-pressed="true"]):is([aria-selected="true"],[aria-pressed="true"]) { border-bottom:var(--yore-selected-borderBottom) !important; }
[data-yore-paint-selected~="shadow"]:is([aria-selected="true"],[aria-pressed="true"]):is([aria-selected="true"],[aria-pressed="true"]) { box-shadow:var(--yore-selected-shadow) !important; }
[data-yore-paint-selected~="opacity"]:is([aria-selected="true"],[aria-pressed="true"]):is([aria-selected="true"],[aria-pressed="true"]) { opacity:var(--yore-selected-opacity) !important; }
[data-yore-paint-selected~="weight"]:is([aria-selected="true"],[aria-pressed="true"]):is([aria-selected="true"],[aria-pressed="true"]) { font-weight:var(--yore-selected-weight) !important; }
[data-yore-paint-selected~="transform"]:is([aria-selected="true"],[aria-pressed="true"]):is([aria-selected="true"],[aria-pressed="true"]) { transform:var(--yore-selected-transform) !important; }
[data-yore-paint-selected~="linearGradient"]:is([aria-selected="true"],[aria-pressed="true"]):is([aria-selected="true"],[aria-pressed="true"]) { background-image:var(--yore-selected-linearGradient) !important; }
[data-yore-paint-selected~="cursor"]:is([aria-selected="true"],[aria-pressed="true"]):is([aria-selected="true"],[aria-pressed="true"]) { cursor:var(--yore-selected-cursor) !important; }
[data-yore-paint-selected~="outline"]:is([aria-selected="true"],[aria-pressed="true"]):is([aria-selected="true"],[aria-pressed="true"]) { outline:var(--yore-selected-outline) !important; outline-offset:var(--yore-selected-outline-offset) !important; }
[data-yore-paint-focus~="background"]:focus { background-color:var(--yore-focus-background) !important; }
[data-yore-paint-focus~="foreground"]:focus { color:var(--yore-focus-foreground) !important; }
[data-yore-paint-focus~="border"]:focus { border:var(--yore-focus-border) !important; }
[data-yore-paint-focus~="borderBottom"]:focus { border-bottom:var(--yore-focus-borderBottom) !important; }
[data-yore-paint-focus~="shadow"]:focus { box-shadow:var(--yore-focus-shadow) !important; }
[data-yore-paint-focus~="opacity"]:focus { opacity:var(--yore-focus-opacity) !important; }
[data-yore-paint-focus~="weight"]:focus { font-weight:var(--yore-focus-weight) !important; }
[data-yore-paint-focus~="transform"]:focus { transform:var(--yore-focus-transform) !important; }
[data-yore-paint-focus~="linearGradient"]:focus { background-image:var(--yore-focus-linearGradient) !important; }
[data-yore-paint-focus~="cursor"]:focus { cursor:var(--yore-focus-cursor) !important; }
[data-yore-paint-focus~="outline"]:focus { outline:var(--yore-focus-outline) !important; outline-offset:var(--yore-focus-outline-offset) !important; }
[data-yore-paint-focusWithin~="background"]:focus-within { background-color:var(--yore-focusWithin-background) !important; }
[data-yore-paint-focusWithin~="foreground"]:focus-within { color:var(--yore-focusWithin-foreground) !important; }
[data-yore-paint-focusWithin~="border"]:focus-within { border:var(--yore-focusWithin-border) !important; }
[data-yore-paint-focusWithin~="borderBottom"]:focus-within { border-bottom:var(--yore-focusWithin-borderBottom) !important; }
[data-yore-paint-focusWithin~="shadow"]:focus-within { box-shadow:var(--yore-focusWithin-shadow) !important; }
[data-yore-paint-focusWithin~="opacity"]:focus-within { opacity:var(--yore-focusWithin-opacity) !important; }
[data-yore-paint-focusWithin~="weight"]:focus-within { font-weight:var(--yore-focusWithin-weight) !important; }
[data-yore-paint-focusWithin~="transform"]:focus-within { transform:var(--yore-focusWithin-transform) !important; }
[data-yore-paint-focusWithin~="linearGradient"]:focus-within { background-image:var(--yore-focusWithin-linearGradient) !important; }
[data-yore-paint-focusWithin~="cursor"]:focus-within { cursor:var(--yore-focusWithin-cursor) !important; }
[data-yore-paint-focusWithin~="outline"]:focus-within { outline:var(--yore-focusWithin-outline) !important; outline-offset:var(--yore-focusWithin-outline-offset) !important; }
[data-yore-paint-hover~="underline"]:hover { text-decoration:underline !important; }
[data-yore-paint-hover~="underlineColor"]:hover { text-decoration-color:var(--yore-hover-underlineColor) !important; }
*:hover > [data-yore-paint-parentHover~="underline"] { text-decoration:underline !important; }
*:hover > [data-yore-paint-parentHover~="underlineColor"] { text-decoration-color:var(--yore-parentHover-underlineColor) !important; }
[data-yore-paint-pressed~="underlineColor"]:active:not(:disabled) { text-decoration-color:var(--yore-pressed-underlineColor) !important; }
[data-yore-paint-selected~="underlineColor"]:is([aria-selected="true"],[aria-pressed="true"]):is([aria-selected="true"],[aria-pressed="true"]) { text-decoration-color:var(--yore-selected-underlineColor) !important; }
[data-yore-paint-focus~="underlineColor"]:focus { text-decoration-color:var(--yore-focus-underlineColor) !important; }
[data-yore-paint-focusWithin~="underlineColor"]:focus-within { text-decoration-color:var(--yore-focusWithin-underlineColor) !important; }
`;

let retainedStyleSheet: CSSStyleSheet | null = null;
function rendererStyleSheet(): CSSStyleSheet {
  if (!retainedStyleSheet) {
    retainedStyleSheet = new CSSStyleSheet();
    retainedStyleSheet.replaceSync(RETAINED_CSS);
  }
  return retainedStyleSheet;
}

function applySurfaceStyles(attachment: Attachment): void {
  const root = attachment.contentRoot;
  if (attachment.kind !== "surface") return;
  if (!root) {
    return;
  }

  const rendererSheet = rendererStyleSheet();
  const sheets = layeredBaseSheets();
  root.adoptedStyleSheets = [
    ...sheets,
    ...(!sheets.includes(rendererSheet) ? [rendererSheet] : []),
  ];
}

function applyWindowBodyStyles(attachment: Attachment): void {
  const root = attachment.contentRoot;
  if (attachment.kind !== "window-body" || !root) return;
  const sheets = layeredBaseSheets();
  root.adoptedStyleSheets = [...sheets];
}

function isWebViewMessage(value: unknown): value is WebViewMessage {
  if (
    value === undefined ||
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  )
    return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (value instanceof ArrayBuffer) return true;
  if (Array.isArray(value)) return value.every(isWebViewMessage);
  if (typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  return Object.values(value).every(isWebViewMessage);
}

let retainedGlyphProvider: ((element: HTMLElement, spec: GlyphSpec | null) => void) | null =
  paintGlyph;

export function setWidgetGlyphProvider(
  provider: (element: HTMLElement, spec: GlyphSpec | null) => void,
): void {
  retainedGlyphProvider = provider;
  for (const tree of mountedTrees) {
    for (const attachment of tree.attachments.values()) {
      if (attachment.kind !== "glyph" || !attachment.element.classList.contains("yore-glyph"))
        continue;
      attachment.element.replaceChildren();
      provider(attachment.element, attachment.glyphSpec);
    }
  }
}

// Native identity remains private, including lookups across separate mounted
// roots. Semantic IDs are stable even when native control IDs change.
const realizedWidgetIds = new WeakMap<Element, WidgetId>();

class DomTree {
  readonly attachments = new Map<WidgetId, Attachment>();
  readonly elements = new WeakMap<Element, WidgetId>();
  readonly surfaceRoots = new Set<ShadowRoot>();
  readonly listeners: Array<() => void> = [];
  routingDisposers: Array<() => void> | null = null;
  readonly drags = new Map<number, DragTrack>();
  readonly genericPointerCaptures = new Map<number, { readonly attachment: Attachment }>();
  readonly suppressedClicks = new Set<WidgetId>();
  readonly nativeButtonPointers = new Map<
    number,
    { attachment: Attachment; operation: number; ready: boolean }
  >();
  readonly nativeCheckPointers = new Map<
    number,
    { attachment: Attachment; operation: number; ready: boolean }
  >();
  readonly resizeObserver: ResizeObserver;
  portalRoot: HTMLElement | null = null;
  reducedMotion = false;
  checkProjectionRevision = 0;
  checkProjectionIssuedRevision = 0;
  stopped = false;

  /** Widgets adopted by another tree, keyed to the tree that took them. Their
   *  native listeners were bound here and still report to this tree, which
   *  forwards those events to the widget's current tree. */
  readonly forwarded = new Map<WidgetId, DomTree>();
  readonly events: WidgetEventSink;

  constructor(
    readonly rootId: WidgetId,
    readonly target: EventRouteRoot,
    sink: WidgetEventSink,
    readonly inputs: WidgetHostInputSink,
    readonly keyboardDelivery: RendererInputConfig["keyboardDelivery"],
    readonly styleElement: HTMLStyleElement,
    readonly inputBoundary?: EventRouteRoot,
    readonly loadCanvasKit?: CanvasKitLoader,
  ) {
    this.events = (event) => {
      const to = "id" in event ? this.forwarded.get(event.id) : undefined;
      if (!to) return sink(event);
      return to.stopped ? { type: "ignored" } : to.events(event);
    };
    this.resizeObserver = new ResizeObserver((entries) => {
      if (this.stopped) return;
      for (const entry of entries) {
        const id = this.elements.get(entry.target);
        if (id === undefined) continue;
        const attachment = this.attachments.get(id);
        if (!attachment?.interactions.resize) continue;
        const size = observedBoxSize(entry, attachment.element);
        this.events({
          type: "resize",
          id,
          width: size.width,
          height: size.height,
        });
      }
    });
  }

  whenReady(id: WidgetId): Promise<void> {
    const attachment = this.attachments.get(id);
    if (!attachment) return Promise.reject(new Error(`widget ${id} is not realized`));
    return attachment.canvasSurface?.whenReady() ?? Promise.resolve();
  }
}

const mountedTrees = new Set<DomTree>();

// ── Cross-tree adoption ─────────────────────────────────────────────────────
//
// Every application window is its own tree. When a widget moves from one
// window to another (a dock panel floating out into a tool window and back),
// the kernel releases it from the old tree with `preserve` and the new tree
// realizes it. Building fresh elements there would lose everything the DOM
// alone holds — scroll offsets, focus, a caret, a half-typed field, canvas
// pixels. Instead the new tree ADOPTS the live subtree: the attachments move
// across and the element is re-parented with `moveBefore` while both ends are
// connected, so that state survives. A preserved subtree nobody adopts by the
// next microtask is forgotten as before.

/** Released-with-`preserve` subtrees awaiting adoption, keyed to their tree. */
const preservedSubtrees = new Map<WidgetId, DomTree>();

function subtreeOf(tree: DomTree, id: WidgetId, out: Attachment[] = []): Attachment[] {
  const attachment = tree.attachments.get(id);
  if (!attachment) return out;
  out.push(attachment);
  for (const child of attachment.children) subtreeOf(tree, child, out);
  return out;
}

/** The other live tree still holding `id`, if its subtree can move. Window
 *  frames and bodies never move between trees. */
function adoptionSource(tree: DomTree, id: WidgetId): DomTree | null {
  const candidates = [preservedSubtrees.get(id), ...mountedTrees];
  for (const other of candidates) {
    if (!other || other === tree || other.stopped) continue;
    const attachment = other.attachments.get(id);
    if (!attachment) continue;
    if (other.rootId === id || attachment.windowFrame || attachment.kind === "window-body")
      return null;
    return other;
  }
  return null;
}

/** Move `id`'s attachment subtree from `from` into `tree`. The elements stay
 *  where they are until the caller places the root. */
function adoptSubtree(tree: DomTree, from: DomTree, id: WidgetId): Attachment {
  const moved = subtreeOf(from, id);
  const root = moved[0]!;
  if (root.parent !== null) {
    const oldParent = from.attachments.get(root.parent);
    if (oldParent) oldParent.children = oldParent.children.filter((child) => child !== id);
    root.parent = null;
  }
  for (const attachment of moved) {
    const element = attachment.element;
    for (const [pointerId, record] of from.genericPointerCaptures) {
      if (record.attachment !== attachment) continue;
      from.genericPointerCaptures.delete(pointerId);
      if (element.hasPointerCapture(pointerId)) element.releasePointerCapture(pointerId);
    }
    for (const [pointerId, track] of from.drags)
      if (track.attachment === attachment) from.drags.delete(pointerId);
    for (const [pointerId, pending] of from.nativeButtonPointers)
      if (pending.attachment === attachment) from.nativeButtonPointers.delete(pointerId);
    for (const [pointerId, pending] of from.nativeCheckPointers)
      if (pending.attachment === attachment) from.nativeCheckPointers.delete(pointerId);
    from.suppressedClicks.delete(attachment.id);
    if (attachment.interactions.resize) {
      from.resizeObserver.unobserve(element);
      tree.resizeObserver.observe(element);
    }
    if (attachment.contentRoot && from.surfaceRoots.delete(attachment.contentRoot))
      tree.surfaceRoots.add(attachment.contentRoot);
    from.attachments.delete(attachment.id);
    from.elements.delete(element);
    if (attachment.windowContent) from.elements.delete(attachment.windowContent);
    tree.attachments.set(attachment.id, attachment);
    tree.elements.set(element, attachment.id);
    if (attachment.windowContent) tree.elements.set(attachment.windowContent, attachment.id);
    // Listeners bound in `from` keep reporting there; send them on.
    from.forwarded.set(attachment.id, tree);
    tree.forwarded.delete(attachment.id);
  }
  if (preservedSubtrees.get(id) === from) preservedSubtrees.delete(id);
  return root;
}

/** Hold a subtree released with `preserve` for one microtask, in case another
 *  tree adopts it; forget it after that. */
function preserveSubtree(tree: DomTree, id: WidgetId): void {
  const attachment = tree.attachments.get(id);
  if (!attachment || attachment.windowFrame || attachment.kind === "window-body") {
    forget(tree, id, true);
    return;
  }
  if (attachment.parent !== null) {
    const parent = tree.attachments.get(attachment.parent);
    if (parent) parent.children = parent.children.filter((child) => child !== id);
    attachment.parent = null;
  }
  preservedSubtrees.set(id, tree);
  queueMicrotask(() => {
    if (preservedSubtrees.get(id) !== tree) return;
    preservedSubtrees.delete(id);
    if (!tree.stopped) forget(tree, id, true);
  });
}

function nativeCheckObservations(tree: DomTree, source: Attachment): CheckObservation[] {
  const input = nativeControl(source);
  if (!(input instanceof HTMLInputElement)) return [];
  if (source.kind !== "radio" || !input.name) return [{ id: source.id, checked: input.checked }];
  const owner = input.getRootNode();
  const observations: CheckObservation[] = [];
  for (const mounted of mountedTrees) {
    if (mounted.stopped || mounted.inputs.groupNamespace !== tree.inputs.groupNamespace) continue;
    for (const candidate of mounted.attachments.values()) {
      if (candidate.kind !== "radio") continue;
      const peer = nativeControl(candidate);
      if (
        peer instanceof HTMLInputElement &&
        peer.name === input.name &&
        peer.form === input.form &&
        peer.getRootNode() === owner
      )
        observations.push({ id: candidate.id, checked: peer.checked });
    }
  }
  return observations;
}

function applyNativeCheckEffect(tree: DomTree, effect: CheckControlEffect): void {
  if (effect.type === "none") return;
  if (tree.stopped || tree.checkProjectionRevision !== effect.revision) return;
  const groupNamespace = tree.inputs.groupNamespace;
  for (const value of effect.values) {
    let currentTree: DomTree | undefined;
    let current: Attachment | undefined;
    for (const mounted of mountedTrees) {
      if (
        mounted.stopped ||
        mounted.checkProjectionRevision !== effect.revision ||
        mounted.inputs.groupNamespace !== groupNamespace ||
        !mounted.attachments.has(value.id)
      )
        continue;
      currentTree = mounted;
      current = mounted.attachments.get(value.id);
      break;
    }
    if (!current || (current.kind !== "checkbox" && current.kind !== "radio")) continue;
    if (!currentTree || currentTree.attachments.get(value.id) !== current) continue;
    const input = nativeControl(current);
    if (!(input instanceof HTMLInputElement)) continue;
    input.checked = value.checked;
    input.setAttribute("aria-checked", String(value.checked));
    current.reportedChecked = value.checked;
  }
}

function applyNativeCheckResult(tree: DomTree, event: Event, result: CheckControlResult): void {
  applyNativeCheckEffect(tree, result.effect);
  if (result.nativeDefault === "suppress") event.preventDefault();
  respond(event, result.response);
}

function settleNativeCheck(
  tree: DomTree,
  current: Attachment,
  operation: number,
  notification: "change" | "none",
  event?: Event,
): void {
  const pending = current.nativeCheckSettlement;
  const inputs = tree.inputs;
  if (!pending || pending.operation !== operation) return;
  if (pending.timer !== null) clearTimeout(pending.timer);
  current.nativeCheckSettlement = undefined;
  const result = inputs.check({
    type: "check-native-settlement",
    id: current.id,
    operation,
    observed: nativeCheckObservations(tree, current),
    notification,
  });
  if (event) applyNativeCheckResult(tree, event, result);
  else applyNativeCheckEffect(tree, result.effect);
}

function restoreReportedNativeChecks(tree: DomTree, source: Attachment): void {
  const sourceInput = nativeControl(source);
  if (!(sourceInput instanceof HTMLInputElement)) return;
  const candidates =
    source.kind === "radio" && sourceInput.name
      ? [...mountedTrees].flatMap((mounted) =>
          mounted.stopped || mounted.inputs.groupNamespace !== tree.inputs.groupNamespace
            ? []
            : [...mounted.attachments.values()],
        )
      : [source];
  for (const current of candidates) {
    if (current.kind !== source.kind || current.reportedChecked === undefined) continue;
    const input = nativeControl(current);
    if (!(input instanceof HTMLInputElement)) continue;
    if (
      source.kind === "radio" &&
      (input.name !== sourceInput.name ||
        input.form !== sourceInput.form ||
        input.getRootNode() !== sourceInput.getRootNode())
    )
      continue;
    input.checked = current.reportedChecked;
    input.setAttribute("aria-checked", String(current.reportedChecked));
  }
}

type NativeSliderOperation =
  NonNullable<Attachment["nativeSliderOperations"]> extends Map<number, infer T> ? T : never;

function clearNativeSliderOperation(current: Attachment, operation: number): void {
  const pending = current.nativeSliderOperations?.get(operation);
  if (pending?.timer !== null && pending?.timer !== undefined) clearTimeout(pending.timer);
  current.nativeSliderOperations?.delete(operation);
  if (
    pending?.pointerId !== undefined &&
    current.nativeSliderPointers?.get(pending.pointerId) === operation
  )
    current.nativeSliderPointers.delete(pending.pointerId);
  if (current.nativeSliderKeyDefault === operation) current.nativeSliderKeyDefault = undefined;
  if (current.nativeSliderLastInput === operation) current.nativeSliderLastInput = undefined;
}

function applyNativeSliderResult(
  tree: DomTree,
  current: Attachment,
  event: Event | undefined,
  result: SliderControlResult,
): void {
  for (const effect of result.effects) {
    if (effect.type !== "restore-native-value")
      throw new Error("native DOM Slider cannot execute logical capture effects");
    if (
      tree.stopped ||
      tree.attachments.get(current.id) !== current ||
      current.sliderProjection?.acceptedRevision !== effect.revision
    )
      continue;
    const control = nativeControl(current);
    if (control instanceof HTMLInputElement && control.value !== effect.value)
      control.value = effect.value;
  }
  if (!event) return;
  if (result.nativeDefault === "suppress") event.preventDefault();
  respond(event, result.response);
}

function settleNativeSlider(
  tree: DomTree,
  current: Attachment,
  operation: number,
  notification: "change" | "none",
  event?: Event,
): void {
  const pending = current.nativeSliderOperations?.get(operation);
  if (!pending || tree.stopped || tree.attachments.get(current.id) !== current) return;
  const control = nativeControl(current);
  if (!(control instanceof HTMLInputElement) || control.type !== "range") return;
  clearNativeSliderOperation(current, operation);
  const result = tree.inputs.slider({
    type: "slider-native-change",
    id: current.id,
    operation,
    observedValue: control.value,
    notification,
  });
  applyNativeSliderResult(tree, current, event, result);
}

function scheduleNativeSliderNone(
  tree: DomTree,
  current: Attachment,
  pending: NativeSliderOperation,
): void {
  if (pending.timer !== null) clearTimeout(pending.timer);
  pending.timer = window.setTimeout(() => {
    pending.timer = null;
    settleNativeSlider(tree, current, pending.operation, "none");
  }, 0);
}

function currentNativeSliderOperation(
  tree: DomTree,
  current: Attachment,
  preferLastInput = false,
): NativeSliderOperation {
  const operations = (current.nativeSliderOperations ??= new Map());
  const last = current.nativeSliderLastInput;
  if (preferLastInput && last !== undefined) {
    const pending = operations.get(last);
    if (pending) return pending;
  }
  const key = current.nativeSliderKeyDefault;
  if (key !== undefined) {
    const pending = operations.get(key);
    if (pending) return pending;
  }
  for (const operation of current.nativeSliderPointers?.values() ?? []) {
    const pending = operations.get(operation);
    if (pending) return pending;
  }
  if (!preferLastInput && last !== undefined) {
    const pending = operations.get(last);
    if (pending) return pending;
  }
  const operation = tree.inputs.beginSliderOperation(current.id, "assistive");
  const pending: NativeSliderOperation = {
    operation,
    cause: "assistive",
    phase: "active",
    inputSeen: false,
    timer: null,
  };
  operations.set(operation, pending);
  return pending;
}

function nativeSliderInput(tree: DomTree, current: Attachment, event: Event): void {
  const control = nativeControl(current);
  if (!(control instanceof HTMLInputElement) || control.type !== "range") return;
  const pending = currentNativeSliderOperation(tree, current);
  pending.inputSeen = true;
  current.nativeSliderLastInput = pending.operation;
  try {
    const result = tree.inputs.slider({
      type: "slider-native-input",
      id: current.id,
      operation: pending.operation,
      cause: pending.cause,
      observedValue: control.value,
    });
    applyNativeSliderResult(tree, current, event, result);
  } catch (error) {
    pending.phase = "failed";
    if (pending.cause !== "pointer") scheduleNativeSliderNone(tree, current, pending);
    throw error;
  }
}

/** Resolve a mounted semantic Window at the DOM policy boundary. */
function applicationWindowElement(id: WidgetId): HTMLElement | null {
  for (const tree of mountedTrees) {
    const attachment = tree.attachments.get(id);
    if (attachment?.windowFrame) return attachment.element;
  }
  return null;
}

export function applicationWindowHandle(id: WidgetId): WindowHandle | null {
  const element = applicationWindowElement(id);
  return element ? windowHandle(element) : null;
}

function ensurePortalRoot(tree: DomTree): HTMLElement {
  if (tree.portalRoot) return tree.portalRoot;
  const root = document.createElement("div");
  root.dataset.yoreRetainedPortal = "";
  root.style.position = "fixed";
  root.style.inset = "0";
  root.style.zIndex = String(Z_LAYERS.menu);
  root.style.pointerEvents = "none";
  projectProgressMotion(root, tree.reducedMotion);
  const style = document.createElement("style");
  style.textContent = tree.styleElement.textContent;
  root.append(style);
  document.body.append(root);
  tree.portalRoot = root;
  installEventRouting(tree, root, false);
  return root;
}

function projectProgressMotion(root: HTMLElement, reducedMotion: boolean): void {
  root.style.setProperty(
    "--yore-progress-animation",
    reducedMotion
      ? "none"
      : `yore-retained-progress-march ${PROGRESS_INDETERMINATE_RECIPE.periodMs}ms linear infinite`,
  );
}

function elementFor(
  kind: WidgetKind,
  compoundCheckControl = false,
  content: ContentState = {},
): HTMLElement {
  switch (kind) {
    case "window-close":
    case "window-minimize":
    case "window-maximize":
    case "window-collapse":
    case "window-resize":
    case "window-titlebar":
    case "window-title":
    case "window-title-label":
      return document.createElement("div");
    case "button":
      return document.createElement("button");
    case "text-field": {
      const input = document.createElement("input");
      input.type = "text";
      return input;
    }
    case "text-area":
      return document.createElement("textarea");
    case "checkbox": {
      if (!compoundCheckControl) {
        const input = document.createElement("input");
        input.type = "checkbox";
        return input;
      }
      const label = document.createElement("label");
      const input = document.createElement("input");
      input.type = "checkbox";
      label.append(input, document.createElement("span"));
      return label;
    }
    case "radio": {
      if (!compoundCheckControl) {
        const input = document.createElement("input");
        input.type = "radio";
        return input;
      }
      const label = document.createElement("label");
      const input = document.createElement("input");
      input.type = "radio";
      label.append(input, document.createElement("span"));
      return label;
    }
    case "slider": {
      const input = document.createElement("input");
      input.type = "range";
      return input;
    }
    case "select":
      return document.createElement("select");
    case "option":
      return document.createElement("option");
    case "option-group":
      return document.createElement("optgroup");
    case "progress":
      return document.createElement("progress");
    case "fieldset":
      return document.createElement("fieldset");
    case "form":
      return document.createElement("form");
    case "legend":
      return document.createElement("legend");
    case "field-label":
      return document.createElement("label");
    case "data-table":
      return document.createElement("table");
    case "table-head":
      return document.createElement("thead");
    case "table-body":
      return document.createElement("tbody");
    case "table-row":
      return document.createElement("tr");
    case "table-header-cell":
      return document.createElement("th");
    case "table-cell":
      return document.createElement("td");
    case "image":
      return document.createElement("img");
    case "link": {
      const link = document.createElement("a");
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      return link;
    }
    case "separator":
      return document.createElement("hr");
    case "canvas":
      return document.createElement("canvas");
    case "engine-surface":
    case "terminal-surface":
    case "flash-console":
    case "pdf-pages":
    case "pdf-thumbnails":
    case "wasm4-console":
    case "vector-canvas":
      return document.createElement("div");
    case "media-player":
      return document.createElement(content.mediaType === "audio" ? "audio" : "video");
    case "web-view":
      return document.createElement("iframe");
    case "html-document":
      return document.createElement("div");
    case "rich-text-editor":
    case "code-editor":
      return document.createElement("div");
    case "label":
    case "icon-grid-label":
    case "desktop-icon-label":
    case "selection-marquee":
    case "assistant-character":
      return document.createElement("div");
    case "text-run":
    case "text":
    case "icon":
    case "badge":
    case "glyph":
      return document.createElement("span");
    case "code-block":
      return document.createElement("pre");
    case "paragraph":
      return document.createElement("p");
    case "article":
      return document.createElement("article");
    case "list":
      return document.createElement("ul");
    case "application-window":
      return document.createElement("section");
    case "window-body":
      return document.createElement("div");
    case "screensaver-backdrop":
    case "preview-stamp":
    case "dialog":
    case "sheet":
      return document.createElement("section");
    case "surface":
      return document.createElement("div");
    default:
      return document.createElement("div");
  }
}

export function windowControlTag(
  kind: Extract<
    WindowFrameHostKind,
    "window-close" | "window-minimize" | "window-maximize" | "window-collapse"
  >,
): string {
  return windowFrameHostClass(kind);
}

export function windowFrameTag(kind: WindowFrameHostKind): string {
  return windowFrameHostClass(kind);
}

function length(value: Length): string {
  switch (value.unit) {
    case "px":
      return `${value.value}px`;
    case "em":
      return `${value.value}em`;
    case "character":
      return `${value.value}ch`;
    case "percent":
      return `${value.value}%`;
    case "viewport-width":
      return `${value.value}vw`;
    case "viewport-height":
      return `${value.value}vh`;
    case "fraction":
      return `${value.value}fr`;
    case "calculation":
      return `calc(${length(value.left)} ${value.operator === "add" ? "+" : "-"} ${length(value.right)})`;
    case "environment":
      return `env(${value.name})`;
    case "none":
      return "none";
    case "fill":
      return "100%";
    case "content":
      return "fit-content";
    case "max-content":
      return "max-content";
    case "auto":
      return "auto";
  }
}

function insets(value: Insets): string {
  return `${value.top}px ${value.right}px ${value.bottom}px ${value.left}px`;
}

function rgbColor(value: RgbColor): string {
  const [red, green, blue] = value.rgb;
  return `rgb(${red} ${green} ${blue} / ${value.opacity})`;
}

/** A color the 2D canvas API can parse — never a `var(...)` expression.
 *
 * Theme tokens are read off the canvas's computed style. A canvas that is
 * detached or sits in a `display: none` subtree computes EMPTY custom
 * properties, and under permanent hosts such a canvas can still get a `paint`
 * (a window closing, a minimized window). The old fallback returned the raw
 * `rgb(var(--c-accent) / 0.1)`: `fillStyle` ignores an unparseable string, but
 * `CanvasGradient.addColorStop` THROWS on one, which blue-screened the desktop
 * (seen closing Chopper, whose scene uses accent gradients). Fall back to the
 * document root's tokens, and to transparent rather than to a string the
 * canvas cannot parse. */
function resolvedCanvasColor(element: HTMLCanvasElement, value: ThemeColor): string {
  if ("rgb" in value) return rgbColor(value);
  if ("light" in value)
    return resolvedCanvasColor(element, schemeAt(element) === "dark" ? value.dark : value.light);
  const styles = getComputedStyle(element);
  const token = (name: string): string =>
    styles.getPropertyValue(name).trim() ||
    getComputedStyle(element.ownerDocument.documentElement).getPropertyValue(name).trim();
  if ("opacity" in value) {
    const channels = token(themeChannelVar(value.token));
    return channels ? `rgb(${channels} / ${value.opacity})` : "transparent";
  }
  if ("token" in value) {
    if (value.token === "inherit") return styles.color || "transparent";
    return token(`--bg-${value.token}`) || "transparent";
  }
  const probe = element.ownerDocument.createElement("span");
  probe.style.color = color(value);
  element.ownerDocument.body.appendChild(probe);
  const resolved = getComputedStyle(probe).color;
  probe.remove();
  return resolved;
}

const CANVAS_DITHER = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
] as const;
const canvasDitherCache = new Map<string, CanvasPattern>();
type Canvas2dContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
const offscreenCanvases = new WeakMap<
  HTMLCanvasElement,
  { canvas: OffscreenCanvas; context: OffscreenCanvasRenderingContext2D }
>();

function canvasDither(
  context: Canvas2dContext,
  foreground: ThemeColor,
  density: number,
  surface: ThemeColor,
  resolveColor: (value: ThemeColor) => string,
): CanvasPattern | null {
  const coverage = Math.max(0, Math.min(1, density));
  const key = `${resolveColor(foreground)}|${coverage}|${resolveColor(surface)}`;
  const cached = canvasDitherCache.get(key);
  if (cached) return cached;
  const tile = document.createElement("canvas");
  tile.width = 4;
  tile.height = 4;
  const tileContext = tile.getContext("2d");
  if (!tileContext) return null;
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) {
      tileContext.fillStyle =
        CANVAS_DITHER[y][x] / 16 < coverage ? resolveColor(foreground) : resolveColor(surface);
      tileContext.fillRect(x, y, 1, 1);
    }
  }
  const pattern = context.createPattern(tile, "repeat");
  if (pattern) canvasDitherCache.set(key, pattern);
  return pattern;
}

function canvasFont(family: "ui" | "mono" | "display" | undefined): string {
  return coreFontStackNames(family ?? "ui");
}

const hostedScenes = new WeakMap<HTMLCanvasElement, CanvasSceneState | undefined>();

function observedBoxSize(
  entry: ResizeObserverEntry,
  element: HTMLElement,
): { width: number; height: number } {
  const box = entry.borderBoxSize?.[0];
  if (box && box.inlineSize > 0 && box.blockSize > 0)
    return { width: box.inlineSize, height: box.blockSize };
  if (entry.contentRect.width > 0 && entry.contentRect.height > 0)
    return { width: entry.contentRect.width, height: entry.contentRect.height };
  return {
    width: element.clientWidth || element.getBoundingClientRect().width,
    height: element.clientHeight || element.getBoundingClientRect().height,
  };
}

function adoptHostedSceneCanvas(element: HTMLCanvasElement): boolean {
  if (!hostsEnabled()) return false;
  if (!element.hasAttribute("layoutsubtree")) {
    element.setAttribute("layoutsubtree", "");
    (element as HTMLCanvasElement & { onpaint: (() => void) | null }).onpaint = () => {
      const scene = hostedScenes.get(element);
      paintCanvasScene(element, scene);
    };
  }
  return true;
}

function drawCanvas(
  element: HTMLCanvasElement,
  scene: CanvasSceneState | undefined,
  syncCssSize = false,
): void {
  hostedScenes.set(element, scene);
  // App scenes (not the desktop #grid) live inside yore-win-host. A nested
  // layoutsubtree canvas paints in `onpaint` so the parent host can composite
  // its bitmap; 2d writes alone stay invisible under permanent hosts.
  const hosted = Boolean(scene && !syncCssSize && adoptHostedSceneCanvas(element));
  prepareCanvasSurface(element, scene, syncCssSize);
  paintCanvasScene(element, scene);
  if (hosted) {
    (element as HTMLCanvasElement & { requestPaint?: () => void }).requestPaint?.();
  }
  invalidateHostedDescendant(element);
}

function prepareCanvasSurface(
  element: HTMLCanvasElement,
  scene: CanvasSceneState | undefined,
  syncCssSize: boolean,
): { width: number; height: number; scale: number } | null {
  if (!scene) return null;
  const width = Math.max(1, Math.floor(scene.width));
  const height = Math.max(1, Math.floor(scene.height));
  const scale = scene.resolution === "device" ? Math.max(1, globalThis.devicePixelRatio || 1) : 1;
  const backingWidth = Math.max(1, Math.round(width * scale));
  const backingHeight = Math.max(1, Math.round(height * scale));
  if (element.width !== backingWidth) element.width = backingWidth;
  if (element.height !== backingHeight) element.height = backingHeight;
  element.style.display = "block";
  // Shell canvases own their CSS viewport. App Canvas widgets already have
  // layout (grow / explicit width) — stamping scene CSS here locks the
  // default 300×150 backing over flex stretch, so a sunburst cannot fill its
  // pane.
  if (syncCssSize) {
    element.style.width = `${width}px`;
    element.style.height = `${height}px`;
  }
  element.style.imageRendering = scene.pixelated ? "pixelated" : "auto";
  return { width, height, scale };
}

function paintCanvasScene(element: HTMLCanvasElement, scene: CanvasSceneState | undefined): void {
  const visibleContext = element.getContext("2d");
  if (!visibleContext) return;
  if (!scene) {
    visibleContext.setTransform(1, 0, 0, 1, 0, 0);
    visibleContext.clearRect(0, 0, element.width, element.height);
    return;
  }
  const prepared = prepareCanvasSurface(element, scene, false);
  if (!prepared) return;
  const { width, height, scale } = prepared;
  const backingWidth = Math.max(1, Math.round(width * scale));
  const backingHeight = Math.max(1, Math.round(height * scale));
  let context: Canvas2dContext = visibleContext;
  let offscreen: OffscreenCanvas | null = null;
  // Permanent window hosts snapshot the live canvas bitmap. Offscreen blits
  // are invisible to drawElementImage, so hosted scenes paint in-place.
  if (!hostsEnabled() && typeof OffscreenCanvas !== "undefined") {
    let surface = offscreenCanvases.get(element);
    if (!surface) {
      const canvas = new OffscreenCanvas(backingWidth, backingHeight);
      const surfaceContext = canvas.getContext("2d");
      if (surfaceContext) {
        surface = { canvas, context: surfaceContext };
        offscreenCanvases.set(element, surface);
      }
    }
    if (surface) {
      if (surface.canvas.width !== backingWidth) surface.canvas.width = backingWidth;
      if (surface.canvas.height !== backingHeight) surface.canvas.height = backingHeight;
      context = surface.context;
      offscreen = surface.canvas;
    }
  }
  context.setTransform(scale, 0, 0, scale, 0, 0);
  context.clearRect(0, 0, width, height);
  const colorCache = new Map<ThemeColor, string>();
  const resolveColor = (value: ThemeColor) => {
    const cached = colorCache.get(value);
    if (cached) return cached;
    const resolved = resolvedCanvasColor(element, value);
    colorCache.set(value, resolved);
    return resolved;
  };
  for (const primitive of scene.primitives) {
    drawCanvasPrimitive(context, primitive, resolveColor, (value) =>
      resolveCanvasFill(context, value, resolveColor),
    );
  }
  if (offscreen) {
    visibleContext.setTransform(1, 0, 0, 1, 0, 0);
    visibleContext.clearRect(0, 0, backingWidth, backingHeight);
    visibleContext.drawImage(offscreen, 0, 0);
  }
}

/** Render a semantic scene into the shell's background canvas. The canvas node
 * is resolved inside the DOM renderer; callers submit only scene values. */
export function renderCanvasScene(targetId: string, scene: CanvasSceneState): void {
  const element = document.getElementById(targetId);
  // Shell canvases use the scene's dimensions as their viewport-sized layout
  // contract. App Canvas widgets keep the default path above, where explicit
  // widget layout remains authoritative instead of being overwritten here.
  if (element instanceof HTMLCanvasElement) drawCanvas(element, scene, true);
}

/** Measure semantic canvas text for shell animations that need collision or
 * layout geometry before submitting their scene. */
export function measureCanvasText(targetId: string, text: string, size: number): number {
  const element = document.getElementById(targetId);
  if (!(element instanceof HTMLCanvasElement)) return text.length * size * 0.6;
  const context = element.getContext("2d");
  if (!context) return text.length * size * 0.6;
  context.font = `${size}px system-ui, sans-serif`;
  return context.measureText(text).width;
}

function drawCanvasPrimitive(
  context: Canvas2dContext,
  primitive: CanvasPrimitive,
  resolveColor: (value: ThemeColor) => string,
  resolveFill: (value: CanvasFill) => string | CanvasGradient,
): void {
  context.save();
  if ("shadow" in primitive && primitive.shadow) {
    context.shadowColor = resolveColor(primitive.shadow.color);
    context.shadowBlur = primitive.shadow.blur;
    context.shadowOffsetX = primitive.shadow.offset?.[0] ?? 0;
    context.shadowOffsetY = primitive.shadow.offset?.[1] ?? 0;
  }
  drawCanvasPrimitiveBody(context, primitive, resolveColor, resolveFill);
  context.restore();
}

function drawCanvasPrimitiveBody(
  context: Canvas2dContext,
  primitive: CanvasPrimitive,
  resolveColor: (value: ThemeColor) => string,
  resolveFill: (value: CanvasFill) => string | CanvasGradient,
): void {
  if (primitive.type === "group") {
    context.save();
    if (primitive.opacity !== undefined) context.globalAlpha *= primitive.opacity;
    if (primitive.transform?.translate) context.translate(...primitive.transform.translate);
    if (primitive.transform?.scale) context.scale(...primitive.transform.scale);
    if (primitive.transform?.rotate !== undefined) context.rotate(primitive.transform.rotate);
    if (primitive.clip) {
      context.beginPath();
      context.rect(...primitive.clip.origin, ...primitive.clip.size);
      context.clip();
    }
    for (const child of primitive.children)
      drawCanvasPrimitive(context, child, resolveColor, resolveFill);
    context.restore();
    return;
  }
  if (primitive.type === "image") {
    const image = new Image();
    image.src = primitive.image.src;
    context.save();
    if (primitive.opacity !== undefined) context.globalAlpha = primitive.opacity;
    if (primitive.pixelated !== undefined) context.imageSmoothingEnabled = !primitive.pixelated;
    if (primitive.source && primitive.size)
      context.drawImage(image, ...primitive.source, ...primitive.origin, ...primitive.size);
    else if (primitive.size) context.drawImage(image, ...primitive.origin, ...primitive.size);
    else context.drawImage(image, ...primitive.origin);
    context.restore();
    return;
  }
  if (primitive.type === "pixels") {
    context.putImageData(
      new ImageData(
        new Uint8ClampedArray(primitive.pixels.data),
        primitive.pixels.width,
        primitive.pixels.height,
      ),
      ...primitive.origin,
    );
    return;
  }
  context.beginPath();
  if (primitive.type === "line") {
    context.lineCap = primitive.cap ?? "butt";
    context.lineWidth = primitive.width ?? 1;
    context.strokeStyle = resolveColor(primitive.color);
    context.moveTo(...primitive.from);
    context.lineTo(...primitive.to);
    context.stroke();
    return;
  }
  if (primitive.type === "rectangle") {
    context.fillStyle =
      primitive.dither && !("type" in primitive.fill)
        ? canvasDither(
            context,
            primitive.fill,
            primitive.dither.density,
            primitive.dither.surface,
            resolveColor,
          ) || resolveFill(primitive.fill)
        : resolveFill(primitive.fill);
    context.fillRect(...primitive.origin, ...primitive.size);
    if (primitive.stroke) {
      const strokeWidth = primitive.strokeWidth ?? 1;
      context.lineWidth = strokeWidth;
      context.strokeStyle = resolveColor(primitive.stroke);
      context.strokeRect(
        primitive.origin[0] + strokeWidth / 2,
        primitive.origin[1] + strokeWidth / 2,
        primitive.size[0],
        primitive.size[1],
      );
    }
    return;
  }
  if (primitive.type === "circle") {
    context.arc(...primitive.center, primitive.radius, 0, Math.PI * 2);
    if (primitive.fill) {
      context.fillStyle = resolveFill(primitive.fill);
      context.fill();
    }
    if (primitive.stroke) {
      context.lineWidth = primitive.strokeWidth ?? 1;
      context.strokeStyle = resolveFill(primitive.stroke);
      context.stroke();
    }
    return;
  }
  if (primitive.type === "ellipse") {
    context.ellipse(
      ...primitive.center,
      primitive.radius[0],
      primitive.radius[1],
      primitive.rotation ?? 0,
      0,
      Math.PI * 2,
    );
    if (primitive.fill) {
      context.fillStyle = resolveFill(primitive.fill);
      context.fill();
    }
    if (primitive.stroke) {
      context.lineWidth = primitive.strokeWidth ?? 1;
      context.strokeStyle = resolveFill(primitive.stroke);
      context.stroke();
    }
    return;
  }
  if (primitive.type === "sector") {
    const halfTurn = Math.PI / 2;
    context.arc(
      ...primitive.center,
      primitive.outerRadius,
      primitive.startAngle - halfTurn,
      primitive.endAngle - halfTurn,
    );
    context.arc(
      ...primitive.center,
      primitive.innerRadius,
      primitive.endAngle - halfTurn,
      primitive.startAngle - halfTurn,
      true,
    );
    context.closePath();
    context.fillStyle =
      (primitive.dither &&
        !("type" in primitive.fill) &&
        canvasDither(
          context,
          primitive.fill,
          primitive.dither.density,
          primitive.dither.surface,
          resolveColor,
        )) ||
      resolveFill(primitive.fill);
    context.globalAlpha = primitive.fillOpacity ?? 1;
    context.fill();
    context.globalAlpha = 1;
    if (primitive.stroke) {
      context.lineWidth = primitive.strokeWidth ?? 1;
      context.strokeStyle = resolveFill(primitive.stroke);
      context.stroke();
    }
    return;
  }
  if (primitive.type === "path") {
    if (primitive.cap) context.lineCap = primitive.cap;
    if (primitive.join) context.lineJoin = primitive.join;
    for (const command of primitive.commands) {
      if (command.type === "move") context.moveTo(...command.to);
      else if (command.type === "line") context.lineTo(...command.to);
      else if (command.type === "quadratic")
        context.quadraticCurveTo(...command.control, ...command.to);
      else if (command.type === "cubic")
        context.bezierCurveTo(...command.control1, ...command.control2, ...command.to);
      else if (command.type === "arc")
        context.arc(
          ...command.center,
          command.radius,
          command.startAngle,
          command.endAngle,
          command.anticlockwise,
        );
      else context.closePath();
    }
    if (primitive.fill) {
      context.fillStyle = resolveFill(primitive.fill);
      context.fill(primitive.fillRule ?? "nonzero");
    }
    if (primitive.stroke) {
      context.lineWidth = primitive.strokeWidth ?? 1;
      context.strokeStyle = resolveFill(primitive.stroke);
      context.stroke();
    }
    return;
  }
  context.font = `${primitive.weight ?? "normal"} ${primitive.size}px ${canvasFont(primitive.family)}`;
  context.textAlign = primitive.align ?? "left";
  context.textBaseline = primitive.baseline ?? "alphabetic";
  context.fillStyle = resolveColor(primitive.color);
  context.fillText(primitive.text, ...primitive.at);
}

function resolveCanvasFill(
  context: Canvas2dContext,
  value: CanvasFill,
  resolveColor: (value: ThemeColor) => string,
): string | CanvasGradient {
  if (!("type" in value)) return resolveColor(value);
  if (value.type === "linear-gradient") {
    const gradient = context.createLinearGradient(...value.from, ...value.to);
    for (const stop of value.stops) gradient.addColorStop(stop.offset, resolveColor(stop.color));
    return gradient;
  }
  if (value.type === "conic-gradient") {
    const gradient = context.createConicGradient(value.angle, ...value.center);
    for (const stop of value.stops) gradient.addColorStop(stop.offset, resolveColor(stop.color));
    return gradient;
  }
  const [radiusX, radiusY] = value.radius;
  const gradient = context.createRadialGradient(
    value.center[0],
    value.center[1],
    0,
    value.center[0],
    value.center[1],
    Math.max(radiusX, radiusY),
  );
  for (const stop of value.stops) gradient.addColorStop(stop.offset, resolveColor(stop.color));
  return gradient;
}

function linearGradient(value: PaintState["linearGradient"]): string | undefined {
  if (!value || value.stops.length < 2) return undefined;
  const stops = value.stops
    .map((stop) => `${color(stop.color)}${stop.position === undefined ? "" : ` ${stop.position}%`}`)
    .join(", ");
  return `linear-gradient(${value.angleDegrees}deg, ${stops})`;
}

function repeatingLinearGradient(value: PaintState["repeatingLinearGradient"]): string | undefined {
  if (!value || value.stops.length < 2) return undefined;
  const stops = value.stops
    .map(
      (stop) =>
        `${color(stop.color)}${stop.position === undefined ? "" : ` ${length(stop.position)}`}`,
    )
    .join(", ");
  return `repeating-linear-gradient(${value.angleDegrees}deg, ${stops})`;
}

function radialGradient(value: PaintState["radialGradient"]): string | undefined {
  if (!value || value.stops.length < 2) return undefined;
  const stops = value.stops
    .map((stop) => `${color(stop.color)}${stop.position === undefined ? "" : ` ${stop.position}%`}`)
    .join(", ");
  return `radial-gradient(${value.shape} at ${value.center[0]}% ${value.center[1]}%, ${stops})`;
}

function setStyle(style: CSSStyleDeclaration, name: string, value: string | undefined): void {
  if (value === undefined) style.removeProperty(name);
  else style.setProperty(name, value);
}

function px(value: number | undefined): string | undefined {
  return value === undefined ? undefined : `${value}px`;
}

function borderRadius(value: PaintState["radius"]): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "number") return `${value}px`;
  return `${value.topLeft}px ${value.topRight}px ${value.bottomRight}px ${value.bottomLeft}px`;
}

function transform(value: PaintState["transform"]): string | undefined {
  if (!value) return undefined;
  const parts: string[] = [];
  if (value.translateX !== undefined || value.translateY !== undefined)
    parts.push(
      `translate(${typeof value.translateX === "number" ? `${value.translateX}px` : value.translateX ? length(value.translateX) : "0px"}, ${typeof value.translateY === "number" ? `${value.translateY}px` : value.translateY ? length(value.translateY) : "0px"})`,
    );
  if (value.scaleX !== undefined || value.scaleY !== undefined)
    parts.push(`scale(${value.scaleX ?? 1}, ${value.scaleY ?? value.scaleX ?? 1})`);
  if (value.rotateDegrees !== undefined) parts.push(`rotate(${value.rotateDegrees}deg)`);
  if (value.rotateYDegrees !== undefined) parts.push(`rotateY(${value.rotateYDegrees}deg)`);
  return parts.join(" ") || undefined;
}

function setAttribute(element: HTMLElement, name: string, value: string | undefined): void {
  if (value === undefined) element.removeAttribute(name);
  else element.setAttribute(name, value);
}

function textControl(element: HTMLElement): HTMLInputElement | HTMLTextAreaElement | null {
  return element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement
    ? element
    : null;
}

function semanticsControl(attachment: Attachment): HTMLElement {
  return attachment.codeEditor?.semanticsElement ?? nativeControl(attachment);
}

function nativeControl(attachment: Attachment): HTMLElement {
  return attachment.controlElement ?? attachment.element;
}

/** The deepest focused element, when it lies inside this attachment (through
 *  any shadow roots a capability created) — i.e. whether a forwarded focus
 *  request actually landed in the capability's native peer. */
/** A capability peer that is not the deep active element yet is still in
 *  flight (CodeMirror focuses after its lazy mount). Rejecting that request
 *  lets Tab leave the window before the peer lands. */
export function capabilityFocusRequestResult(landed: boolean): HostFocusRequestResult {
  return landed ? "confirmed" : "pending";
}

function focusedWithin(attachment: Attachment): HTMLElement | null {
  let active: Element | null = attachment.element.ownerDocument.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  if (!(active instanceof HTMLElement)) return null;
  for (let node: Node | null = active; node; ) {
    if (node === attachment.element) return active;
    node = node.parentNode ?? (node instanceof ShadowRoot ? node.host : null);
  }
  return null;
}

function applyLayout(element: HTMLElement, changes: Partial<LayoutState>): void {
  const style = element.style;
  if ("boxSizing" in changes) setStyle(style, "box-sizing", changes.boxSizing);
  if ("mode" in changes) {
    const mode = changes.mode;
    setStyle(
      style,
      "display",
      mode === undefined
        ? undefined
        : mode === "row" || mode === "column"
          ? changes.inline
            ? "inline-flex"
            : "flex"
          : mode === "grid"
            ? "grid"
            : mode === "contents"
              ? "contents"
              : changes.inline
                ? "inline-block"
                : "block",
    );
    setStyle(
      style,
      "flex-direction",
      mode === "row" ? "row" : mode === "column" ? "column" : undefined,
    );
    if (mode === "stack") setStyle(style, "position", "relative");
  }
  if ("position" in changes) setStyle(style, "position", changes.position);
  if ("inset" in changes) setStyle(style, "inset", changes.inset && insets(changes.inset));
  const lengths: ReadonlyArray<[keyof LayoutState, string]> = [
    ["top", "top"],
    ["right", "right"],
    ["bottom", "bottom"],
    ["left", "left"],
    ["width", "width"],
    ["height", "height"],
    ["minWidth", "min-width"],
    ["minHeight", "min-height"],
    ["maxWidth", "max-width"],
    ["maxHeight", "max-height"],
  ];
  for (const [key, property] of lengths) {
    if (key in changes) {
      const value = changes[key] as Length | undefined;
      setStyle(style, property, value && length(value));
    }
  }
  if ("grow" in changes) setStyle(style, "flex-grow", changes.grow?.toString());
  if ("shrink" in changes) setStyle(style, "flex-shrink", changes.shrink?.toString());
  if ("basis" in changes) setStyle(style, "flex-basis", changes.basis && length(changes.basis));
  if ("gap" in changes) setStyle(style, "gap", px(changes.gap));
  if ("rowGap" in changes) setStyle(style, "row-gap", px(changes.rowGap));
  if ("columnGap" in changes) setStyle(style, "column-gap", px(changes.columnGap));
  if ("padding" in changes) setStyle(style, "padding", changes.padding && insets(changes.padding));
  const paddingEdges = [
    ["paddingTop", "padding-top"],
    ["paddingRight", "padding-right"],
    ["paddingBottom", "padding-bottom"],
    ["paddingLeft", "padding-left"],
  ] as const;
  for (const [key, property] of paddingEdges) {
    if (key in changes) setStyle(style, property, px(changes[key]));
  }
  if ("paddingTopSafeArea" in changes) {
    const base = changes.paddingTopSafeArea;
    setStyle(
      style,
      "padding-top",
      base === undefined ? undefined : `calc(${base}px + env(safe-area-inset-top))`,
    );
  }
  if ("paddingBottomSafeArea" in changes) {
    const base = changes.paddingBottomSafeArea;
    setStyle(
      style,
      "padding-bottom",
      base === undefined ? undefined : `calc(${base}px + env(safe-area-inset-bottom))`,
    );
  }
  if ("margin" in changes) setStyle(style, "margin", changes.margin && insets(changes.margin));
  if ("marginLeft" in changes) {
    setStyle(style, "margin-left", changes.marginLeft && length(changes.marginLeft));
  }
  if ("marginRight" in changes) {
    setStyle(style, "margin-right", changes.marginRight && length(changes.marginRight));
  }
  if ("align" in changes) {
    const align =
      changes.align === "start" || changes.align === "end"
        ? `flex-${changes.align}`
        : changes.align;
    setStyle(style, "align-items", align);
  }
  if ("alignSelf" in changes) {
    const align =
      changes.alignSelf === "start" || changes.alignSelf === "end"
        ? `flex-${changes.alignSelf}`
        : changes.alignSelf;
    setStyle(style, "align-self", align);
  }
  if ("justify" in changes) {
    const values = {
      start: "flex-start",
      center: "center",
      end: "flex-end",
      between: "space-between",
      around: "space-around",
    } as const;
    setStyle(style, "justify-content", changes.justify && values[changes.justify]);
  }
  if ("contentAlign" in changes) {
    const values = {
      start: "start",
      center: "center",
      end: "end",
      stretch: "stretch",
      between: "space-between",
      around: "space-around",
    } as const;
    setStyle(
      style,
      "align-content",
      changes.contentAlign === undefined ? undefined : values[changes.contentAlign],
    );
  }
  if ("wrap" in changes)
    setStyle(
      style,
      "flex-wrap",
      changes.wrap === undefined ? undefined : changes.wrap ? "wrap" : "nowrap",
    );
  if (
    "columns" in changes ||
    "columnTracks" in changes ||
    "columnSubgrid" in changes ||
    "autoColumnsMin" in changes ||
    "autoFillColumnWidth" in changes
  ) {
    const template = changes.columnSubgrid
      ? "subgrid"
      : changes.columnTracks !== undefined
        ? changes.columnTracks.map(length).join(" ")
        : changes.autoFillColumnWidth !== undefined
          ? `repeat(auto-fill, ${changes.autoFillColumnWidth}px)`
          : changes.autoColumnsMin !== undefined
            ? `repeat(auto-fill, minmax(${changes.autoColumnsMin}px, 1fr))`
            : changes.columns !== undefined
              ? `repeat(${changes.columns}, minmax(0, 1fr))`
              : undefined;
    setStyle(style, "grid-template-columns", template);
  }
  if ("rowTracks" in changes) {
    setStyle(style, "grid-template-rows", changes.rowTracks?.map(length).join(" "));
  }
  if ("autoRowTrack" in changes) {
    const track = changes.autoRowTrack;
    setStyle(
      style,
      "grid-auto-rows",
      typeof track === "string" || track === undefined ? track : length(track),
    );
  }
  if ("columnSpan" in changes)
    setStyle(
      style,
      "grid-column",
      changes.columnSpan === undefined ? undefined : `span ${changes.columnSpan}`,
    );
  if ("overflowX" in changes) setStyle(style, "overflow-x", changes.overflowX);
  if ("overflowY" in changes) setStyle(style, "overflow-y", changes.overflowY);
  if ("contentVisibility" in changes)
    setStyle(style, "content-visibility", changes.contentVisibility);
  if ("intrinsicWidth" in changes || "intrinsicHeight" in changes) {
    setStyle(
      style,
      "contain-intrinsic-size",
      changes.intrinsicWidth === undefined || changes.intrinsicHeight === undefined
        ? undefined
        : `${changes.intrinsicWidth}px ${changes.intrinsicHeight}px`,
    );
  }
  if ("containLayout" in changes)
    setStyle(style, "contain", changes.containLayout ? "layout" : undefined);
  if ("pageBreakBefore" in changes)
    setStyle(style, "break-before", changes.pageBreakBefore ? "page" : undefined);
  if ("resize" in changes) setStyle(style, "resize", changes.resize);
  if ("tableLayout" in changes) setStyle(style, "table-layout", changes.tableLayout);
  if ("borderCollapse" in changes)
    setStyle(
      style,
      "border-collapse",
      changes.borderCollapse === undefined
        ? undefined
        : changes.borderCollapse
          ? "collapse"
          : "separate",
    );
  if ("tableColumnSpan" in changes && element instanceof HTMLTableCellElement)
    element.colSpan = changes.tableColumnSpan ?? 1;
  if ("aspectRatio" in changes) setStyle(style, "aspect-ratio", changes.aspectRatio?.toString());
  if ("zIndex" in changes) setStyle(style, "z-index", changes.zIndex?.toString());
  if ("stickyTop" in changes) {
    setStyle(style, "position", changes.stickyTop === undefined ? undefined : "sticky");
    setStyle(style, "top", px(changes.stickyTop));
  }
  if ("lineAlign" in changes)
    setStyle(
      style,
      "vertical-align",
      typeof changes.lineAlign === "number" ? `${changes.lineAlign}em` : changes.lineAlign,
    );
  if ("verticalAlignment" in changes) applyVerticalAlignment(element, changes.verticalAlignment);
  if ("hidden" in changes) element.hidden = changes.hidden ?? false;
}

const VERTICAL_ALIGNMENT = { top: "start", middle: "center", bottom: "end" } as const;
const BUTTON_JUSTIFY: Readonly<Record<string, string>> = {
  left: "flex-start",
  right: "flex-end",
  center: "center",
  justify: "center",
};
/** Buttons whose content is vertically aligned (their justify follows the
 *  text's horizontal alignment, applyPaint). */
const alignedButtons = new WeakSet<HTMLElement>();

/** A box's content alignment between its top and bottom. A block box uses
 *  `align-content` (block alignment); a native button ignores that — it
 *  always centres its content — so it becomes a flex row whose cross axis is
 *  the alignment and whose main axis follows its text alignment. */
function applyVerticalAlignment(
  element: HTMLElement,
  value: LayoutState["verticalAlignment"],
): void {
  const style = element.style;
  if (element.tagName === "BUTTON") {
    if (value === undefined) {
      alignedButtons.delete(element);
      for (const name of ["display", "align-items", "justify-content", "white-space-collapse"])
        style.removeProperty(name);
      return;
    }
    alignedButtons.add(element);
    style.setProperty("display", "flex");
    // Each inline piece is now a flex item, and an item's edge spaces
    // collapse away: "Save " + underlined "A" + "s" would read "SaveAs".
    style.setProperty("white-space-collapse", "preserve");
    style.setProperty("align-items", VERTICAL_ALIGNMENT[value]);
    style.setProperty("justify-content", BUTTON_JUSTIFY[style.textAlign] ?? "center");
    return;
  }
  setStyle(style, "align-content", value && VERTICAL_ALIGNMENT[value]);
}

function layoutRect(element: HTMLElement): Rect {
  // Offset coordinates ignore transforms, while scroll containers sit outside
  // the offset-parent chain. Walk both chains in the composed tree so a
  // scrolled menu row still resolves to viewport coordinates. A fixed ancestor
  // establishes a viewport containing block, so document scrolling above it
  // must not be subtracted.
  let left = 0;
  let top = 0;
  let current: HTMLElement | null = element;
  while (current) {
    left += current.offsetLeft;
    top += current.offsetTop;
    if (getComputedStyle(current).position === "fixed") break;

    const offsetParent = current.offsetParent as HTMLElement | null;
    let ancestor: Node | null = current.parentNode;
    while (ancestor && ancestor !== offsetParent) {
      if (ancestor instanceof HTMLElement) {
        left -= ancestor.scrollLeft;
        top -= ancestor.scrollTop;
      }
      ancestor = composedParent(ancestor);
    }
    if (offsetParent) {
      left -= offsetParent.scrollLeft;
      top -= offsetParent.scrollTop;
      current = offsetParent;
      continue;
    }
    while (ancestor) {
      if (ancestor instanceof HTMLElement) {
        left -= ancestor.scrollLeft;
        top -= ancestor.scrollTop;
        if (getComputedStyle(ancestor).position === "fixed") break;
      }
      ancestor = composedParent(ancestor);
    }
    break;
  }
  return {
    left,
    top,
    right: left + element.offsetWidth,
    bottom: top + element.offsetHeight,
    width: element.offsetWidth,
    height: element.offsetHeight,
  };
}

function composedParent(node: Node): Node | null {
  return node instanceof ShadowRoot ? node.host : node.parentNode;
}

function applyPaint(element: HTMLElement, changes: Partial<PaintState>): void {
  const style = element.style;
  if ("foreground" in changes)
    setStyle(style, "color", changes.foreground && color(changes.foreground));
  if ("background" in changes)
    setStyle(style, "background-color", changes.background && color(changes.background));
  if ("linearGradient" in changes)
    setStyle(style, "background-image", linearGradient(changes.linearGradient));
  if ("repeatingLinearGradient" in changes)
    setStyle(style, "background-image", repeatingLinearGradient(changes.repeatingLinearGradient));
  if ("radialGradient" in changes)
    setStyle(style, "background-image", radialGradient(changes.radialGradient));
  if ("border" in changes) {
    const border = changes.border;
    setStyle(
      style,
      "border",
      border && `${border.width}px ${border.pattern} ${color(border.color)}`,
    );
  }
  const borderEdges = [
    ["borderTop", "border-top"],
    ["borderRight", "border-right"],
    ["borderBottom", "border-bottom"],
    ["borderLeft", "border-left"],
  ] as const;
  for (const [key, property] of borderEdges) {
    if (!(key in changes)) continue;
    const border = changes[key];
    setStyle(
      style,
      property,
      border && `${border.width}px ${border.pattern} ${color(border.color)}`,
    );
  }
  if ("shadow" in changes) {
    const shadow = changes.shadow;
    setStyle(
      style,
      "box-shadow",
      shadow &&
        `${shadow.inset ? "inset " : ""}${shadow.offsetX}px ${shadow.offsetY}px ${shadow.blur}px ${shadow.spread}px ${color(shadow.color)}`,
    );
  }
  if ("shadows" in changes) {
    const shadows = changes.shadows;
    setStyle(
      style,
      "box-shadow",
      shadows
        ?.map(
          (shadow) =>
            `${shadow.inset ? "inset " : ""}${shadow.offsetX}px ${shadow.offsetY}px ${shadow.blur}px ${shadow.spread}px ${color(shadow.color)}`,
        )
        .join(", "),
    );
  }
  if ("outline" in changes) {
    const outline = changes.outline;
    setStyle(
      style,
      "outline",
      outline === "none"
        ? "none"
        : outline && `${outline.width}px ${outline.pattern ?? "solid"} ${color(outline.color)}`,
    );
    setStyle(
      style,
      "outline-offset",
      outline && outline !== "none" ? `${outline.offset}px` : undefined,
    );
  }
  if ("transform" in changes) {
    setStyle(style, "transform", transform(changes.transform));
    setStyle(
      style,
      "transform-origin",
      changes.transform?.originX || changes.transform?.originY
        ? `${changes.transform.originX ?? "center"} ${changes.transform.originY ?? "center"}`
        : undefined,
    );
  }
  if ("animation" in changes) {
    const animation = changes.animation;
    setAttribute(element, "data-yore-animation", animation?.kind);
    setStyle(
      style,
      "--yore-animation-from",
      animation?.kind === "background-pulse" ? color(animation.from) : undefined,
    );
    setStyle(
      style,
      "--yore-animation-to",
      animation?.kind === "background-pulse" ? color(animation.to) : undefined,
    );
    setStyle(
      style,
      "animation",
      animation?.kind === "marquee"
        ? `yore-retained-marquee ${animation.durationMs}ms steps(${animation.steps}) infinite`
        : animation?.kind === "pulse"
          ? `yore-retained-pulse ${animation.durationMs}ms ease-in-out infinite`
          : animation?.kind === "attention"
            ? `yore-widget-attention ${animation.durationMs}ms ease-in-out infinite`
            : animation?.kind === "background-pulse"
              ? `yore-widget-background-pulse ${animation.durationMs}ms ease-in-out infinite`
              : undefined,
    );
  }
  if ("motion" in changes) {
    const motion = changes.motion;
    const properties = {
      width: "width",
      height: "height",
      minWidth: "min-width",
      minHeight: "min-height",
      maxWidth: "max-width",
      maxHeight: "max-height",
      padding: "padding",
      margin: "margin",
      marginLeft: "margin-left",
      marginRight: "margin-right",
      opacity: "opacity",
      brightness: "filter",
      transform: "transform",
      background: "background-color",
      foreground: "color",
      border: "border-color",
      borderTop: "border-top",
      borderRight: "border-right",
      borderBottom: "border-bottom",
      borderLeft: "border-left",
      shadow: "box-shadow",
    } as const;
    setStyle(
      style,
      "transition",
      motion &&
        motion.properties
          .map(
            (property) =>
              `${properties[property]} ${motion.durationMs}ms ${motion.easing} ${motion.delayMs ?? 0}ms`,
          )
          .join(", "),
    );
  }
  if ("radius" in changes) setStyle(style, "border-radius", borderRadius(changes.radius));
  if ("opacity" in changes) setStyle(style, "opacity", changes.opacity?.toString());
  if ("colorScheme" in changes) applyColorScheme(element, changes.colorScheme);
  if ("visibility" in changes) setStyle(style, "visibility", changes.visibility);
  if ("brightness" in changes)
    setStyle(
      style,
      "filter",
      changes.brightness === undefined ? undefined : `brightness(${changes.brightness})`,
    );
  if ("backdropBlur" in changes)
    setStyle(
      style,
      "backdrop-filter",
      changes.backdropBlur === undefined ? undefined : `blur(${changes.backdropBlur}px)`,
    );
  if ("texture" in changes)
    setStyle(
      style,
      "background",
      changes.texture === "felt"
        ? "radial-gradient(circle at 30% 20%, rgb(var(--c-accent) / .08), transparent 60%),radial-gradient(circle at 70% 80%, rgb(var(--c-accent) / .1), transparent 55%),rgb(var(--c-accent) / .05)"
        : changes.texture === "checkerboard"
          ? "linear-gradient(45deg, rgb(var(--c-accent) / .06) 25%, transparent 25%) 0 0 / 16px 16px,linear-gradient(-45deg, rgb(var(--c-accent) / .06) 25%, transparent 25%) 0 8px / 16px 16px,linear-gradient(45deg, transparent 75%, rgb(var(--c-accent) / .06) 75%) 8px -8px / 16px 16px,linear-gradient(-45deg, transparent 75%, rgb(var(--c-accent) / .06) 75%) 8px 0 / 16px 16px"
          : undefined,
    );
  if ("menuCaret" in changes) setAttribute(element, "data-yore-menu-caret", changes.menuCaret);
  if ("cursor" in changes) setStyle(style, "cursor", cssCursor(changes.cursor));
  if ("pointerEvents" in changes) setStyle(style, "pointer-events", changes.pointerEvents);
  if ("touchAction" in changes) setStyle(style, "touch-action", changes.touchAction);
  if ("userSelect" in changes) setStyle(style, "user-select", changes.userSelect);
  if ("imageRendering" in changes) setStyle(style, "image-rendering", changes.imageRendering);
  if ("objectFit" in changes) setStyle(style, "object-fit", changes.objectFit);
  if ("willChange" in changes) setStyle(style, "will-change", changes.willChange);
  if ("maskImage" in changes) {
    const mask = changes.maskImage
      ? `url(${encodeURI(changes.maskImage)}) center/contain no-repeat`
      : undefined;
    setStyle(style, "background-color", changes.maskImage ? "currentColor" : undefined);
    setStyle(style, "-webkit-mask", mask);
    setStyle(style, "mask", mask);
  }
  if ("scrollbar" in changes) {
    setStyle(style, "scrollbar-width", scrollbarWidthStyleValue(changes.scrollbar));
    setAttribute(element, "data-yore-scrollbar", changes.scrollbar);
  }
  // A marker only: a `scrollbar-width` here would give Chromium's native
  // scrollbar precedence over the WebKit face (see scrollbarWidthStyleValue).
  if ("scrollbars" in changes) setAttribute(element, "data-yore-scrollbars", changes.scrollbars);
  if ("typography" in changes) {
    const typography = changes.typography;
    setStyle(style, "font-family", domFontFamily(typography?.family));
    setStyle(
      style,
      "font-size",
      typeof typography?.size === "number"
        ? px(typography.size)
        : typography?.size === "inherit"
          ? "inherit"
          : typography?.size && length(typography.size),
    );
    setStyle(
      style,
      "font-weight",
      typography?.weight === "medium" ? "500" : typography?.weight?.toString(),
    );
    setStyle(
      style,
      "line-height",
      typeof typography?.lineHeight === "number"
        ? typography.lineHeight.toString()
        : typography?.lineHeight === "normal"
          ? "normal"
          : typography?.lineHeight && length(typography.lineHeight),
    );
    setStyle(style, "text-align", typography?.align);
    if (alignedButtons.has(element))
      style.setProperty("justify-content", BUTTON_JUSTIFY[style.textAlign] ?? "center");
    setStyle(
      style,
      "text-transform",
      typography?.uppercase === undefined ? undefined : typography.uppercase ? "uppercase" : "none",
    );
    setStyle(
      style,
      "white-space",
      typography?.pre
        ? "pre"
        : typography?.preLine
          ? "pre-line"
          : typography?.preWrap
            ? "pre-wrap"
            : typography?.nowrap === undefined
              ? undefined
              : typography.nowrap
                ? "nowrap"
                : "normal",
    );
    setStyle(style, "word-break", typography?.wordBreak);
    if (typography && ("strike" in typography || "underline" in typography)) {
      const decorations = [
        typography.strike ? "line-through" : null,
        typography.underline ? "underline" : null,
      ].filter(Boolean);
      setStyle(style, "text-decoration", decorations.join(" ") || "none");
    }
    setStyle(
      style,
      "text-decoration-color",
      typography?.underlineColor && color(typography.underlineColor),
    );
    setStyle(
      style,
      "overflow-wrap",
      typography?.wrapAnywhere === undefined
        ? undefined
        : typography.wrapAnywhere
          ? "anywhere"
          : "normal",
    );
    setStyle(
      style,
      "font-style",
      typography?.fontStyle ??
        (typography?.italic === undefined ? undefined : typography.italic ? "italic" : "normal"),
    );
    setStyle(
      style,
      "letter-spacing",
      typography?.letterSpacing === undefined
        ? undefined
        : typography.letterSpacing === "inherit"
          ? "inherit"
          : `${typography.letterSpacing}em`,
    );
    const textShadow = typography?.textShadow;
    setStyle(
      style,
      "text-shadow",
      textShadow &&
        `${textShadow.offsetX}px ${textShadow.offsetY}px ${textShadow.blur}px ${color(textShadow.color)}`,
    );
    setStyle(
      style,
      "text-overflow",
      typography?.ellipsis === undefined ? undefined : typography.ellipsis ? "ellipsis" : "clip",
    );
    setStyle(
      style,
      "writing-mode",
      typography?.vertical === undefined
        ? undefined
        : typography.vertical
          ? "vertical-rl"
          : "horizontal-tb",
    );
    setStyle(
      style,
      "font-variant-numeric",
      typography?.tabularNumbers === undefined
        ? undefined
        : typography.tabularNumbers
          ? "tabular-nums"
          : "normal",
    );
    if (typography?.ellipsis !== undefined) {
      setStyle(style, "white-space", typography.ellipsis ? "nowrap" : "normal");
      setStyle(style, "overflow", typography.ellipsis ? "hidden" : "visible");
    }
    // The white-space shorthand just reset its collapse half.
    if (alignedButtons.has(element)) style.setProperty("white-space-collapse", "preserve");
  }
  if ("states" in changes) applyNamedPaintStates(element, changes.states);
  if ("recipe" in changes) setAttribute(element, "data-yore-recipe", changes.recipe);
}

/** Keep the classic WebKit scrollbar skin authoritative for the compact
 * variant. Chromium gives a non-auto `scrollbar-width` declaration precedence
 * over `::-webkit-scrollbar`, which turns our custom 10px rail into the native
 * overlay scrollbar. The semantic data marker still selects the exact compact
 * dimensions in SCROLLBAR_CSS. `none` remains native too for engines that do
 * not expose the WebKit pseudo-elements. */
export function scrollbarWidthStyleValue(
  value: PaintState["scrollbar"],
): "auto" | "none" | undefined {
  return value === "thin" ? undefined : value;
}

function applyPaintRefinement(
  element: HTMLElement,
  name: "hover" | "parentHover" | "pressed" | "selected" | "focus" | "focusWithin",
  refinement: PaintRefinementState | undefined,
): void {
  const prefix = `--yore-${name}-`;
  setStyle(
    element.style,
    `${prefix}background`,
    refinement?.background && color(refinement.background),
  );
  setStyle(
    element.style,
    `${prefix}foreground`,
    refinement?.foreground && color(refinement.foreground),
  );
  setStyle(
    element.style,
    `${prefix}border`,
    refinement?.border &&
      `${refinement.border.width}px ${refinement.border.pattern} ${color(refinement.border.color)}`,
  );
  setStyle(
    element.style,
    `${prefix}borderBottom`,
    refinement?.borderBottom &&
      `${refinement.borderBottom.width}px ${refinement.borderBottom.pattern} ${color(refinement.borderBottom.color)}`,
  );
  setStyle(
    element.style,
    `${prefix}shadow`,
    refinement?.shadow &&
      `${refinement.shadow.inset ? "inset " : ""}${refinement.shadow.offsetX}px ${refinement.shadow.offsetY}px ${refinement.shadow.blur}px ${refinement.shadow.spread}px ${color(refinement.shadow.color)}`,
  );
  setStyle(
    element.style,
    `${prefix}outline`,
    refinement?.outline &&
      `${refinement.outline.width}px ${refinement.outline.pattern ?? "solid"} ${color(refinement.outline.color)}`,
  );
  setStyle(
    element.style,
    `${prefix}outline-offset`,
    refinement?.outline === undefined ? undefined : `${refinement.outline.offset}px`,
  );
  setStyle(element.style, `${prefix}opacity`, refinement?.opacity?.toString());
  setStyle(
    element.style,
    `${prefix}weight`,
    refinement?.weight === "medium" ? "500" : refinement?.weight?.toString(),
  );
  setStyle(
    element.style,
    `${prefix}underline`,
    refinement?.underline === undefined ? undefined : refinement.underline ? "underline" : "none",
  );
  setStyle(
    element.style,
    `${prefix}underlineColor`,
    refinement?.underlineColor && color(refinement.underlineColor),
  );
  setStyle(element.style, `${prefix}transform`, transform(refinement?.transform));
  setStyle(element.style, `${prefix}linearGradient`, linearGradient(refinement?.linearGradient));
  setStyle(element.style, `${prefix}cursor`, refinement?.cursor && cssCursor(refinement.cursor));
  setAttribute(
    element,
    `data-yore-paint-${name}`,
    refinement
      ? Object.keys(refinement)
          .filter((key) => key !== "linearGradient" || refinement.linearGradient !== undefined)
          .join(" ") || undefined
      : undefined,
  );
}

function applyNamedPaintStates(element: HTMLElement, states: PaintState["states"]): void {
  applyPaintRefinement(element, "hover", states?.hover);
  applyPaintRefinement(element, "parentHover", states?.parentHover);
  applyPaintRefinement(element, "pressed", states?.pressed);
  applyPaintRefinement(element, "selected", states?.selected);
  applyPaintRefinement(element, "focus", states?.focus);
  applyPaintRefinement(element, "focusWithin", states?.focusWithin);
}

function setLeadingText(element: HTMLElement, text: string): void {
  const first = element.firstChild;
  if (first?.nodeType === Node.TEXT_NODE) first.nodeValue = text;
  else element.insertBefore(document.createTextNode(text), first);
}

function leadingText(element: HTMLElement): string {
  const first = element.firstChild;
  return first?.nodeType === Node.TEXT_NODE ? (first.nodeValue ?? "") : "";
}

function selectLeadingText(element: HTMLElement): void {
  const first = element.firstChild;
  if (first?.nodeType !== Node.TEXT_NODE) return;
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(first);
  selection.removeAllRanges();
  selection.addRange(range);
}

function applyContent(
  attachment: Attachment,
  changes: Partial<ContentState>,
  loadCanvasKit?: CanvasKitLoader,
): void {
  const { element, kind } = attachment;
  if ("windowPaper" in changes && kind === "application-window")
    attachment.windowFrame?.applyPaperAppearance(changes.windowPaper);
  if ("surface" in changes && kind === "surface") {
    const backdrop = changes.surface?.backdrop;
    if (backdrop) {
      attachment.surfaceBackdropRestore ??= element.style.backgroundColor;
      element.style.backgroundColor = `light-dark(rgb(0 0 0 / ${backdrop.light}), rgb(0 0 0 / ${backdrop.dark}))`;
    } else if (attachment.surfaceBackdropRestore !== undefined) {
      element.style.backgroundColor = attachment.surfaceBackdropRestore;
      attachment.surfaceBackdropRestore = undefined;
    }
  }
  if ("elementId" in changes) setAttribute(element, "id", changes.elementId);
  if ("documentTitle" in changes && kind === "window-title") {
    setAttribute(element, "data-document-title", changes.documentTitle ? "" : undefined);
  }
  if ("windowTitleLabel" in changes && kind === "window-title-label") {
    setLeadingText(element, changes.windowTitleLabel ?? "");
  }
  if ("text" in changes && kind === "option-group" && element instanceof HTMLOptGroupElement) {
    element.label = changes.text ?? "";
  } else if (
    changes.styledText &&
    (attachment.contentElement || attachment.children.length === 0)
  ) {
    renderStyledText(attachment.contentElement ?? element, changes.styledText);
  } else if ("text" in changes && attachment.contentElement) {
    const value = changes.text ?? "";
    if (
      attachment.contentElement.textContent !== value ||
      attachment.contentElement.querySelector("[data-yore-run]")
    )
      attachment.contentElement.textContent = value;
  } else if (("text" in changes || "styledText" in changes) && attachment.children.length === 0) {
    // A styledText-only patch (styled → plain with unchanged text) keeps the
    // element's text; an explicit text patch replaces it.
    const value = "text" in changes ? (changes.text ?? "") : (element.textContent ?? "");
    if (element.textContent !== value || element.querySelector("[data-yore-run]"))
      element.textContent = value;
  }
  if ("icon" in changes && kind === "icon") {
    if (attachment.iconClass) element.classList.remove(attachment.iconClass);
    const name = changes.icon;
    attachment.iconClass = name ? `px-${name}` : null;
    element.classList.toggle("px-icon", !!name);
    if (attachment.iconClass) element.classList.add(attachment.iconClass);
  }
  if ("externalHref" in changes && element instanceof HTMLAnchorElement) {
    setAttribute(element, "href", changes.externalHref);
  }
  if ("glyph" in changes && kind === "glyph") {
    const glyph = changes.glyph;
    attachment.glyphSpec = glyph?.spec ?? null;
    element.classList.toggle("yore-glyph", glyph !== undefined);
    element.classList.toggle("yore-alias-glyph", glyph?.isAlias ?? false);
    element.classList.toggle("yore-syncing-glyph", !glyph?.isAlias && (glyph?.isSyncing ?? false));
    element.classList.toggle(
      "yore-shared-glyph",
      !glyph?.isAlias && !glyph?.isSyncing && (glyph?.isShared ?? false),
    );
    const metric = (name: string, value: string | number | undefined) => {
      if (value === undefined) element.style.removeProperty(name);
      else element.style.setProperty(name, String(value));
    };
    metric("--yore-glyph-size", glyph && `${glyph.metrics.box}px`);
    metric("--yore-glyph-icon", glyph && `${glyph.metrics.icon}px`);
    metric("--yore-glyph-overlay", glyph?.metrics.overlay && `${glyph.metrics.overlay}px`);
    metric(
      "--yore-glyph-overlay-offset",
      glyph?.metrics.overlayOffset !== undefined ? `${glyph.metrics.overlayOffset}px` : undefined,
    );
    metric("--yore-glyph-inside", glyph?.metrics.inside && `${glyph.metrics.inside}px`);
    metric("--yore-glyph-badge", glyph?.metrics.badge && `${glyph.metrics.badge}px`);
    metric("--yore-glyph-accent", glyph?.metrics.accent);
    setStyle(element.style, "color", glyph?.inheritForeground ? "inherit" : undefined);
    element.replaceChildren();
    if (glyph) retainedGlyphProvider?.(element, glyph.spec);
  }
  if ("trailingIcon" in changes && kind === "option") {
    setAttribute(element, "data-yore-trailing-icon", changes.trailingIcon);
  }
  if (element instanceof HTMLImageElement) {
    if ("imageSource" in changes) {
      if (changes.imageSource === undefined) element.removeAttribute("src");
      else element.src = changes.imageSource;
    }
    if ("imageAlt" in changes) element.alt = changes.imageAlt ?? "";
    if ("imageFit" in changes) element.style.objectFit = changes.imageFit ?? "";
    if ("imageLoading" in changes) element.loading = changes.imageLoading ?? "eager";
  }
  if (element instanceof HTMLMediaElement) {
    if ("mediaSource" in changes) {
      if (changes.mediaSource === undefined) element.removeAttribute("src");
      else element.src = changes.mediaSource;
    }
    if ("mediaControls" in changes) element.controls = changes.mediaControls ?? false;
    if ("mediaFit" in changes) element.style.objectFit = changes.mediaFit ?? "";
    if ("mediaPixelated" in changes)
      element.style.imageRendering = changes.mediaPixelated ? "pixelated" : "auto";
  }
  if (element instanceof HTMLIFrameElement) {
    const hasSource = "webSource" in changes;
    const hasDocument = "webDocument" in changes;
    if (hasSource && changes.webSource !== undefined) {
      element.removeAttribute("srcdoc");
      element.src = changes.webSource;
    } else if (hasDocument && changes.webDocument !== undefined) {
      element.removeAttribute("src");
      element.srcdoc = changes.webDocument;
    } else {
      if (hasSource) element.removeAttribute("src");
      if (hasDocument) element.removeAttribute("srcdoc");
    }
    if ("webSandbox" in changes) setAttribute(element, "sandbox", changes.webSandbox);
    if ("webReferrerPolicy" in changes)
      setAttribute(element, "referrerpolicy", changes.webReferrerPolicy);
  }
  if (attachment.documentRoot) {
    if ("htmlStyles" in changes) attachment.documentStyles = changes.htmlStyles ?? null;
    if ("htmlStyles" in changes) {
      const styles = [attachment.documentStyles].filter((css): css is string => css !== null);
      attachment.documentRoot.adoptedStyleSheets = styles.map((css) => {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(css);
        return sheet;
      });
    }
    if ("htmlResources" in changes) {
      attachment.documentResources = changes.htmlResources ?? [];
    }
    if ("htmlPopover" in changes) {
      attachment.documentPopover = changes.htmlPopover ?? null;
    }
    const documentChanged = "htmlDocument" in changes;
    if (documentChanged) {
      attachment.documentRoot.innerHTML = changes.htmlDocument ?? "";
    }
    if (documentChanged || "htmlResources" in changes) applyDocumentResources(attachment);
    if (documentChanged || "htmlPopover" in changes) applyDocumentPopover(attachment);
  }
  if ("htmlMobile" in changes && kind === "html-document") {
    element.toggleAttribute("mobile", changes.htmlMobile ?? false);
  }
  if ("headingLevel" in changes) {
    if (changes.headingLevel === undefined) element.removeAttribute("aria-level");
    else element.setAttribute("aria-level", String(changes.headingLevel));
  }
  if ("tooltip" in changes) {
    const text = changes.tooltip ?? null;
    attachment.tooltipText = text;
    setAttribute(element, "title", changes.tooltip);
    attachment.tooltipDispose?.();
    attachment.tooltipDispose = attachDomTooltip(element, text);
  }
  // Surface backing is CSS pixels. A device-resolution scene then sizes the
  // bitmap to CSS×dpr and paints. Applying surface after the scene resets
  // canvas.width to CSS pixels and clears the bitmap — Disk Usage's sunburst
  // vanished on retina because resize coalesces both keys into one patch.
  if ("canvasSurface" in changes && changes.canvasSurface && element instanceof HTMLCanvasElement) {
    attachment.canvasSurface ??= new DomCanvasSurface(
      element,
      changes.canvasSurface,
      undefined,
      undefined,
      undefined,
      loadCanvasKit,
    );
    attachment.canvasSurface.update(changes.canvasSurface);
  }
  if ("canvasScene" in changes && element instanceof HTMLCanvasElement) {
    const profile = attachment.canvasSurface?.profile;
    if (!profile) throw new Error("retained canvas scene requires an initial surface profile");
    validateCanvasSceneState(profile, changes.canvasScene);
    perfPhase("canvas-scene", () => drawCanvas(element, changes.canvasScene));
  }
  if ("codeEditor" in changes && changes.codeEditor && attachment.codeEditor) {
    attachment.codeEditor.update(changes.codeEditor);
  } else if (attachment.codeEditor) attachment.codeEditor.refresh();
  if ("engineSurface" in changes && changes.engineSurface && attachment.engineSurface) {
    attachment.engineSurface.update(changes.engineSurface);
  }
  if ("sheet" in changes && changes.sheet && attachment.sheetSurface) {
    attachment.sheetSurface.update(changes.sheet);
  }
  if (changes.slideObject) attachment.slideObjectView?.update(changes.slideObject);
  if (changes.slidePaintLayer) attachment.slidePaintLayer?.update(changes.slidePaintLayer);
  if ("slide" in changes && changes.slide && attachment.slideSurface) {
    attachment.slideSurface.update(changes.slide);
  }
  if ("vectorCanvas" in changes && changes.vectorCanvas && attachment.vectorCanvasSurface) {
    attachment.vectorCanvasSurface.update(changes.vectorCanvas);
  }
  if (
    "assistantCharacter" in changes &&
    changes.assistantCharacter &&
    attachment.assistantCharacter
  ) {
    attachment.assistantCharacter.update(changes.assistantCharacter);
  }
}

function applyDocumentResources(attachment: Attachment): void {
  const root = attachment.documentRoot;
  if (!root) return;
  const resources = new Map(
    attachment.documentResources.map((resource) => [resource.key, resource] as const),
  );
  for (const element of root.querySelectorAll<HTMLElement>("[data-yore-resource]")) {
    const key = element.getAttribute("data-yore-resource");
    const resource = key === null ? undefined : resources.get(key);
    if (!resource) {
      element.removeAttribute("data-yore-resource-state");
      if (element instanceof HTMLImageElement) element.removeAttribute("src");
      continue;
    }
    element.setAttribute("data-yore-resource-state", resource.state);
    if (!(element instanceof HTMLImageElement)) continue;
    if (resource.state === "ready" && resource.source !== undefined) {
      element.src = resource.source;
    } else {
      element.removeAttribute("src");
    }
  }
}

function applyDocumentPopover(attachment: Attachment): void {
  attachment.documentPopoverElement?.remove();
  attachment.documentPopoverElement = null;
  const root = attachment.documentRoot;
  const popover = attachment.documentPopover;
  if (!root || !popover) return;

  const element = document.createElement("div");
  element.dataset.yoreHtmlPopover = "";
  element.innerHTML = popover.html;
  const viewportWidth = window.innerWidth;
  const rightmost = Math.max(8, viewportWidth - popover.width - 12);
  const left = Math.max(8, Math.min(popover.x, rightmost));
  element.style.position = "fixed";
  element.style.zIndex = "50";
  element.style.left = `${left}px`;
  element.style.top = `${popover.y + 14}px`;
  element.style.width = `${popover.width}px`;
  element.style.maxHeight = "260px";
  element.style.overflowY = "auto";
  element.style.padding = "10px 12px";
  element.style.background = "var(--bg-window)";
  element.style.border = "1px solid rgb(var(--c-fg) / 0.4)";
  element.style.boxShadow = "2px 2px 0 rgb(var(--c-fg) / 0.25)";
  root.append(element);
  attachment.documentPopoverElement = element;
}

function autoGrowTextArea(element: HTMLTextAreaElement, maxRows: number): void {
  element.style.height = "auto";
  const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight) || 18;
  const maxHeight = lineHeight * maxRows + 8;
  const contentHeight = element.scrollHeight;
  if (contentHeight === 0) {
    if (!element.isConnected) {
      queueMicrotask(() => {
        if (element.isConnected) autoGrowTextArea(element, maxRows);
      });
    }
    return;
  }
  element.style.height = `${Math.min(contentHeight, maxHeight)}px`;
  element.style.overflowY = contentHeight > maxHeight ? "auto" : "hidden";
}

function applyControl(attachment: Attachment, changes: Partial<ControlState>): void {
  const element = nativeControl(attachment);
  const input = textControl(element);
  if ("buttonType" in changes && element instanceof HTMLButtonElement)
    element.type = changes.buttonType ?? "button";
  if ("inputType" in changes && element instanceof HTMLInputElement)
    element.type = changes.inputType ?? "text";
  // Native ranges sanitize on each assignment. Install the final constraints
  // before the value, otherwise a large initial value is clamped to the old max.
  if (element instanceof HTMLInputElement) {
    if ("min" in changes) setAttribute(element, "min", changes.min?.toString());
    if ("max" in changes) setAttribute(element, "max", changes.max?.toString());
    if ("step" in changes) setAttribute(element, "step", changes.step?.toString());
    // A vertical range is laid out natively (vertical writing mode), so
    // hit testing, keys and the focus ring follow the real axis. The base
    // sheet keys its transposed track/thumb rules off this private hook.
    if ("orientation" in changes)
      setAttribute(
        element,
        "data-yore-orientation",
        changes.orientation === "vertical" ? "vertical" : undefined,
      );
  }
  if ("value" in changes) {
    const value = changes.value ?? "";
    if (input && input.value !== value) input.value = value;
    else if (element instanceof HTMLSelectElement && element.value !== value) element.value = value;
    else if (element instanceof HTMLOptionElement && element.value !== value) element.value = value;
  }
  if ("checked" in changes && element instanceof HTMLInputElement) {
    element.checked = changes.checked ?? false;
    attachment.reportedChecked = element.checked;
  }
  if ("group" in changes && element instanceof HTMLInputElement)
    setAttribute(element, "name", changes.group);
  if ("selected" in changes && element instanceof HTMLOptionElement)
    element.selected = changes.selected ?? false;
  if ("enabled" in changes && "disabled" in element)
    (element as HTMLButtonElement).disabled = changes.enabled === false;
  if ("readOnly" in changes && input) input.readOnly = changes.readOnly ?? false;
  if ("required" in changes && input) input.required = changes.required ?? false;
  if ("placeholder" in changes && input) input.placeholder = changes.placeholder ?? "";
  // Clearing the limit removes the attribute: assigning -1 (the IDL "no
  // limit" value) throws IndexSizeError in Chromium.
  if ("maxLength" in changes && input)
    setAttribute(
      input,
      "maxlength",
      changes.maxLength === undefined ? undefined : String(changes.maxLength),
    );
  if ("autocomplete" in changes && input) input.autocomplete = changes.autocomplete ?? "";
  if ("autocapitalize" in changes && input)
    setAttribute(input, "autocapitalize", changes.autocapitalize);
  if ("spellcheck" in changes && input) input.spellcheck = changes.spellcheck ?? true;
  if ("inputMode" in changes && input) input.inputMode = changes.inputMode ?? "";
  if ("rows" in changes && element instanceof HTMLTextAreaElement) element.rows = changes.rows ?? 2;
  if ("autoGrowRows" in changes) attachment.autoGrowRows = changes.autoGrowRows ?? null;
  if (
    attachment.autoGrowRows &&
    element instanceof HTMLTextAreaElement &&
    ("value" in changes || "rows" in changes || "autoGrowRows" in changes)
  ) {
    autoGrowTextArea(element, attachment.autoGrowRows);
  }
  if ("progress" in changes && element instanceof HTMLProgressElement) {
    setAttribute(element, "value", changes.progress?.toString());
    setAttribute(element, "aria-valuenow", changes.progress?.toString());
    setAttribute(element, "aria-valuetext", changes.progress == null ? "Loading" : undefined);
  }
  if ("max" in changes && element instanceof HTMLProgressElement)
    setAttribute(element, "max", changes.max?.toString());
}

function applySemantics(
  element: HTMLElement,
  changes: Partial<SemanticsState>,
  subtree: HTMLElement,
): void {
  // Composite controls put ordinary semantics on their inner native peer;
  // inert belongs on the wrapper so labels and all descendants are covered.
  if ("inert" in changes)
    perfPhase("inert-native", () => {
      subtree.inert = changes.inert ?? false;
    });
  if ("capturesInput" in changes) {
    element.toggleAttribute("data-capture-input", changes.capturesInput ?? false);
  }
  if ("role" in changes) setAttribute(element, "role", changes.role);
  if ("label" in changes) setAttribute(element, "aria-label", changes.label);
  if ("description" in changes) setAttribute(element, "aria-description", changes.description);
  if ("focusable" in changes && !("tabIndex" in changes))
    element.tabIndex = changes.focusable ? 0 : -1;
  if ("tabIndex" in changes) setAttribute(element, "tabindex", changes.tabIndex?.toString());
  if ("orientation" in changes) setAttribute(element, "aria-orientation", changes.orientation);
  if ("valueNow" in changes) setAttribute(element, "aria-valuenow", changes.valueNow?.toString());
  if ("valueMin" in changes) setAttribute(element, "aria-valuemin", changes.valueMin?.toString());
  if ("valueMax" in changes) setAttribute(element, "aria-valuemax", changes.valueMax?.toString());
  if ("disabled" in changes) setAttribute(element, "aria-disabled", changes.disabled?.toString());
  if ("busy" in changes) setAttribute(element, "aria-busy", changes.busy?.toString());
  if ("expanded" in changes) setAttribute(element, "aria-expanded", changes.expanded?.toString());
  if ("hasPopup" in changes) setAttribute(element, "aria-haspopup", changes.hasPopup);
  if ("pressed" in changes) setAttribute(element, "aria-pressed", changes.pressed?.toString());
  if ("checked" in changes) setAttribute(element, "aria-checked", changes.checked?.toString());
  if ("selected" in changes) {
    flagLog(
      "yore.tree.selectDebug",
      "tree-select",
      "write aria-selected",
      element.getAttribute("aria-label"),
      changes.selected,
    );
    setAttribute(element, "aria-selected", changes.selected?.toString());
  }
  if ("multiselectable" in changes)
    setAttribute(element, "aria-multiselectable", changes.multiselectable?.toString());
  if ("current" in changes) setAttribute(element, "aria-current", changes.current?.toString());
  if ("hidden" in changes) setAttribute(element, "aria-hidden", changes.hidden?.toString());
  if ("live" in changes) setAttribute(element, "aria-live", changes.live);
}

function applyInteractions(
  tree: DomTree,
  attachment: Attachment,
  changes: Partial<InteractionState>,
): void {
  for (const key of Object.keys(changes) as Array<keyof InteractionState>) {
    const value = changes[key];
    if (value === undefined) delete attachment.interactions[key];
    else Object.assign(attachment.interactions, { [key]: value });
  }
  if ("resize" in changes) {
    if (changes.resize) {
      tree.resizeObserver.observe(attachment.element);
      const emit = () => {
        if (tree.stopped || !attachment.interactions.resize) return;
        const width = attachment.element.clientWidth;
        const height = attachment.element.clientHeight;
        if (width > 0 && height > 0)
          tree.events({ type: "resize", id: attachment.id, width, height });
      };
      emit();
      requestAnimationFrame(emit);
    } else tree.resizeObserver.unobserve(attachment.element);
  }
  if ("keyboard" in changes)
    attachment.element.toggleAttribute("data-yore-local-keys", changes.keyboard ?? false);
  if ("fileDragSource" in changes) {
    applyFileDragSource(tree, attachment, changes.fileDragSource === true);
  }
  if ("visibility" in changes) {
    attachment.visibilityObserver?.disconnect();
    attachment.visibilityObserver = null;
    const observation = changes.visibility;
    if (observation) {
      const root = tree.attachments.get(observation.root);
      if (!root) throw new Error("visibility observer root is not mounted");
      const observer = new IntersectionObserver(
        (entries) => {
          if (tree.stopped) return;
          const entry = entries.at(-1);
          if (entry)
            tree.events({
              type: "visibility",
              id: attachment.id,
              visible: entry.isIntersecting,
            });
        },
        { root: root.element, rootMargin: `${observation.marginPx}px` },
      );
      observer.observe(attachment.element);
      attachment.visibilityObserver = observer;
    }
  }
}

function applyFileDragSource(tree: DomTree, attachment: Attachment, enabled: boolean): void {
  if (Boolean(attachment.fileDragDisposer) === enabled) return;
  attachment.fileDragDisposer?.();
  attachment.fileDragDisposer = null;
  if (activeFileDrags.get(attachment.element.ownerDocument)?.source === attachment)
    activeFileDrags.delete(attachment.element.ownerDocument);
  if (!enabled) return;
  attachment.element.draggable = true;
  const prepare = () => {
    tree.events({ type: "file-drag-prepare", id: attachment.id });
  };
  attachment.element.addEventListener("pointerenter", prepare);
  attachment.element.addEventListener("pointerdown", prepare);
  attachment.fileDragDisposer = () => {
    attachment.element.removeEventListener("pointerenter", prepare);
    attachment.element.removeEventListener("pointerdown", prepare);
    attachment.element.draggable = false;
  };
}

function isolateSlider(
  attachment: Attachment,
  update: { disabled: boolean; tabIndex: boolean },
): void {
  const control = nativeControl(attachment);
  if (!(control instanceof HTMLInputElement) || control.type !== "range")
    throw new Error("Slider has no native range input");
  const previous = attachment.sliderIsolation;
  attachment.sliderIsolation = {
    disabled: update.disabled || !previous ? control.disabled : previous.disabled,
    tabIndex: update.tabIndex || !previous ? control.getAttribute("tabindex") : previous.tabIndex,
  };
  attachment.sliderIsolationApplied = true;
  control.disabled = true;
  control.tabIndex = -1;
}

function complete(tree: DomTree, attachment: Attachment, snapshot: RenderSnapshot): void {
  if (snapshot.kind === "surface") {
    applySurfaceStyles(attachment);
  }
  const layout = attachment.windowFrame
    ? { position: "absolute" as const, ...snapshot.state.layout }
    : snapshot.state.layout;
  const applySnapshotLayout = () =>
    applyLayout(attachment.windowContent ?? attachment.element, layout);
  if (attachment.windowFrame)
    attachment.windowFrame.applyAuthoredLayout(
      applySnapshotLayout,
      "height" in snapshot.state.layout,
    );
  else applySnapshotLayout();
  applyPaint(attachment.windowContent ?? attachment.element, snapshot.state.paint);
  applyContent(attachment, snapshot.state.content, tree.loadCanvasKit);
  if (attachment.kind === "checkbox" || attachment.kind === "radio") {
    const { checked: _checked, ...ordinary } = snapshot.state.semantics;
    applySemantics(semanticsControl(attachment), ordinary, attachment.element);
  } else if (attachment.kind === "slider") {
    const {
      valueNow: _valueNow,
      valueMin: _valueMin,
      valueMax: _valueMax,
      ...ordinary
    } = snapshot.state.semantics;
    applySemantics(semanticsControl(attachment), ordinary, attachment.element);
  } else applySemantics(semanticsControl(attachment), snapshot.state.semantics, attachment.element);
  applyInteractions(tree, attachment, snapshot.state.interactions);
  reconcileChildren(tree, attachment, snapshot.children, new Map());
  if (attachment.windowFrame) bindWindowFrameChildren(tree, attachment, snapshot.children);
  // Select values resolve against their realized option children, so control
  // state is the final step of initial realization.
  if (attachment.kind === "checkbox" || attachment.kind === "radio") {
    const { checked: _checked, group: _group, ...ordinary } = snapshot.state.control;
    applyControl(attachment, ordinary);
    if (!attachment.checkIsolationApplied) {
      const control = nativeControl(attachment);
      if (!(control instanceof HTMLInputElement))
        throw new Error("check control has no native input");
      control.checked = false;
      control.setAttribute("aria-checked", "false");
      if (attachment.kind === "radio") control.removeAttribute("name");
      attachment.reportedChecked = false;
      attachment.checkIsolationApplied = true;
    }
  } else if (attachment.kind === "slider") {
    const {
      value: _value,
      min: _min,
      max: _max,
      step: _step,
      ...ordinary
    } = snapshot.state.control;
    applyControl(attachment, ordinary);
    if (!attachment.sliderIsolationApplied)
      isolateSlider(attachment, { disabled: true, tabIndex: true });
    else if (attachment.sliderIsolation)
      isolateSlider(attachment, {
        disabled: "enabled" in snapshot.state.control,
        tabIndex: "tabIndex" in snapshot.state.semantics || "focusable" in snapshot.state.semantics,
      });
  } else applyControl(attachment, snapshot.state.control);
}

function bindWindowFrameChildren(
  tree: DomTree,
  attachment: Attachment,
  childSnapshots: readonly RenderSnapshot[],
): void {
  const children = new Map<string, HTMLElement>();
  const directBodies = childSnapshots
    .filter((child) => child.kind === "window-body")
    .map((child) => tree.attachments.get(child.id)?.element)
    .filter((element): element is HTMLElement => element !== undefined);
  const collect = (snapshots: readonly RenderSnapshot[]) => {
    for (const child of snapshots) {
      if (child.kind === "application-window") continue;
      const realized = tree.attachments.get(child.id);
      if (realized) children.set(child.kind, realized.element);
      collect(child.children);
    }
  };
  collect(childSnapshots);
  attachment.windowFrame?.bindChildren(children, directBodies);
  attachment.windowBody = directBodies.length === 1 ? directBodies[0] : null;
}

/** Drop a pending preserve when `tree` is realizing `id` again. Leaving the
 *  entry would let its microtask forget the live attachment. */
export function claimPreservedSubtree<T>(pending: Map<WidgetId, T>, id: WidgetId, tree: T): void {
  if (pending.get(id) === tree) pending.delete(id);
}

function realize(tree: DomTree, snapshot: RenderSnapshot): Attachment {
  let existing = tree.attachments.get(snapshot.id);
  if (!existing) {
    const source = adoptionSource(tree, snapshot.id);
    if (source) existing = adoptSubtree(tree, source, snapshot.id);
  }
  if (existing) {
    claimPreservedSubtree(preservedSubtrees, snapshot.id, tree);
    complete(tree, existing, snapshot);
    return existing;
  }
  const compoundControl =
    (snapshot.kind === "checkbox" || snapshot.kind === "radio") &&
    snapshot.state.content.text !== undefined;
  const element = elementFor(snapshot.kind, compoundControl, snapshot.state.content);
  if (snapshot.kind === "window-body") element.classList.add(WINDOW_BODY_HOST_CLASS);
  if (snapshot.kind in WINDOW_FRAME_HOST_CLASS)
    element.classList.add(windowFrameHostClass(snapshot.kind as WindowFrameHostKind));
  if (snapshot.kind === "window-resize") paintResizeGrip(element);
  const desktopSurface =
    snapshot.kind === "surface" && snapshot.state.content.surface?.marker === "desktop";
  if (snapshot.kind === "surface")
    element.classList.add(desktopSurface ? DESKTOP_HOST_CLASS : SURFACE_HOST_CLASS);
  if (snapshot.state.paint.recipe === "desktop-icon")
    element.classList.add(DESKTOP_ICON_HOST_CLASS);
  if (snapshot.kind === "screensaver-backdrop") element.id = "saver-backdrop";
  if (snapshot.kind === "preview-stamp") element.id = "preview-stamp";
  if (snapshot.kind === "desktop-icon-label") element.dataset.role = "name";
  if (snapshot.kind === "icon-grid-label") element.dataset.role = "name";
  if (snapshot.kind === "selection-marquee") element.dataset.yoreSystem = "selection-marquee";
  if (snapshot.kind === "popover") element.classList.add("yore-popup");
  const surface = snapshot.kind === "surface" ? snapshot.state.content.surface : undefined;
  if (snapshot.kind === "surface" && !desktopSurface) {
    element.classList.add("yore-popup");
    if (surface?.marker === "context-menu") element.classList.add("yore-context-menu");
  }
  const contentRoot =
    surface?.shadow || snapshot.kind === "window-body"
      ? element.attachShadow({ mode: "open" })
      : null;
  const documentRoot =
    snapshot.kind === "html-document" ? element.attachShadow({ mode: "open" }) : null;
  const attachment: Attachment = {
    id: snapshot.id,
    kind: snapshot.kind,
    checkIsolationApplied: false,
    element,
    controlElement: compoundControl ? element.querySelector<HTMLInputElement>("input") : null,
    contentElement: compoundControl ? element.querySelector<HTMLElement>("span") : null,
    contentRoot,
    windowFrame: snapshot.state.content.windowFrame
      ? new DomWindowFrameAttachment(element, snapshot.state.content.windowFrame, (event) => {
          tree.events({ type: "window-frame", id: snapshot.id, event });
        })
      : null,
    windowBody: null,
    windowContent: null,
    surfaceBackdropRestore: undefined,
    documentRoot,
    documentStyles: null,
    documentResources: [],
    documentPopover: null,
    documentPopoverElement: null,
    richText: null,
    richTextProfile: null,
    codeEditor: null,
    engineSurface: null,
    terminalSurface: null,
    sheetSurface: null,
    slideSurface: null,
    slidePaintLayer: null,
    slideObjectView: null,
    vectorCanvasSurface: null,
    assistantCharacter: null,
    canvasSurface: null,
    cameraSource: null,
    wasm4Console: null,
    flashConsole: null,
    pdfViewerSurface: null,
    capabilityFocus: null,
    autoGrowRows: null,
    capabilityDisposers: [],
    parent: null,
    children: [],
    iconClass: null,
    glyphSpec: null,
    tooltipText: null,
    tooltipDispose: null,
    interactions: {},
    visibilityObserver: null,
    fileDragDisposer: null,
    fileDragBlobUrl: null,
    titleLabelEditCancel: null,
  };
  tree.attachments.set(snapshot.id, attachment);
  tree.elements.set(attachment.element, snapshot.id);
  realizedWidgetIds.set(attachment.element, snapshot.id);
  if (attachment.windowFrame) {
    registerDomWindowEffectIdentity(windowHandle(attachment.element), snapshot.id);
  }
  if (contentRoot) {
    if (snapshot.kind === "window-body") {
      const style = document.createElement("style");
      style.dataset.yoreWidgetBase = "";
      style.textContent = RETAINED_CSS;
      const windowContent = document.createElement("div");
      windowContent.dataset.yoreWindowContent = "";
      applyLayout(windowContent, WINDOW_BODY_LAYOUT);
      contentRoot.append(style, windowContent);
      attachment.windowContent = windowContent;
      tree.elements.set(windowContent, snapshot.id);
      applyWindowBodyStyles(attachment);
    }
    tree.surfaceRoots.add(contentRoot);
    const routeDisposers: Array<() => void> = [];
    installEventRouting(tree, contentRoot, false, routeDisposers);
    attachment.capabilityDisposers.push(() => {
      for (const dispose of routeDisposers) dispose();
      tree.surfaceRoots.delete(contentRoot);
    });
  }
  if (snapshot.kind === "code-editor") {
    const state = snapshot.state.content.codeEditor;
    if (!state) throw new Error("retained code editor requires initial state");
    const surface = new CodeEditorSurface(
      attachment.element,
      state,
      {
        onChange: (document, userEdit) => {
          tree.events({
            type: "code-editor-change",
            id: attachment.id,
            document,
            userEdit,
          });
        },
        onSelectionChange: (selection) => {
          tree.events({
            type: "code-editor-selection",
            id: attachment.id,
            selection,
          });
        },
        onFocus: () => {
          tree.events({ type: "code-editor-focus", id: attachment.id });
        },
        onToggleBreakpoint: (line) => {
          tree.events({ type: "code-editor-breakpoint", id: attachment.id, line });
        },
        onBreakpointsMoved: (lines) => {
          tree.events({ type: "code-editor-breakpoints-moved", id: attachment.id, lines });
        },
        onHover: (hover) => {
          tree.events({ type: "code-editor-hover", id: attachment.id, hover });
        },
        onDataTipLink: (line, col) => {
          tree.events({ type: "code-editor-data-tip-link", id: attachment.id, line, col });
        },
        onCompletionChange: (open) => {
          tree.events({ type: "code-editor-completion", id: attachment.id, open });
        },
        onCodeAction: (line, bounds) => {
          tree.events({ type: "code-editor-code-action", id: attachment.id, line, bounds });
        },
        onSubmit: (document) => {
          tree.events({ type: "code-editor-submit", id: attachment.id, document });
        },
        onHistory: (direction) => {
          tree.events({ type: "code-editor-history", id: attachment.id, direction });
        },
      },
      (request) => {
        if (!tree.inputs.editing)
          throw new Error("DOM code editor requires shared editing ownership");
        return tree.inputs.editing(attachment.id, request);
      },
      {
        prepareNavigation: tree.inputs.prepareEditingNavigation
          ? (session, right, extend) =>
              tree.inputs.prepareEditingNavigation!(attachment.id, session, right, extend)
          : undefined,
        retire: tree.inputs.retireEditingWork,
        preparePointer: tree.inputs.prepareEditingPointer
          ? (session, offset) => tree.inputs.prepareEditingPointer!(attachment.id, session, offset)
          : undefined,
      },
    );
    attachment.codeEditor = surface;
    attachment.capabilityFocus = () => void surface.command({ type: "focus" });
    attachment.capabilityDisposers.push(() => surface.dispose());
  }
  if (snapshot.kind === "sheet") {
    const state = snapshot.state.content.sheet;
    if (!state) throw new Error("sheet requires initial state");
    const surface = new DomSheetSurface(attachment.element, state, {
      onSelectionChange: (change) => {
        tree.events({
          type: "sheet-selection-change",
          id: attachment.id,
          change,
        });
      },
      onCellCommit: (commit) => {
        tree.events({ type: "sheet-cell-commit", id: attachment.id, commit });
      },
      onResize: (resize) => {
        tree.events({ type: "sheet-resize", id: attachment.id, resize });
      },
      onImageAction: (action) => {
        tree.events({ type: "sheet-image-action", id: attachment.id, action });
      },
      onClear: (clear) => {
        tree.events({ type: "sheet-clear", id: attachment.id, clear });
      },
      onFill: (fill) => {
        tree.events({ type: "sheet-fill", id: attachment.id, fill });
      },
      onHistory: (action) => {
        const response = tree.events({
          type: "sheet-history",
          id: attachment.id,
          action,
        });
        return response.type === "consume" || response.type === "prevent-default";
      },
    });
    attachment.sheetSurface = surface;
    attachment.capabilityDisposers.push(() => surface.dispose());
  }
  if (snapshot.kind === "slide-object" && snapshot.state.content.slideObject) {
    const view = new DomSlideObjectView(
      attachment.element,
      snapshot.state.content.slideObject,
      (edit) => {
        tree.events({ type: "slide-text-edit", id: attachment.id, edit });
      },
    );
    attachment.slideObjectView = view;
    attachment.capabilityDisposers.push(() => view.dispose());
  }
  if (snapshot.kind === "slide-paint-layer" && snapshot.state.content.slidePaintLayer) {
    const surface = new DomSlidePaintLayer(
      attachment.element,
      snapshot.state.content.slidePaintLayer,
      (change) => {
        tree.events({ type: "slide-paint-layer-change", id: attachment.id, change });
      },
    );
    attachment.slidePaintLayer = surface;
    attachment.capabilityDisposers.push(() => surface.dispose());
  }
  if (snapshot.kind === "slide") {
    const state = snapshot.state.content.slide;
    if (!state) throw new Error("slide requires initial state");
    const surface = new DomSlideSurface(attachment.element, state, {
      onPlayLink: (link) => {
        tree.events({ type: "slide-play-link", id: attachment.id, link });
      },
      onPlayNavigation: (navigation) => {
        tree.events({
          type: "slide-play-navigation",
          id: attachment.id,
          navigation,
        });
      },
      onPlayStop: (stop) => {
        tree.events({ type: "slide-play-stop", id: attachment.id, stop });
      },
    });
    attachment.slideSurface = surface;
    attachment.capabilityDisposers.push(() => surface.dispose());
  }
  if (snapshot.kind === "vector-canvas") {
    const state = snapshot.state.content.vectorCanvas;
    if (!state) throw new Error("vector canvas requires initial state");
    const surface = new VectorCanvasSurface(attachment.element, state, {
      onPointer: (sample) =>
        tree.events({
          type: "vector-canvas-pointer",
          id: attachment.id,
          sample,
        }),
      onDoubleClick: (click) =>
        tree.events({
          type: "vector-canvas-double-click",
          id: attachment.id,
          click,
        }),
      onTextEdit: (edit) =>
        tree.events({
          type: "vector-canvas-text-edit",
          id: attachment.id,
          edit,
        }),
    });
    attachment.vectorCanvasSurface = surface;
    attachment.capabilityDisposers.push(() => surface.dispose());
  }
  if (snapshot.kind === "engine-surface") {
    const state = snapshot.state.content.engineSurface;
    if (!state) throw new Error("retained engine surface requires initial state");
    const surface = new EngineSurface(attachment.element, state, {
      onStatus: (message) => {
        tree.events({
          type: "engine-surface-status",
          id: attachment.id,
          message,
        });
      },
      onLocation: (location, change) => {
        tree.events({
          type: "engine-surface-location",
          id: attachment.id,
          location,
          change,
        });
      },
      onTitle: (title) => {
        tree.events({ type: "engine-surface-title", id: attachment.id, title });
      },
      onNewWindow: (url) => {
        tree.events({
          type: "engine-surface-new-window",
          id: attachment.id,
          url,
        });
      },
    });
    attachment.engineSurface = surface;
    attachment.capabilityDisposers.push(() => surface.dispose());
  }
  if (snapshot.kind === "terminal-surface") {
    const state = snapshot.state.content.terminalSurface;
    if (!state) throw new Error("retained terminal surface requires initial state");
    const events: TerminalSurfaceEvents = {
      onSearch: (result) => {
        tree.events({ type: "terminal-search", id: attachment.id, result });
      },
      onData: (bytes) => {
        tree.events({ type: "terminal-data", id: attachment.id, bytes });
      },
      onResize: (size) => {
        tree.events({ type: "terminal-resize", id: attachment.id, size });
      },
      onReady: (size) => {
        tree.events({ type: "terminal-ready", id: attachment.id, size });
      },
      onError: (message) => {
        tree.events({ type: "terminal-error", id: attachment.id, message });
      },
      onTitle: (title) => {
        tree.events({ type: "terminal-title", id: attachment.id, title });
      },
      onBell: () => {
        tree.events({ type: "terminal-bell", id: attachment.id });
      },
      onCwd: (path) => {
        tree.events({ type: "terminal-cwd", id: attachment.id, path });
      },
      onClipboard: (text) => {
        tree.events({ type: "terminal-clipboard", id: attachment.id, text });
      },
      onNotification: (notification) => {
        tree.events({
          type: "terminal-notification",
          id: attachment.id,
          notification,
        });
      },
      onLink: (url) => {
        tree.events({ type: "terminal-link", id: attachment.id, url });
      },
      onMarks: (marks) => {
        tree.events({ type: "terminal-marks", id: attachment.id, marks });
      },
      onViewport: (viewport) => {
        tree.events({ type: "terminal-viewport", id: attachment.id, viewport });
      },
      onKey: (key) => {
        const response = tree.events({
          type: "terminal-key",
          id: attachment.id,
          key,
        });
        return response.type !== "consume" && response.type !== "prevent-default";
      },
    };
    const lease = terminalSurfaceLeases.get(attachment.id);
    const surface = lease?.surface ?? new TerminalSurface(attachment.element, state, events);
    if (lease) {
      surface.rebind(attachment.element, events);
      lease.owner = attachment;
    } else {
      terminalSurfaceLeases.set(attachment.id, { surface, owner: attachment });
    }
    attachment.terminalSurface = surface;
    attachment.capabilityFocus = () => void surface.command({ type: "focus" });
    attachment.capabilityDisposers.push(() => {
      const current = terminalSurfaceLeases.get(attachment.id);
      if (current?.owner !== attachment) return;
      terminalSurfaceLeases.delete(attachment.id);
      surface.dispose();
    });
  }
  if (snapshot.kind === "wasm4-console") {
    const surface = createWasm4ConsoleSurface(attachment.element, {
      onOpenFileRequested: () => {
        tree.events({ type: "wasm4-open-file", id: attachment.id });
      },
    });
    attachment.wasm4Console = surface;
    attachment.capabilityDisposers.push(() => surface.dispose());
  }
  if (snapshot.kind === "flash-console") {
    const surface = createFlashConsoleSurface(attachment.element, {
      onOpenFileRequested: () => {
        tree.events({ type: "flash-open-file", id: attachment.id });
      },
      onStatus: (message) => {
        tree.events({ type: "flash-status", id: attachment.id, message });
      },
      onState: (state) => {
        tree.events({ type: "flash-state", id: attachment.id, state });
      },
    });
    attachment.flashConsole = surface;
    attachment.capabilityDisposers.push(() => surface.dispose());
  }
  if (snapshot.kind === "assistant-character") {
    const state = snapshot.state.content.assistantCharacter;
    if (!state) throw new Error("retained assistant character requires initial state");
    const surface = new AssistantCharacterSurface(attachment.element, state);
    attachment.assistantCharacter = surface;
    attachment.capabilityDisposers.push(() => surface.dispose());
  }
  if (snapshot.kind === "canvas" && attachment.element instanceof HTMLCanvasElement) {
    const state = snapshot.state.content.canvasSurface;
    if (!state) throw new Error("retained canvas requires initial surface state");
    validateCanvasSceneState(state.profile, snapshot.state.content.canvasScene);
    const surface = new DomCanvasSurface(
      attachment.element,
      state,
      (locked) => {
        tree.events({ type: "canvas-pointer-lock", id: attachment.id, locked });
      },
      () => tree.events({ type: "canvas-worker-frame", id: attachment.id }),
      (frameId) => applicationWindowElement(frameId as WidgetId),
      tree.loadCanvasKit,
    );
    attachment.canvasSurface = surface;
    attachment.capabilityDisposers.push(() => surface.dispose());
  }
  if (snapshot.kind === "media-player" && attachment.element instanceof HTMLMediaElement) {
    const media = attachment.element;
    const finite = (value: number): number => (Number.isFinite(value) ? value : 0);
    const reportTime = () => {
      tree.events({
        type: "media-time",
        id: attachment.id,
        currentTime: finite(media.currentTime),
        duration: finite(media.duration),
      });
    };
    const reportLoaded = () => {
      tree.events({ type: "media-loaded", id: attachment.id });
      reportTime();
    };
    const reportPlaying = () => {
      tree.events({ type: "media-playing", id: attachment.id, playing: true });
    };
    const reportStopped = () => {
      tree.events({ type: "media-playing", id: attachment.id, playing: false });
    };
    media.addEventListener("loadedmetadata", reportLoaded);
    media.addEventListener("timeupdate", reportTime);
    media.addEventListener("play", reportPlaying);
    media.addEventListener("pause", reportStopped);
    media.addEventListener("ended", reportStopped);
    attachment.capabilityDisposers.push(() => {
      media.removeEventListener("loadedmetadata", reportLoaded);
      media.removeEventListener("timeupdate", reportTime);
      media.removeEventListener("play", reportPlaying);
      media.removeEventListener("pause", reportStopped);
      media.removeEventListener("ended", reportStopped);
      media.pause();
      media.removeAttribute("src");
    });
  }
  if (
    snapshot.kind === "media-player" &&
    snapshot.state.content.cameraSource &&
    attachment.element instanceof HTMLVideoElement
  ) {
    const source = new CameraSource(attachment.element);
    attachment.cameraSource = source;
    attachment.capabilityDisposers.push(() => source.dispose());
  }
  if (snapshot.kind === "image" && attachment.element instanceof HTMLImageElement) {
    const image = attachment.element;
    const onLoad = () => tree.events({ type: "image-load", id: attachment.id });
    const onError = () => tree.events({ type: "image-error", id: attachment.id });
    image.addEventListener("load", onLoad);
    image.addEventListener("error", onError);
    attachment.capabilityDisposers.push(() => {
      image.removeEventListener("load", onLoad);
      image.removeEventListener("error", onError);
    });
  }
  if (snapshot.kind === "web-view" && attachment.element instanceof HTMLIFrameElement) {
    const frame = attachment.element;
    const onLoad = () => {
      tree.events({ type: "web-view-load", id: attachment.id });
    };
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== location.origin || event.source !== frame.contentWindow) return;
      if (isWebViewMessage(event.data)) {
        tree.events({
          type: "web-view-message",
          id: attachment.id,
          message: event.data,
        });
      }
    };
    frame.addEventListener("load", onLoad);
    window.addEventListener("message", onMessage);
    attachment.capabilityDisposers.push(() => {
      frame.removeEventListener("load", onLoad);
      window.removeEventListener("message", onMessage);
    });
    attachment.capabilityDisposers.push(
      wireIframeNav(attachment.element, {
        onLink: (href) => {
          tree.events({
            type: "web-view-navigation",
            id: attachment.id,
            navigation: { type: "link", href },
          });
        },
        onPost: (fields, action) => {
          tree.events({
            type: "web-view-navigation",
            id: attachment.id,
            navigation: { type: "form", verb: "POST", fields, action },
          });
        },
        onGet: (fields, action) => {
          tree.events({
            type: "web-view-navigation",
            id: attachment.id,
            navigation: { type: "form", verb: "GET", fields, action },
          });
        },
      }),
    );
  }
  if (snapshot.kind === "rich-text-editor") {
    const profile = snapshot.state.content.richTextProfile;
    if (!profile) throw new Error("retained rich-text editor requires a profile");
    attachment.richTextProfile = profile;
    const allowCustomLink = (href: string): boolean => {
      const response = tree.events({
        type: "rich-text-url-policy",
        id: attachment.id,
        href,
      });
      return response.type === "rich-text-url-policy" && response.allowed;
    };
    const surface = attachRichText(attachment.element, richTextOptions(profile, allowCustomLink));
    attachment.richText = surface;
    if (!tree.inputs.attachRichEditing) throw new Error("Shared rich editing host is unavailable");
    surface.attachSharedOwner();
    const owner = tree.inputs.attachRichEditing(attachment.id, (value, signal) =>
      surface.preparePresentation(value, signal),
    );
    const reportFailure = (error: unknown) => {
      console.error("[rich-editor] editing failed:", error);
      tree.events({ type: "rich-text-error", id: attachment.id, error });
    };
    surface.attachSharedInput(owner, reportFailure);
    void owner.open("").catch(reportFailure);
    attachment.capabilityFocus = () => surface.focus();
    attachment.capabilityDisposers.push(
      surface.onInput((sample) => {
        tree.events({ type: "rich-text-input", id: attachment.id, sample });
      }),
      surface.onPaste((sample) => {
        const response = tree.events({
          type: "rich-text-paste",
          id: attachment.id,
          sample,
        });
        return response.type === "rich-text-paste" ? response.verdict : "default";
      }),
      surface.onSelectionChange((selection) => {
        tree.events({
          type: "rich-text-selection",
          id: attachment.id,
          selection,
        });
      }),
      surface.onLinkClick((href) => {
        const response = tree.events({
          type: "rich-text-link",
          id: attachment.id,
          href,
        });
        return response.type !== "ignored";
      }),
      surface.onContextMenu((sample) => {
        const response = tree.events({
          type: "rich-text-context-menu",
          id: attachment.id,
          sample: { ...sample, embed: sample.embed ? retainedEmbedInfo(sample.embed) : null },
        });
        return response.type !== "ignored";
      }),
      surface.onEmbedClick((embed) => {
        tree.events({
          type: "rich-text-embed",
          id: attachment.id,
          embed: embed ? retainedEmbed(embed) : null,
        });
      }),
      surface.onEmbedGeometry((geometry) => {
        tree.events({
          type: "rich-text-embed-geometry",
          id: attachment.id,
          geometry,
        });
      }),
      () => surface.dispose(),
    );
  }
  complete(tree, attachment, snapshot);
  return attachment;
}

function placeBefore(parent: Node, child: HTMLElement, before: ChildNode | null): void {
  // moveBefore preserves focus/fullscreen/popover state, but the platform only
  // permits its atomic path once both nodes participate in a live document.
  if (
    parent instanceof HTMLElement &&
    parent.isConnected &&
    child.isConnected &&
    "moveBefore" in parent
  ) {
    (
      parent as HTMLElement & {
        moveBefore(child: Node, before: Node | null): void;
      }
    ).moveBefore(child, before);
  } else parent.insertBefore(child, before);
}

function projectSiblingPosition(element: HTMLElement, first: boolean, last: boolean): void {
  element.toggleAttribute("data-yore-first-sibling", first);
  element.toggleAttribute("data-yore-last-sibling", last);
}

function refreshSiblingPositions(tree: DomTree, parent: Attachment): void {
  parent.children.forEach((id, index) => {
    const child = tree.attachments.get(id);
    if (child)
      projectSiblingPosition(child.element, index === 0, index === parent.children.length - 1);
  });
}

function reconcileChildren(
  tree: DomTree,
  parent: Attachment,
  snapshots: readonly RenderSnapshot[],
  futureParents: ReadonlyMap<WidgetId, WidgetId>,
): void {
  const childParent: Node = parent.windowContent ?? parent.contentRoot ?? parent.element;
  const nextIds = snapshots.map((snapshot) => snapshot.id);
  const next = new Set(nextIds);
  for (const id of parent.children) {
    if (next.has(id)) continue;
    const child = tree.attachments.get(id);
    if (child) {
      if (futureParents.has(id)) continue;
      child.parent = null;
      projectSiblingPosition(child.element, false, false);
      child.element.remove();
    }
  }
  const realized = snapshots.map((snapshot) => realize(tree, snapshot));
  realized.forEach((child, index) =>
    projectSiblingPosition(child.element, index === 0, index === realized.length - 1),
  );
  const inline = realized.filter((child) => child.kind !== "popover");
  let before: ChildNode | null = null;
  for (let index = inline.length - 1; index >= 0; index--) {
    const child = inline[index];
    if (child.element.parentNode !== childParent || child.element.nextSibling !== before) {
      placeBefore(childParent, child.element, before);
    }
    before = child.element;
  }
  const portaled = realized.filter((child) => child.kind === "popover");
  if (portaled.length > 0) {
    const portalRoot = ensurePortalRoot(tree);
    before = null;
    for (let index = portaled.length - 1; index >= 0; index--) {
      const child = portaled[index];
      if (child.element.parentNode !== portalRoot || child.element.nextSibling !== before) {
        placeBefore(portalRoot, child.element, before);
      }
      before = child.element;
    }
  }
  for (const child of realized) {
    if (child.parent !== null && child.parent !== parent.id) {
      const oldParent = tree.attachments.get(child.parent);
      if (oldParent) {
        oldParent.children = oldParent.children.filter((id) => id !== child.id);
        refreshSiblingPositions(tree, oldParent);
      }
    }
    child.parent = parent.id;
  }
  parent.children = nextIds;
}

function forget(tree: DomTree, id: WidgetId, preserve = false): void {
  const attachment = tree.attachments.get(id);
  if (!attachment) return;
  if (preserve) preserveTerminalSurface(attachment);
  for (const child of attachment.children) forget(tree, child, preserve);
  attachment.tooltipDispose?.();
  attachment.tooltipDispose = null;
  attachment.fileDragDisposer?.();
  attachment.fileDragDisposer = null;
  if (attachment.fileDragBlobUrl) URL.revokeObjectURL(attachment.fileDragBlobUrl);
  attachment.fileDragBlobUrl = null;
  attachment.titleLabelEditCancel?.(false);
  attachment.titleLabelEditCancel = null;
  attachment.windowFrame?.dispose();
  for (const [pointerId, record] of tree.genericPointerCaptures) {
    if (record.attachment !== attachment) continue;
    tree.genericPointerCaptures.delete(pointerId);
    if (attachment.element.hasPointerCapture(pointerId))
      attachment.element.releasePointerCapture(pointerId);
  }
  for (const [pointerId, track] of tree.drags) {
    if (track.attachment !== attachment) continue;
    tree.drags.delete(pointerId);
    if (attachment.element.hasPointerCapture(pointerId))
      attachment.element.releasePointerCapture(pointerId);
  }
  for (const [pointerId, pending] of tree.nativeButtonPointers) {
    if (pending.attachment === attachment) tree.nativeButtonPointers.delete(pointerId);
  }
  attachment.nativeButtonPointerOperations?.clear();
  attachment.nativeButtonKeyOperation = undefined;
  attachment.nativeButtonProgrammaticOperation = undefined;
  for (const [pointerId, pending] of tree.nativeCheckPointers) {
    if (pending.attachment === attachment) tree.nativeCheckPointers.delete(pointerId);
  }
  attachment.nativeCheckPointerOperations?.clear();
  attachment.nativeCheckKeyOperation = undefined;
  attachment.nativeCheckProgrammaticOperation = undefined;
  const checkSettlement = attachment.nativeCheckSettlement;
  if (checkSettlement?.timer !== null && checkSettlement?.timer !== undefined)
    clearTimeout(checkSettlement.timer);
  attachment.nativeCheckSettlement = undefined;
  for (const pending of attachment.nativeSliderOperations?.values() ?? []) {
    if (pending.timer !== null) clearTimeout(pending.timer);
  }
  attachment.nativeSliderOperations?.clear();
  attachment.nativeSliderPointers?.clear();
  attachment.nativeSliderKeyDefault = undefined;
  attachment.nativeSliderLastInput = undefined;
  for (const dispose of attachment.capabilityDisposers.splice(0)) dispose();
  attachment.visibilityObserver?.disconnect();
  attachment.visibilityObserver = null;
  tree.resizeObserver.unobserve(attachment.element);
  attachment.element.remove();
  if (attachment.windowContent) tree.elements.delete(attachment.windowContent);
  tree.elements.delete(attachment.element);
  realizedWidgetIds.delete(attachment.element);
  tree.attachments.delete(id);
  tree.forwarded.delete(id);
  for (const other of mountedTrees) if (other.forwarded.size) other.forwarded.delete(id);
}

function retainedEmbedInfo(embed: EmbedInfo): RichTextEmbedInfo {
  if (embed.kind !== "fancytext" && embed.kind !== "clipart") {
    throw new Error(`unsupported retained rich-text embed kind: ${embed.kind}`);
  }
  return { id: embed.id, kind: embed.kind, from: embed.from, rect: embed.rect };
}

function retainedEmbed(embed: EmbedInfo & { readonly double?: boolean }): RichTextEmbedInfo & {
  readonly double: boolean;
} {
  return { ...retainedEmbedInfo(embed), double: embed.double === true };
}

function codeEditorCommand(attachment: Attachment, action: CodeEditorAction) {
  const surface = attachment.codeEditor;
  if (!surface) throw new Error("code-editor command requires a code-editor capability");
  return surface.command(action);
}

function engineSurfaceCommand(attachment: Attachment, action: EngineSurfaceAction): void {
  const surface = attachment.engineSurface;
  if (!surface) throw new Error("engine-surface command requires an engine-surface capability");
  surface.command(action);
}

function terminalSurfaceCommand(
  attachment: Attachment,
  action: TerminalSurfaceAction,
): RenderResult {
  const surface = attachment.terminalSurface;
  if (!surface) throw new Error("terminal-surface command requires a terminal capability");
  const value = surface.command(action);
  if (action.type === "fit" && value) {
    return { type: "terminal-size", size: value as TerminalSurfaceSize };
  }
  if (action.type === "read-marks") {
    return { type: "terminal-marks", marks: value as readonly TerminalMark[] };
  }
  if (action.type === "read-viewport") {
    return { type: "terminal-viewport", viewport: value as TerminalViewport };
  }
  return { type: "none" };
}

function cameraSourceCommand(
  tree: DomTree,
  attachment: Attachment,
  action: CameraSourceAction,
): RenderResult {
  const source = attachment.cameraSource;
  if (!source) throw new Error("camera-source command requires a camera-source capability");
  if (action.type === "frame") return { type: "camera-frame", frame: source.frame() };
  if (action.type === "stop") {
    source.stop();
    return { type: "none" };
  }
  const { requestId, constraints } = action;
  void source.start(constraints).then(
    () => {
      tree.events({
        type: "camera-start-result",
        id: attachment.id,
        requestId,
        error: null,
      });
    },
    (error: unknown) => {
      tree.events({
        type: "camera-start-result",
        id: attachment.id,
        requestId,
        error: {
          name: error instanceof Error ? error.name : "Error",
          message: error instanceof Error ? error.message : String(error),
        },
      });
    },
  );
  return { type: "none" };
}

function wasm4ConsoleCommand(attachment: Attachment, action: Wasm4ConsoleAction): void {
  const surface = attachment.wasm4Console;
  if (!surface) throw new Error("WASM-4 console command requires a WASM-4 capability");
  if (action.type === "show-error") {
    surface.showError(action.message);
    return;
  }
  void surface.openCart(action.bytes, action.diskName);
}

function flashConsoleCommand(attachment: Attachment, action: FlashConsoleAction): void {
  const surface = attachment.flashConsole;
  if (!surface) throw new Error("Flash console command requires a Flash capability");
  surface.command(action);
}

function pdfViewerSurfaceCommand(
  tree: DomTree,
  pages: Attachment,
  thumbnailsId: WidgetId,
): PdfViewerSurface {
  if (pages.kind !== "pdf-pages") {
    throw new Error("PDF viewer surface command requires a PDF pages widget");
  }
  if (pages.pdfViewerSurface) return pages.pdfViewerSurface;
  const thumbnails = attachment(tree, thumbnailsId);
  if (thumbnails.kind !== "pdf-thumbnails") {
    throw new Error("PDF viewer surface command requires a PDF thumbnails widget");
  }
  const surface = createPdfPageHost(pages.element, thumbnails.element);
  pages.pdfViewerSurface = surface;
  pages.capabilityDisposers.push(() => surface.disconnectObservers());
  return surface;
}

function richTextCommand(
  attachment: Attachment,
  action: RichTextAction,
): { readonly type: "rich-text"; readonly result: RichTextResult } | { readonly type: "none" } {
  const surface = attachment.richText;
  const profile = attachment.richTextProfile;
  if (!surface || !profile) throw new Error("rich-text command requires a rich-text attachment");
  switch (action.type) {
    case "checkpoint-html":
      return {
        type: "rich-text",
        result: {
          type: "string-task",
          value: surface.checkpointHtml(action.standalone),
        },
      };
    case "checkpoint-nodes":
      return {
        type: "rich-text",
        result: { type: "nodes-task", value: surface.checkpointNodes() },
      };
    case "read-html":
      return {
        type: "rich-text",
        result: { type: "string", value: surface.getHtml() },
      };
    case "read-standalone-html":
      return {
        type: "rich-text",
        result: { type: "string", value: surface.getStandaloneHtml() },
      };
    case "text-color":
      surface.textColor(action.color);
      return { type: "none" };
    case "load-html":
      return {
        type: "rich-text",
        result: { type: "string-task", value: surface.loadHtml(action.html) },
      };
    case "history-action":
      return {
        type: "rich-text",
        result: { type: "string-task", value: surface.historyAction(action.action) },
      };
    case "read-history":
      return { type: "rich-text", result: { type: "history", value: surface.history() } };
    case "receive-html":
      return {
        type: "rich-text",
        result: { type: "string-task", value: surface.receiveHtml(action.html) },
      };
    case "set-html":
      surface.setHtml(action.html);
      return { type: "none" };
    case "set-document":
      surface.setHtml(documentHtml(action.blocks));
      return { type: "none" };
    case "read-document": {
      const body = new DOMParser().parseFromString(surface.getHtml(), "text/html").body;
      return { type: "rich-text", result: { type: "document", value: readDocument(body) } };
    }
    case "read-offset-text":
      return {
        type: "rich-text",
        result: { type: "string", value: surface.getText() },
      };
    case "read-plain-text":
      return {
        type: "rich-text",
        result: { type: "string", value: surface.plainText() },
      };
    case "read-length":
      return {
        type: "rich-text",
        result: { type: "number", value: surface.length() },
      };
    case "read-nodes":
      return {
        type: "rich-text",
        result: { type: "nodes", value: surface.getNodes() },
      };
    case "read-selection":
      return {
        type: "rich-text",
        result: { type: "selection", value: surface.selection() },
      };
    case "set-selection":
      surface.select(action.selection);
      return { type: "none" };
    case "read-selected-text":
      return {
        type: "rich-text",
        result: { type: "string", value: surface.selectedText() },
      };
    case "format":
      surface.format(action.command, action.value);
      return { type: "none" };
    case "read-format-state": {
      const state = surface.formatState(action.commands);
      return {
        type: "rich-text",
        result: {
          type: "format-state",
          value: {
            active: new Set(action.commands.filter((command) => state.active.has(command))),
            block: state.block,
          },
        },
      };
    }
    case "insert-inline":
      return {
        type: "rich-text",
        result: { type: "string-task", value: surface.insertInline(action.html, action.at) },
      };
    case "read-link":
      return {
        type: "rich-text",
        result: { type: "link", value: surface.linkAt(action.at) },
      };
    case "set-link":
      return {
        type: "rich-text",
        result: {
          type: "string-task",
          value: surface.setLink(action.range, { href: action.href, text: action.text }),
        },
      };
    case "set-highlights":
      surface.setHighlights(action.ranges, action.activeIndex);
      return { type: "none" };
    case "clear-highlights":
      surface.clearHighlights();
      return { type: "none" };
    case "reveal-highlight":
      surface.revealHighlight(action.index);
      return { type: "none" };
    case "replace-ranges":
      return {
        type: "rich-text",
        result: { type: "string-task", value: surface.replaceRanges(action.ranges, action.text) },
      };
    case "replace-range":
      surface.replaceRange(action.range, action.text);
      return { type: "none" };
    case "paste-text":
      return {
        type: "rich-text",
        result: { type: "string-task", value: surface.pasteText(action.text, action.range) },
      };
    case "read-selected-embed": {
      const embed = surface.selectedEmbed();
      return {
        type: "rich-text",
        result: { type: "embed", value: embed ? retainedEmbed(embed) : null },
      };
    }
    case "read-embed-rect":
      return {
        type: "rich-text",
        result: { type: "rect", value: surface.embedRect(action.embedId) },
      };
    case "read-embed-layout": {
      const value = surface.embedStyle(action.embedId, "float");
      return {
        type: "rich-text",
        result: {
          type: "string",
          value: value === "left" || value === "right" ? value : "inline",
        },
      };
    }
    case "read-embed-attribute":
      return {
        type: "rich-text",
        result: {
          type: "nullable-string",
          value: surface.embedAttr(action.embedId, action.name),
        },
      };
    case "replace-embed": {
      const value = surface.replaceEmbed(action.embedId, action.html);
      return { type: "rich-text", result: { type: "nullable-string-task", value } };
    }
    case "remove-embed":
      return {
        type: "rich-text",
        result: { type: "string-task", value: surface.removeEmbed(action.embedId) },
      };
    case "select-embed":
      surface.setEmbedSelected(action.embedId);
      return { type: "none" };
    case "set-embed-layout":
      return {
        type: "rich-text",
        result: {
          type: "string-task",
          value: surface.setEmbedLayout(action.embedId, action.layout),
        },
      };
    case "set-editable":
      surface.setEditable(action.editable);
      return { type: "none" };
    case "focus":
      surface.focus();
      return { type: "none" };
    case "read-host-rect":
      return {
        type: "rich-text",
        result: { type: "rect", value: surface.hostRect() },
      };
    case "export-pdf":
      return {
        type: "rich-text",
        result: {
          type: "bytes-task",
          value: pdfBytesFromTallElement(surface.contentHost(), {
            background: "#ffffff",
          }),
        },
      };
  }
}

function attachment(tree: DomTree, id: WidgetId): Attachment {
  const found = tree.attachments.get(id);
  if (!found) throw new Error(`retained DOM attachment ${id} is unavailable`);
  return found;
}

/** Authored WindowBody overflow lives on its private inner content node. The
 * outer host remains the frame viewport and public measurement target. */
function scrollOwner(attachment: Attachment): HTMLElement {
  return attachment.windowContent ?? attachment.element;
}

/** Scroll offsets for this element and its ancestors, before and after a command. */
function scrollOffsetSnapshot(element: HTMLElement): number[] {
  const offsets: number[] = [];
  for (let node: HTMLElement | null = element; node; node = node.parentElement)
    offsets.push(node.scrollTop, node.scrollLeft);
  return offsets;
}

function scrollOffsetsMoved(before: readonly number[], after: readonly number[]): boolean {
  if (before.length !== after.length) return true;
  for (let index = 0; index < before.length; index++)
    if (before[index] !== after[index]) return true;
  return false;
}

function eventAttachment(tree: DomTree, event: Event): Attachment | null {
  for (const value of event.composedPath()) {
    if (!(value instanceof Element)) continue;
    const id = tree.elements.get(value);
    if (id !== undefined) return tree.attachments.get(id) ?? null;
  }
  return null;
}

function clickAttachment(tree: DomTree, event: Event): Attachment | null {
  const nodes: (Attachment | null)[] = [];
  for (const value of event.composedPath()) {
    if (!(value instanceof Element)) continue;
    const id = tree.elements.get(value);
    if (id !== undefined) nodes.push(tree.attachments.get(id) ?? null);
  }
  const index = clickRouteIndex(
    nodes.map((node) =>
      node
        ? {
            press: Boolean(node.interactions.press),
            check: node.kind === "checkbox" || node.kind === "radio",
          }
        : null,
    ),
  );
  return index >= 0 ? (nodes[index] ?? null) : null;
}

/** The nearest retained widget on the event's path. */
function ownerAttachment(tree: DomTree, event: Event): Attachment | null {
  for (const value of event.composedPath()) {
    if (!(value instanceof Element)) continue;
    const id = tree.elements.get(value);
    if (id === undefined) continue;
    const candidate = tree.attachments.get(id);
    if (candidate) return candidate;
  }
  return null;
}

function interactionAttachment(
  tree: DomTree,
  event: Event,
  interaction: keyof InteractionState,
): Attachment | null {
  for (const value of event.composedPath()) {
    if (!(value instanceof Element)) continue;
    const id = tree.elements.get(value);
    if (id === undefined) continue;
    const candidate = tree.attachments.get(id);
    if (candidate?.interactions[interaction]) return candidate;
  }
  return interaction === "drag" || interaction === "pointer"
    ? desktopBackgroundAttachment(tree, event)
    : null;
}

function desktopBackgroundAttachment(tree: DomTree, event: Event): Attachment | null {
  const root = tree.attachments.get(tree.rootId);
  return root?.element.classList.contains(DESKTOP_HOST_CLASS) &&
    isDesktopBackgroundTarget(event.target)
    ? root
    : null;
}

function capabilityAttachment(
  tree: DomTree,
  event: Event,
  capability: "fileDragSource" | "fileDropTarget",
): Attachment | null {
  for (const value of event.composedPath()) {
    if (!(value instanceof Element)) continue;
    const id = tree.elements.get(value);
    if (id === undefined) continue;
    const candidate = tree.attachments.get(id);
    if (candidate?.interactions[capability]) return candidate;
  }
  return capability === "fileDropTarget" ? desktopBackgroundAttachment(tree, event) : null;
}

function pathAttachment(tree: DomTree, event: Event): Attachment | null {
  for (const value of event.composedPath()) {
    if (!(value instanceof Element)) continue;
    const id = tree.elements.get(value);
    if (id !== undefined) return tree.attachments.get(id) ?? null;
  }
  return null;
}

function retainedEventPath(tree: DomTree, event: Event): WidgetId[] {
  const path: WidgetId[] = [];
  for (let current = pathAttachment(tree, event); current; ) {
    path.push(current.id);
    current = current.parent === null ? null : (tree.attachments.get(current.parent) ?? null);
  }
  return path;
}

function pointerType(value: string): "mouse" | "touch" | "pen" | "unknown" {
  return value === "mouse" || value === "touch" || value === "pen" ? value : "unknown";
}

function modifiers(event: MouseEvent | KeyboardEvent): {
  shift: boolean;
  alt: boolean;
  ctrl: boolean;
  meta: boolean;
} {
  return {
    shift: event.shiftKey,
    alt: event.altKey,
    ctrl: event.ctrlKey,
    meta: event.metaKey,
  };
}

function rect(element: HTMLElement): {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
} {
  const bounds = element.getBoundingClientRect();
  return {
    left: bounds.left,
    top: bounds.top,
    right: bounds.right,
    bottom: bounds.bottom,
    width: bounds.width,
    height: bounds.height,
  };
}

function respond(event: Event, response: WidgetEventResponse): void {
  if (response.type === "ignored") return;
  if (response.type === "prevent-default" || response.type === "consume") event.preventDefault();
  if (response.type === "stop-propagation" || response.type === "consume") {
    event.stopPropagation();
  }
}

type EventRouteRoot = HTMLElement | ShadowRoot;

function listen(
  tree: DomTree,
  root: EventRouteRoot,
  type: string,
  listener: EventListener,
  capture = false,
  disposers?: Array<() => void>,
): void {
  const routed = (event: Event) => {
    // Composed events cross a Surface shadow boundary and are observed by the
    // document/tree root as well as the local root. Non-composed events (most
    // notably scroll) never escape, so each event is handled by the nearest
    // routing root exactly once.
    if (!shouldRouteAtRoot(event.composedPath(), root, tree.surfaceRoots)) return;
    listener(event);
  };
  root.addEventListener(type, routed, capture);
  (disposers ?? tree.routingDisposers ?? tree.listeners).push(() =>
    root.removeEventListener(type, routed, capture),
  );
}

function installEventRouting(
  tree: DomTree,
  root: EventRouteRoot,
  installGlobal = true,
  disposers: Array<() => void> = tree.listeners,
): void {
  const previousDisposers = tree.routingDisposers;
  tree.routingDisposers = disposers;
  // The pointer that made the press a click follows from. `click` is a plain
  // MouseEvent on engines that haven't adopted the PointerEvent click (older
  // WebKit — i.e. iPads), and it carries no pointerType there; reporting
  // "mouse" for a finger made touch-only affordances unreachable.
  let lastPressPointerType: "mouse" | "touch" | "pen" | "unknown" = "mouse";
  // Capture phase: a widget that stops the event must not leave this stale.
  // Recorded at the RELEASE too — a click follows its own pointerup, so a
  // second pointer going down mid-press (finger + trackpad) can't mislabel it.
  const recordPress: EventListener = (nativeEvent) => {
    lastPressPointerType = pointerType((nativeEvent as PointerEvent).pointerType);
  };
  listen(tree, root, "pointerdown", recordPress, true);
  listen(tree, root, "pointerup", recordPress, true);
  const clickPointerType = (event: MouseEvent): "mouse" | "touch" | "pen" | "unknown" =>
    typeof PointerEvent !== "undefined" && event instanceof PointerEvent
      ? pointerType(event.pointerType)
      : // detail 0 = keyboard/programmatic activation, no pointer involved.
        event.detail === 0
        ? "mouse"
        : lastPressPointerType;
  listen(tree, root, "click", (nativeEvent) => {
    const event = nativeEvent as MouseEvent;
    const retainedPath = retainedEventPath(tree, event);
    for (const value of event.composedPath()) {
      if (!(value instanceof Element)) continue;
      const id = tree.elements.get(value);
      if (id === undefined || !tree.suppressedClicks.delete(id)) continue;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const popoverTarget = interactionAttachment(tree, event, "htmlPopoverDismiss");
    if (
      popoverTarget?.documentPopoverElement &&
      !event.composedPath().includes(popoverTarget.documentPopoverElement)
    ) {
      respond(event, tree.events({ type: "html-popover-dismiss", id: popoverTarget.id }));
    }
    const intentTarget = interactionAttachment(tree, event, "htmlIntent");
    if (intentTarget) {
      for (const value of event.composedPath()) {
        if (!(value instanceof Element)) continue;
        if (value === intentTarget.element) break;
        for (const attribute of value.attributes) {
          if (!attribute.name.startsWith("data-") || attribute.name.startsWith("data-yore-")) {
            continue;
          }
          respond(
            event,
            tree.events({
              type: "html-intent",
              id: intentTarget.id,
              intent: { name: attribute.name.slice(5), value: attribute.value },
            }),
          );
          return;
        }
      }
    }
    // A link in styled text (dom-styled-text.ts) is never a navigation: it
    // reports the owning widget's link event, handled or not.
    const runLink = event
      .composedPath()
      .find(
        (value): value is HTMLAnchorElement =>
          value instanceof HTMLAnchorElement && value.hasAttribute("data-yore-run-link"),
      );
    if (runLink) {
      event.preventDefault();
      const owner = ownerAttachment(tree, event);
      const href = runLink.getAttribute("href");
      if (owner && href) respond(event, tree.events({ type: "link", id: owner.id, href }));
      return;
    }
    const linkTarget = interactionAttachment(tree, event, "link");
    if (linkTarget) {
      const anchor = event
        .composedPath()
        .find((value): value is HTMLAnchorElement => value instanceof HTMLAnchorElement);
      const href = anchor?.getAttribute("href");
      if (href) {
        event.preventDefault();
        respond(event, tree.events({ type: "link", id: linkTarget.id, href }));
        return;
      }
    }
    // Route from the nearest node that actually owns a press interaction. A
    // compound button is commonly clicked through its text/icon child; using
    // that leaf attachment made the parent handler receive the child's bounds
    // and mis-anchored menus even though retained bubbling found the handler.
    // A check control is its own owner: inside a pressable ancestor (a form
    // hearing its own Click) the ancestor must not take its activation.
    const target = clickAttachment(tree, event);
    if (!target) return;
    // A Surface owns the backdrop press, but its panel is a normal semantic
    // child. Keep the interaction target (and its bounds) for compatibility,
    // while dispatching the actual path target so Surface can distinguish its
    // own backdrop from a press that bubbled out of panel content.
    const pathTarget = pathAttachment(tree, event);
    // Activating a compound label emits one click from the label/span and a
    // second synthetic click from its native input. Route only the input click
    // so one user activation remains one retained press.
    if (target.controlElement && event.target !== target.controlElement) return;
    const checkInputs = tree.inputs;
    if (target.kind === "checkbox" || target.kind === "radio") {
      const previousSettlement = target.nativeCheckSettlement;
      if (previousSettlement?.timer !== null && previousSettlement?.timer !== undefined)
        clearTimeout(previousSettlement.timer);
      target.nativeCheckSettlement = undefined;
      let operation: number;
      let cause: "pointer" | "keyboard" | "programmatic" | "assistive";
      if (target.nativeCheckProgrammaticOperation !== undefined) {
        operation = target.nativeCheckProgrammaticOperation;
        cause = "programmatic";
      } else {
        const pointer = [...(target.nativeCheckPointerOperations?.values() ?? [])].find(
          (candidate) => candidate.ready,
        );
        if (pointer) {
          operation = pointer.operation;
          cause = "pointer";
          for (const [pointerId, candidate] of target.nativeCheckPointerOperations ?? []) {
            if (candidate !== pointer) continue;
            target.nativeCheckPointerOperations?.delete(pointerId);
            tree.nativeCheckPointers.delete(pointerId);
          }
        } else if (target.nativeCheckKeyOperation !== undefined) {
          operation = target.nativeCheckKeyOperation;
          target.nativeCheckKeyOperation = undefined;
          cause = "keyboard";
        } else {
          operation = checkInputs.beginCheckOperation(target.id, "assistive");
          cause = "assistive";
        }
      }
      const result = checkInputs.check({
        type: "check-native-provisional",
        id: target.id,
        operation,
        cause,
        sample: {
          button: event.button,
          clientX: event.clientX,
          clientY: event.clientY,
          clickCount: event.detail,
          pointerType: clickPointerType(event),
          bounds: rect(target.element),
          modifiers: modifiers(event),
        },
        observed: nativeCheckObservations(tree, target),
      });
      applyNativeCheckResult(tree, event, result);
      if (
        tree.stopped ||
        tree.attachments.get(target.id) !== target ||
        target.nativeCheckSettlement !== undefined
      )
        return;
      const pending = { operation, timer: null as number | null };
      target.nativeCheckSettlement = pending;
      if (cause !== "programmatic")
        pending.timer = window.setTimeout(
          () => settleNativeCheck(tree, target, operation, "none"),
          0,
        );
      return;
    }
    if (target.kind === "button") {
      let operation: number;
      let cause: "pointer" | "keyboard" | "programmatic" | "assistive";
      if (target.nativeButtonProgrammaticOperation !== undefined) {
        operation = target.nativeButtonProgrammaticOperation;
        target.nativeButtonProgrammaticOperation = undefined;
        cause = "programmatic";
      } else {
        const pointer = [...(target.nativeButtonPointerOperations?.values() ?? [])].find(
          (candidate) => candidate.ready,
        );
        if (pointer) {
          operation = pointer.operation;
          cause = "pointer";
          for (const [pointerId, candidate] of target.nativeButtonPointerOperations ?? []) {
            if (candidate === pointer) {
              target.nativeButtonPointerOperations?.delete(pointerId);
              tree.nativeButtonPointers.delete(pointerId);
            }
          }
        } else if (target.nativeButtonKeyOperation) {
          operation = target.nativeButtonKeyOperation.operation;
          target.nativeButtonKeyOperation = undefined;
          cause = "keyboard";
        } else {
          operation = tree.inputs.beginButtonOperation(target.id, "native-observation");
          cause = "assistive";
        }
      }
      const result = tree.inputs.button({
        type: "button-native-activation",
        id: target.id,
        operation,
        cause,
        sample: {
          button: event.button,
          clientX: event.clientX,
          clientY: event.clientY,
          clickCount: event.detail,
          pointerType: clickPointerType(event),
          bounds: rect(target.element),
          modifiers: modifiers(event),
        },
      });
      if (result.nativeDefault === "suppress") event.preventDefault();
      respond(event, result.response);
      return;
    }
    if (!tree.inputs.userInteractionEligible(target.id, retainedPath)) {
      event.preventDefault();
      return;
    }
    respond(
      event,
      tree.events({
        type: "press",
        id: target.kind === "surface" && pathTarget ? pathTarget.id : target.id,
        button: event.button,
        clientX: event.clientX,
        clientY: event.clientY,
        clickCount: event.detail,
        pointerType: clickPointerType(event),
        bounds: rect(target.element),
        modifiers: modifiers(event),
      }),
    );
  });
  listen(tree, root, "dblclick", (nativeEvent) => {
    const event = nativeEvent as MouseEvent;
    const target = interactionAttachment(tree, event, "word");
    if (!target) return;
    // The browser has selected the word by now; read it from the shadow
    // root that holds the text when the point lookup cannot see into it.
    const holder = event.composedPath().find((value) => value instanceof Node) as Node | undefined;
    const rootSelection = (target.documentRoot ?? holder?.getRootNode()) as ShadowRoot & {
      getSelection?: () => Selection | null;
    };
    const word =
      wordAtPoint(event.clientX, event.clientY) ||
      (rootSelection.getSelection?.() ?? window.getSelection())?.toString().trim() ||
      "";
    if (!word) return;
    respond(
      event,
      tree.events({
        type: "word",
        id: target.id,
        word,
        x: event.clientX,
        y: event.clientY,
      }),
    );
  });
  listen(tree, root, "contextmenu", (nativeEvent) => {
    const event = nativeEvent as MouseEvent;
    const target = interactionAttachment(tree, event, "contextPress");
    if (!target) return;
    respond(
      event,
      tree.events({
        type: "context-press",
        id: target.id,
        clientX: event.clientX,
        clientY: event.clientY,
        modifiers: modifiers(event),
      }),
    );
  });
  listen(tree, root, "dragstart", (nativeEvent) => {
    const event = nativeEvent as DragEvent;
    const source = capabilityAttachment(tree, event, "fileDragSource");
    const data = event.dataTransfer;
    if (!source || !data) return;
    const result = tree.events({ type: "file-drag-start", id: source.id });
    if (result.type !== "file-drag-start") return;
    if (tree.attachments.get(source.id) !== source) return;
    const paths = result.paths;
    activeFileDrags.set(source.element.ownerDocument, { source, paths, itemId: result.itemId });
    if (result.itemId) {
      data.effectAllowed = paths.length ? "copyMove" : "move";
      data.setData(FILE_ITEM_TYPE, result.itemId);
    }
    if (paths.length) {
      data.effectAllowed = "copyMove";
      data.setData(FILE_PATHS_TYPE, paths.join("\n"));
      data.setData("text/plain", paths.join("\n"));
    }
    const exported = result.export;
    if (exported) {
      const blob = new Blob([Uint8Array.from(exported.bytes).buffer], {
        type: exported.mime,
      });
      const url = URL.createObjectURL(blob);
      source.fileDragBlobUrl = url;
      data.setData(
        DOWNLOAD_URL_TYPE,
        `${exported.mime}:${safeDownloadName(exported.name)}:${absoluteDownloadUrl(url)}`,
      );
    }
  });
  listen(tree, root, "dragend", (nativeEvent) => {
    const source = capabilityAttachment(tree, nativeEvent, "fileDragSource");
    if (!source) return;
    if (activeFileDrags.get(source.element.ownerDocument)?.source === source)
      activeFileDrags.delete(source.element.ownerDocument);
    tree.events({ type: "file-drag-end", id: source.id });
    if (source.fileDragBlobUrl) {
      const url = source.fileDragBlobUrl;
      source.fileDragBlobUrl = null;
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    }
  });
  listen(tree, root, "dragover", (nativeEvent) => {
    const event = nativeEvent as DragEvent;
    const target = capabilityAttachment(tree, event, "fileDropTarget");
    const { paths, itemId } = fileDragPayload(event.dataTransfer, root.ownerDocument);
    const external = paths.length === 0 && hasFiles(event.dataTransfer);
    if (!target || (!paths.length && !itemId && !external)) return;
    const response = tree.events({
      type: "file-drop-over",
      id: target.id,
      paths,
      itemId,
      point: { x: event.clientX, y: event.clientY },
      external,
    });
    if (
      response.type !== "file-drop-over" ||
      !response.accepted ||
      tree.attachments.get(target.id) !== target
    )
      return;
    event.preventDefault();
    event.dataTransfer!.dropEffect = response.effect;
    target.element.dataset.yoreFileDropActive = "";
  });
  listen(tree, root, "dragleave", (nativeEvent) => {
    const event = nativeEvent as DragEvent;
    const target = capabilityAttachment(tree, event, "fileDropTarget");
    if (!target) return;
    const related = event.relatedTarget;
    if (related instanceof Node && target.element.contains(related)) return;
    delete target.element.dataset.yoreFileDropActive;
    tree.events({ type: "file-drop-leave", id: target.id });
  });
  listen(tree, root, "drop", (nativeEvent) => {
    const event = nativeEvent as DragEvent;
    const target = capabilityAttachment(tree, event, "fileDropTarget");
    if (!target) return;
    delete target.element.dataset.yoreFileDropActive;
    const { paths, itemId } = fileDragPayload(event.dataTransfer, root.ownerDocument);
    const external = paths.length === 0 && hasFiles(event.dataTransfer);
    if (!paths.length && !itemId && !external) return;
    const over = tree.events({
      type: "file-drop-over",
      id: target.id,
      paths,
      itemId,
      point: { x: event.clientX, y: event.clientY },
      external,
    });
    if (
      over.type !== "file-drop-over" ||
      !over.accepted ||
      tree.attachments.get(target.id) !== target
    )
      return;
    if (paths.length || itemId) {
      event.preventDefault();
      event.stopPropagation();
      respond(
        event,
        tree.events({
          type: "file-drop",
          id: target.id,
          point: { x: event.clientX, y: event.clientY },
          drop: { type: "internal", paths, itemId },
        }),
      );
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const data = event.dataTransfer;
    const point = { x: event.clientX, y: event.clientY };
    void (async () => {
      const files: ExternalDropFile[] = [];
      for (const file of Array.from(data?.files ?? [])) {
        try {
          files.push({
            name: file.name,
            mime: file.type || "application/octet-stream",
            bytes: new Uint8Array(await file.arrayBuffer()),
          });
        } catch (error) {
          console.warn("[file-drop] could not read external file", file.name, error);
        }
      }
      if (files.length && tree.attachments.get(target.id) === target) {
        tree.events({
          type: "file-drop",
          id: target.id,
          point,
          targetRevision: over.targetRevision,
          drop: { type: "external", files },
        });
      }
    })();
  });
  const outsidePress = (nativeEvent: Event): void => {
    const pointer = nativeEvent as PointerEvent;
    const path = nativeEvent.composedPath();
    if (tree.inputBoundary && !path.includes(tree.inputBoundary)) return;
    const targetWidgets = path.flatMap((value) => {
      const id = value instanceof Element ? realizedWidgetIds.get(value) : undefined;
      return id === undefined ? [] : [id];
    });
    const candidates = [...tree.attachments.values()].filter(
      (candidate) => candidate.interactions.outsidePress && !targetWidgets.includes(candidate.id),
    );
    for (const candidate of candidates) {
      if (tree.stopped) return;
      if (!tree.attachments.has(candidate.id)) continue;
      respond(
        nativeEvent,
        tree.events({
          type: "outside-press",
          id: candidate.id,
          clientX: pointer.clientX,
          clientY: pointer.clientY,
          targetWidgets,
        }),
      );
    }
  };
  if (installGlobal) {
    document.addEventListener("pointerdown", outsidePress);
    tree.listeners.push(() => document.removeEventListener("pointerdown", outsidePress));
    const finishNativeButtonPointer = (event: PointerEvent) => {
      const pending = tree.nativeButtonPointers.get(event.pointerId);
      if (!pending || event.composedPath().includes(pending.attachment.element)) return;
      tree.nativeButtonPointers.delete(event.pointerId);
      pending.attachment.nativeButtonPointerOperations?.delete(event.pointerId);
      tree.inputs.button({
        type: "button-native-pointer",
        id: pending.attachment.id,
        operation: pending.operation,
        phase: "cancel",
        pointerId: event.pointerId,
      });
    };
    document.addEventListener("pointerup", finishNativeButtonPointer);
    document.addEventListener("pointercancel", finishNativeButtonPointer);
    const finishNativeCheckPointer = (event: PointerEvent) => {
      const pending = tree.nativeCheckPointers.get(event.pointerId);
      if (!pending || event.composedPath().includes(pending.attachment.element)) return;
      tree.nativeCheckPointers.delete(event.pointerId);
      pending.attachment.nativeCheckPointerOperations?.delete(event.pointerId);
      const inputs = tree.inputs;
      applyNativeCheckResult(
        tree,
        event,
        inputs.check({
          type: "check-native-pointer",
          id: pending.attachment.id,
          operation: pending.operation,
          phase: "cancel",
          pointerId: event.pointerId,
        }),
      );
    };
    document.addEventListener("pointerup", finishNativeCheckPointer);
    document.addEventListener("pointercancel", finishNativeCheckPointer);
    tree.listeners.push(() => {
      document.removeEventListener("pointerup", finishNativeButtonPointer);
      document.removeEventListener("pointercancel", finishNativeButtonPointer);
      document.removeEventListener("pointerup", finishNativeCheckPointer);
      document.removeEventListener("pointercancel", finishNativeCheckPointer);
    });
  }
  listen(tree, root, "input", (event) => {
    const target = eventAttachment(tree, event);
    if (!target) return;
    if (target.kind === "slider") {
      nativeSliderInput(tree, target, event);
      return;
    }
    const control = textControl(nativeControl(target));
    if (control) {
      if (control instanceof HTMLTextAreaElement && target.autoGrowRows) {
        autoGrowTextArea(control, target.autoGrowRows);
      }
      respond(event, tree.events({ type: "input", id: target.id, value: control.value }));
    }
  });
  listen(tree, root, "change", (event) => {
    const target = eventAttachment(tree, event);
    if (!target) return;
    const element = nativeControl(target);
    const value = "value" in element ? String((element as HTMLInputElement).value) : "";
    const checked = element instanceof HTMLInputElement ? element.checked : null;
    if (target.kind === "checkbox" || target.kind === "radio") {
      const pending = target.nativeCheckSettlement;
      if (pending) settleNativeCheck(tree, target, pending.operation, "change", event);
      else {
        restoreReportedNativeChecks(tree, target);
        event.stopPropagation();
      }
      return;
    }
    if (target.kind === "slider") {
      const pending = currentNativeSliderOperation(tree, target, true);
      settleNativeSlider(tree, target, pending.operation, "change", event);
      return;
    }
    respond(event, tree.events({ type: "change", id: target.id, value, checked }));
  });
  const key =
    (kind: "down" | "up") =>
    (nativeEvent: Event): void => {
      const event = nativeEvent as KeyboardEvent;
      const target = eventAttachment(tree, event);
      if (event.key === "Tab" || event.key === "Escape")
        tabDbg("dom", {
          phase: kind,
          key: event.key,
          shift: event.shiftKey,
          attachment: target?.id ?? null,
          attachmentKind: target?.kind ?? null,
          defaultPrevented: event.defaultPrevented,
          delivery: tree.keyboardDelivery,
        });
      if (!target) return;
      if (tree.keyboardDelivery === "direct") {
        const result = tree.inputs.key({
          kind,
          key: event.key,
          code: event.code,
          keyCode: event.keyCode,
          location: event.location,
          repeat: event.repeat,
          shift: event.shiftKey,
          alt: event.altKey,
          ctrl: event.ctrlKey,
          meta: event.metaKey,
          inText: eventInText(event),
          inLocalControl: true,
          composing: event.isComposing,
          preventDefault: () => event.preventDefault(),
          stopPropagation: () => event.stopPropagation(),
          consume: () => {
            event.preventDefault();
            event.stopPropagation();
          },
        });
        if (result.nativeDefault === "suppress") event.preventDefault();
        if (result.response.type === "stop-propagation") event.stopPropagation();
        if (result.response.type === "consume") {
          event.preventDefault();
          event.stopPropagation();
        }
        return;
      }
      return;
    };
  listen(tree, root, "keydown", key("down"));
  listen(tree, root, "keyup", key("up"));
  const pointer =
    (phase: "down" | "move" | "up" | "cancel" | "enter" | "leave") =>
    (nativeEvent: Event): void => {
      const event = nativeEvent as PointerEvent;
      const target = eventAttachment(tree, event);
      const retainedPath = retainedEventPath(tree, event);
      if (target) {
        let nativeButtonOperation: number | undefined;
        let nativeCheckOperation: number | undefined;
        let nativeSliderOperation: NativeSliderOperation | undefined;
        if (target.kind === "button") {
          const operations = (target.nativeButtonPointerOperations ??= new Map());
          if (phase === "down" && event.isPrimary && event.button === 0) {
            nativeButtonOperation = tree.inputs.beginButtonOperation(target.id, "pointer");
            const pending = {
              operation: nativeButtonOperation,
              ready: false,
            };
            operations.set(event.pointerId, pending);
            tree.nativeButtonPointers.set(event.pointerId, {
              attachment: target,
              ...pending,
            });
          } else if (phase === "up") {
            const pending = operations.get(event.pointerId);
            if (pending) {
              pending.ready = true;
              const globalPending = tree.nativeButtonPointers.get(event.pointerId);
              if (globalPending) globalPending.ready = true;
            }
          } else if (phase === "cancel") {
            nativeButtonOperation = operations.get(event.pointerId)?.operation;
            operations.delete(event.pointerId);
            tree.nativeButtonPointers.delete(event.pointerId);
          }
        }
        const checkInputs = tree.inputs;
        if (target.kind === "checkbox" || target.kind === "radio") {
          const operations = (target.nativeCheckPointerOperations ??= new Map());
          if (phase === "down" && event.isPrimary && event.button === 0) {
            nativeCheckOperation = checkInputs.beginCheckOperation(target.id, "pointer");
            const pending = { operation: nativeCheckOperation, ready: false };
            operations.set(event.pointerId, pending);
            tree.nativeCheckPointers.set(event.pointerId, {
              attachment: target,
              ...pending,
            });
          } else if (phase === "up") {
            const pending = operations.get(event.pointerId);
            if (pending) {
              pending.ready = true;
              const globalPending = tree.nativeCheckPointers.get(event.pointerId);
              if (globalPending) globalPending.ready = true;
            }
          } else if (phase === "cancel") {
            nativeCheckOperation = operations.get(event.pointerId)?.operation;
            operations.delete(event.pointerId);
            tree.nativeCheckPointers.delete(event.pointerId);
          }
        }
        if (target.kind === "slider") {
          const operations = (target.nativeSliderOperations ??= new Map());
          const pointers = (target.nativeSliderPointers ??= new Map());
          if (phase === "down" && event.isPrimary && event.button === 0) {
            const operation = tree.inputs.beginSliderOperation(target.id, "pointer");
            nativeSliderOperation = {
              operation,
              cause: "pointer",
              pointerId: event.pointerId,
              phase: "active",
              inputSeen: false,
              timer: null,
            };
            operations.set(operation, nativeSliderOperation);
            pointers.set(event.pointerId, operation);
          } else {
            const operation = pointers.get(event.pointerId);
            if (operation !== undefined) nativeSliderOperation = operations.get(operation);
          }
          if (nativeSliderOperation && phase === "up") nativeSliderOperation.phase = "up";
        }
        const sample = {
          type: "pointer" as const,
          id: target.id,
          phase,
          pointerId: event.pointerId,
          pointerType: pointerType(event.pointerType),
          primary: event.isPrimary,
          button: event.button,
          buttons: event.buttons,
          detail: event.detail,
          clientX: event.clientX,
          clientY: event.clientY,
          movementX: event.movementX,
          movementY: event.movementY,
          pressure: event.pressure,
          bounds: rect(target.element),
          modifiers: modifiers(event),
        };
        if (target.kind === "slider") {
          try {
            applyNativeSliderResult(
              tree,
              target,
              event,
              tree.inputs.slider({
                type: "slider-native-pointer",
                id: target.id,
                operation:
                  phase === "down" || phase === "up" || phase === "cancel"
                    ? (nativeSliderOperation?.operation ?? null)
                    : null,
                phase,
                sample: {
                  pointerId: sample.pointerId,
                  pointerType: sample.pointerType,
                  primary: sample.primary,
                  button: sample.button,
                  buttons: sample.buttons,
                  detail: sample.detail,
                  clientX: sample.clientX,
                  clientY: sample.clientY,
                  movementX: sample.movementX,
                  movementY: sample.movementY,
                  pressure: sample.pressure,
                  bounds: sample.bounds,
                  modifiers: sample.modifiers,
                },
              }),
            );
          } catch (error) {
            if (nativeSliderOperation) {
              nativeSliderOperation.phase = "failed";
              scheduleNativeSliderNone(tree, target, nativeSliderOperation);
            }
            throw error;
          }
          if (nativeSliderOperation && phase === "up")
            scheduleNativeSliderNone(tree, target, nativeSliderOperation);
          else if (nativeSliderOperation && phase === "cancel")
            clearNativeSliderOperation(target, nativeSliderOperation.operation);
        } else {
          respond(
            event,
            (target.kind === "button" || target.kind === "checkbox" || target.kind === "radio"
              ? tree.inputs.event
              : tree.events)(sample),
          );
        }
        if (
          target.kind === "button" &&
          nativeButtonOperation !== undefined &&
          (phase === "down" || phase === "cancel")
        ) {
          tree.inputs.button({
            type: "button-native-pointer",
            id: target.id,
            operation: nativeButtonOperation,
            phase,
            pointerId: event.pointerId,
          });
        }
        if (nativeCheckOperation !== undefined && (phase === "down" || phase === "cancel")) {
          applyNativeCheckResult(
            tree,
            event,
            checkInputs.check({
              type: "check-native-pointer",
              id: target.id,
              operation: nativeCheckOperation,
              phase,
              pointerId: event.pointerId,
            }),
          );
        }
        if (phase === "down") {
          const pressTarget = interactionAttachment(tree, event, "press") ?? target;
          if (
            pressTarget.kind !== "button" &&
            pressTarget.kind !== "checkbox" &&
            pressTarget.kind !== "radio" &&
            pressTarget.kind !== "slider" &&
            !tree.inputs.userInteractionEligible(pressTarget.id, retainedPath)
          )
            event.preventDefault();
        }
      }

      if (phase === "down") {
        if (interactionAttachment(tree, event, "dragBlock")) return;
        const dragTarget = interactionAttachment(tree, event, "drag");
        if (dragTarget) {
          const track: DragTrack = {
            attachment: dragTarget,
            pointerType: pointerType(event.pointerType),
            startX: event.clientX,
            startY: event.clientY,
            lastX: event.clientX,
            lastY: event.clientY,
          };
          tree.drags.set(event.pointerId, track);
          // Synthetic contract events do not represent an active native pointer
          // and browsers reject capture for them. Real pointer drags capture so
          // routing continues after the pointer leaves a narrow source row.
          try {
            dragTarget.element.setPointerCapture(event.pointerId);
          } catch {
            // The drag still routes while the pointer remains inside the root.
          }
          respond(
            event,
            tree.events({
              type: "drag",
              id: dragTarget.id,
              phase: "start",
              pointerId: event.pointerId,
              pointerType: track.pointerType,
              startX: track.startX,
              startY: track.startY,
              clientX: event.clientX,
              clientY: event.clientY,
              deltaX: 0,
              deltaY: 0,
              stepX: 0,
              stepY: 0,
              bounds: rect(dragTarget.element),
              modifiers: modifiers(event),
            }),
          );
        }
      } else {
        const track = tree.drags.get(event.pointerId);
        if (track) {
          const dragPhase =
            phase === "move"
              ? "move"
              : phase === "cancel"
                ? "cancel"
                : phase === "up"
                  ? "end"
                  : null;
          if (dragPhase) {
            respond(
              event,
              tree.events({
                type: "drag",
                id: track.attachment.id,
                phase: dragPhase,
                pointerId: event.pointerId,
                pointerType: track.pointerType,
                startX: track.startX,
                startY: track.startY,
                clientX: event.clientX,
                clientY: event.clientY,
                deltaX: event.clientX - track.startX,
                deltaY: event.clientY - track.startY,
                stepX: event.clientX - track.lastX,
                stepY: event.clientY - track.lastY,
                bounds: rect(track.attachment.element),
                modifiers: modifiers(event),
              }),
            );
            track.lastX = event.clientX;
            track.lastY = event.clientY;
            if (dragPhase !== "move") {
              if (
                dragPhase === "end" &&
                Math.hypot(event.clientX - track.startX, event.clientY - track.startY) >= 4
              ) {
                tree.suppressedClicks.add(track.attachment.id);
                setTimeout(() => tree.suppressedClicks.delete(track.attachment.id), 0);
              }
              if (track.attachment.element.hasPointerCapture(event.pointerId)) {
                track.attachment.element.releasePointerCapture(event.pointerId);
              }
              tree.drags.delete(event.pointerId);
            }
          }
        }
      }
    };
  listen(tree, root, "pointerdown", pointer("down"));
  listen(tree, root, "pointermove", pointer("move"));
  listen(tree, root, "pointerup", pointer("up"));
  listen(tree, root, "pointercancel", pointer("cancel"));
  listen(tree, root, "pointerenter", pointer("enter"), true);
  listen(tree, root, "pointerleave", pointer("leave"), true);
  listen(tree, root, "lostpointercapture", (nativeEvent) => {
    const event = nativeEvent as PointerEvent;
    const genericOwner = tree.genericPointerCaptures.get(event.pointerId);
    if (genericOwner && !genericOwner.attachment.element.hasPointerCapture(event.pointerId))
      tree.genericPointerCaptures.delete(event.pointerId);
    const target = eventAttachment(tree, event);
    if (!target || target.kind !== "slider") return;
    const operation = target.nativeSliderPointers?.get(event.pointerId);
    if (operation === undefined) return;
    const pending = target.nativeSliderOperations?.get(operation);
    // Native range controls commonly emit this echo after pointerup. The
    // pointerup fallback (or an actual change) owns that terminal operation.
    if (!pending || pending.phase === "up") return;
    const bounds = rect(target.element);
    try {
      applyNativeSliderResult(
        tree,
        target,
        event,
        tree.inputs.slider({
          type: "slider-native-pointer",
          id: target.id,
          operation,
          phase: "cancel",
          sample: {
            pointerId: event.pointerId,
            pointerType: pointerType(event.pointerType),
            primary: event.isPrimary,
            button: event.button,
            buttons: event.buttons,
            detail: event.detail,
            clientX: event.clientX,
            clientY: event.clientY,
            movementX: event.movementX,
            movementY: event.movementY,
            pressure: event.pressure,
            bounds,
            modifiers: modifiers(event),
          },
        }),
      );
    } finally {
      clearNativeSliderOperation(target, operation);
    }
  });
  listen(tree, root, "wheel", (nativeEvent) => {
    const event = nativeEvent as WheelEvent;
    const target = eventAttachment(tree, event);
    if (!target) return;
    const unit = event.deltaMode === 1 ? "line" : event.deltaMode === 2 ? "page" : "pixel";
    respond(
      event,
      tree.events({
        type: "wheel",
        id: target.id,
        deltaX: event.deltaX,
        deltaY: event.deltaY,
        unit,
        clientX: event.clientX,
        clientY: event.clientY,
        bounds: rect(target.element),
        modifiers: modifiers(event),
      }),
    );
  });
  const focus =
    (focused: boolean) =>
    (event: Event): void => {
      const target = eventAttachment(tree, event);
      if (!target) return;
      tree.inputs.observeFocus({ id: target.id, focused });
    };
  listen(tree, root, "focusin", focus(true));
  listen(tree, root, "focusout", focus(false));
  listen(tree, root, "submit", (event) => {
    const target = interactionAttachment(tree, event, "submit");
    if (target) respond(event, tree.events({ type: "submit", id: target.id }));
  });
  listen(
    tree,
    root,
    "scroll",
    (event) => {
      const target = eventAttachment(tree, event);
      if (!target) return;
      const element = scrollOwner(target);
      respond(
        event,
        tree.events({
          type: "scroll",
          id: target.id,
          left: element.scrollLeft,
          top: element.scrollTop,
          width: element.scrollWidth,
          height: element.scrollHeight,
        }),
      );
    },
    true,
  );
  tree.routingDisposers = previousDisposers;
}

function windowTitleLabelCommand(
  tree: DomTree,
  attachment: Attachment,
  action: Extract<RenderCommand, { type: "window-title-label" }>["action"],
): void {
  if (attachment.kind !== "window-title-label") {
    throw new Error("window-title-label command requires a window title label");
  }
  if (action.type === "cancel-edit") {
    attachment.titleLabelEditCancel?.(true);
    return;
  }

  attachment.titleLabelEditCancel?.(true);
  const { element } = attachment;
  const priorText = leadingText(element);
  setLeadingText(element, action.initial);
  element.setAttribute("contenteditable", "plaintext-only");

  let done = false;
  const restoreChildren = () => {
    for (const id of attachment.children) {
      const child = tree.attachments.get(id);
      if (child) element.append(child.element);
    }
  };
  const finish = (
    outcome: { readonly type: "commit"; readonly value: string } | { readonly type: "cancel" },
    emit: boolean,
  ) => {
    if (done) return;
    done = true;
    element.removeEventListener("keydown", onKeyDown);
    element.removeEventListener("blur", onBlur);
    element.removeAttribute("contenteditable");
    restoreChildren();
    if (outcome.type === "cancel") setLeadingText(element, priorText);
    attachment.titleLabelEditCancel = null;
    if (emit)
      tree.events({
        type: "window-title-label-edit",
        id: attachment.id,
        outcome,
      });
  };
  const commit = () => finish({ type: "commit", value: leadingText(element).trim() }, true);
  const cancel = (emit: boolean) => finish({ type: "cancel" }, emit);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Enter") {
      event.preventDefault();
      commit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      cancel(true);
    }
  };
  const onBlur = () => {
    if (leadingText(element).trim() === action.initial) cancel(true);
    else commit();
  };

  element.addEventListener("keydown", onKeyDown);
  element.addEventListener("blur", onBlur);
  attachment.titleLabelEditCancel = cancel;
  selectLeadingText(element);
  element.focus();
}

export class DomWidgetRenderer
  implements
    WidgetRenderer<EventRouteRoot | ModalHost, DomTree>,
    CheckRendererContract<DomTree>,
    SliderRendererContract<DomTree>
{
  readonly #trees = new Map<WidgetId, DomTree>();
  readonly inputConfig: RendererInputConfig;

  constructor(
    private readonly inputBoundary?: EventRouteRoot,
    keyboardDelivery: RendererInputConfig["keyboardDelivery"] = "direct",
    private readonly preferences?: Pick<UiEnvironmentServices["preferences"], "read" | "subscribe">,
    private readonly loadCanvasKit?: CanvasKitLoader,
  ) {
    this.inputConfig = {
      keyboardDelivery,
      buttonExecutor: {
        pointer: "native-peer",
        key: "native-peer",
        programmatic: "native-peer",
      },
      checkExecutor: {
        checkbox: {
          pointer: "native-peer",
          key: "native-peer",
          programmatic: "native-peer",
        },
        radio: {
          pointer: "native-peer",
          key: "native-peer",
          programmatic: "native-peer",
          arrows: "shared",
        },
      },
      sliderExecutor: { pointer: "native-peer", key: "native-peer" },
      legacyKeyDefault: "native-peer",
      tabExecutor: "shared",
    };
  }

  mount(
    root: RenderSnapshot,
    target: EventRouteRoot | ModalHost,
    events: WidgetEventSink,
    inputs: WidgetHostInputSink,
  ): DomTree {
    const admittedRoot = copyWindowFramePaperSnapshot(root);
    validateWindowFrameSnapshotGeometry(admittedRoot);
    validateGridAutoFillSnapshot(admittedRoot);
    const nativeTarget = target instanceof ModalHost ? modalHostElement(target) : target;
    const styleElement = document.createElement("style");
    styleElement.textContent = RETAINED_CSS;
    nativeTarget.append(styleElement);
    let tree: DomTree | undefined;
    try {
      tree = new DomTree(
        admittedRoot.id,
        nativeTarget,
        events,
        inputs,
        this.inputConfig.keyboardDelivery,
        styleElement,
        this.inputBoundary,
        this.loadCanvasKit,
      );
      tree.reducedMotion = this.preferences?.read().reducedMotion ?? false;
      const rootAttachment = realize(tree, admittedRoot);
      projectSiblingPosition(rootAttachment.element, true, true);
      projectProgressMotion(rootAttachment.element, tree.reducedMotion);
      if (tree.portalRoot) projectProgressMotion(tree.portalRoot, tree.reducedMotion);
      if (this.preferences) {
        const attachment = rootAttachment;
        tree.listeners.push(
          this.preferences.subscribe(() => {
            if (tree?.stopped || tree?.attachments.get(admittedRoot.id) !== attachment) return;
            tree.reducedMotion = this.preferences!.read().reducedMotion;
            projectProgressMotion(attachment.element, tree.reducedMotion);
            if (tree.portalRoot) projectProgressMotion(tree.portalRoot, tree.reducedMotion);
            // A canvas scene resolves its theme colours when it paints, so a
            // light/dark or accent flip repaints every scene in the tree.
            for (const { element } of tree.attachments.values())
              if (element instanceof HTMLCanvasElement && hostedScenes.get(element))
                drawCanvas(element, hostedScenes.get(element));
          }),
        );
      }
      // The desktop precedes the window container at the same authored layer,
      // as the original static desktop did. Keep it inside the capturable screen.
      const desktopContent =
        admittedRoot.state.content.surface?.marker === "desktop"
          ? nativeTarget.ownerDocument?.getElementById("content")
          : null;
      if (desktopContent?.parentNode) desktopContent.before(rootAttachment.element);
      else nativeTarget.append(rootAttachment.element);
      // Permanent html-canvas hosts pass background input through the desktop.
      // Keep the original document-level desktop input ownership while routing
      // it to the same semantic root used by every host.
      installEventRouting(
        tree,
        admittedRoot.state.content.surface?.marker === "desktop"
          ? rootAttachment.element.ownerDocument.body
          : rootAttachment.element,
      );
      mountedTrees.add(tree);
      this.#trees.set(admittedRoot.id, tree);
      return tree;
    } catch (error) {
      if (tree) this.unmount(tree);
      else styleElement.remove();
      throw error;
    }
  }

  prepareWindowFrameProjection(
    tree: DomTree,
    input: WindowFrameProjectionInput,
  ): PreparedWindowFrameProjection {
    if (tree.stopped) throw new Error("cannot prepare a Window for an unmounted DOM tree");
    const current = tree.attachments.get(input.id);
    if (!current?.windowFrame)
      throw new Error(`Window frame projection target ${input.id} is not realized`);
    const frame = current.windowFrame;
    return frame.prepareProjection(
      input,
      () =>
        !tree.stopped &&
        tree.attachments.get(input.id) === current &&
        current.windowFrame === frame,
    );
  }

  releaseWindowLegacyInput(
    tree: DomTree,
    input: {
      readonly id: WidgetId;
      readonly bodyOnly: boolean;
      readonly acceptedRevision: number;
    },
  ): void {
    if (tree.stopped) return;
    const frame = tree.attachments.get(input.id);
    if (!frame?.windowFrame) return;
    const frameAttachment = frame.windowFrame;
    const scope = input.bodyOnly ? frame.windowBody : frame.element;
    if (!scope) return;
    const current = () =>
      !tree.stopped &&
      tree.attachments.get(input.id) === frame &&
      frame.windowFrame === frameAttachment &&
      (!input.bodyOnly || frame.windowBody === scope) &&
      frameAttachment.acceptsProjectionRevision(input.acceptedRevision);
    if (!current()) return;
    const withinScope = (candidate: HTMLElement): boolean => {
      let current: Node | null = candidate;
      while (current) {
        if (current === scope) return true;
        const root: Node = current.getRootNode();
        current = current.parentNode ?? (root instanceof ShadowRoot ? root.host : null);
      }
      return false;
    };
    const failures: unknown[] = [];
    if (!input.bodyOnly) {
      try {
        frameAttachment.releaseResize();
      } catch (error) {
        failures.push(error);
      }
    }

    for (const [pointerId, record] of new Map(tree.genericPointerCaptures)) {
      if (!current()) break;
      const owner = record.attachment;
      if (!withinScope(owner.element)) continue;
      if (tree.genericPointerCaptures.get(pointerId) !== record) continue;
      tree.genericPointerCaptures.delete(pointerId);
      try {
        if (owner.element.hasPointerCapture(pointerId))
          owner.element.releasePointerCapture(pointerId);
      } catch (error) {
        failures.push(error);
      }
    }
    for (const [pointerId, track] of new Map(tree.drags)) {
      if (!current()) break;
      if (!withinScope(track.attachment.element)) continue;
      try {
        tree.events({
          type: "drag",
          id: track.attachment.id,
          phase: "cancel",
          pointerId,
          pointerType: track.pointerType,
          startX: track.startX,
          startY: track.startY,
          clientX: track.lastX,
          clientY: track.lastY,
          deltaX: track.lastX - track.startX,
          deltaY: track.lastY - track.startY,
          stepX: 0,
          stepY: 0,
          bounds: rect(track.attachment.element),
          modifiers: { alt: false, ctrl: false, meta: false, shift: false },
        });
      } catch (error) {
        failures.push(error);
        if (current() && tree.drags.get(pointerId) === track) {
          tree.drags.delete(pointerId);
          try {
            if (
              !tree.genericPointerCaptures.has(pointerId) &&
              track.attachment.element.hasPointerCapture(pointerId)
            )
              track.attachment.element.releasePointerCapture(pointerId);
          } catch (cleanupError) {
            failures.push(cleanupError);
          }
        }
        continue;
      }
      if (!current()) break;
      if (tree.drags.get(pointerId) !== track) continue;
      tree.drags.delete(pointerId);
      try {
        if (
          !tree.genericPointerCaptures.has(pointerId) &&
          track.attachment.element.hasPointerCapture(pointerId)
        )
          track.attachment.element.releasePointerCapture(pointerId);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw new AggregateError(failures, "Window legacy input release failed");
  }

  prepareCheckProjection(
    tree: DomTree,
    revision: number,
    values: readonly CheckProjectionValue[],
  ): PreparedCheckProjection {
    if (tree.stopped) throw new Error("cannot prepare checks for an unmounted DOM tree");
    const groupNamespace = tree.inputs.groupNamespace;
    if (!groupNamespace) throw new Error("DOM check projection requires a check input contract");
    const previousRevision = tree.checkProjectionRevision;
    if (!Number.isSafeInteger(revision) || revision <= tree.checkProjectionIssuedRevision)
      throw new Error("DOM check projection revision is stale");
    tree.checkProjectionIssuedRevision = revision;
    const prepared = values.map((value) => {
      const current = tree.attachments.get(value.id);
      if (!current || (current.kind !== "checkbox" && current.kind !== "radio"))
        throw new Error(`check projection target ${value.id} is not realized`);
      const control = nativeControl(current);
      if (!(control instanceof HTMLInputElement))
        throw new Error(`check projection target ${value.id} has no native input`);
      return {
        value,
        current,
        control,
        name: control.getAttribute("name"),
        checked: current.reportedChecked ?? control.checked,
        ariaChecked: String(current.reportedChecked ?? control.checked),
      };
    });
    let committed = false;
    let rolledBack = false;
    const validate = (expectedRevision: number): void => {
      if (
        tree.stopped ||
        tree.checkProjectionRevision !== expectedRevision ||
        tree.checkProjectionIssuedRevision !== revision
      )
        throw new Error("DOM check projection lifetime is stale");
      for (const entry of prepared)
        if (tree.attachments.get(entry.value.id) !== entry.current)
          throw new Error(`check projection target ${entry.value.id} was replaced`);
    };
    const restore = (): void => {
      const reversed = [...prepared].reverse();
      for (const entry of reversed) entry.control.checked = false;
      for (const entry of reversed) {
        if (entry.name === null) entry.control.removeAttribute("name");
        else entry.control.setAttribute("name", entry.name);
      }
      for (const entry of reversed) {
        entry.control.checked = entry.checked;
        if (entry.ariaChecked === null) entry.control.removeAttribute("aria-checked");
        else entry.control.setAttribute("aria-checked", entry.ariaChecked);
        entry.current.reportedChecked = entry.checked;
      }
    };
    return {
      publish: () => {},
      commit: () => {
        if (committed || rolledBack) throw new Error("DOM check projection is already settled");
        validate(previousRevision);
        try {
          for (const entry of prepared) entry.control.checked = false;
          for (const entry of prepared) {
            if (entry.current.kind !== "radio") continue;
            const group = entry.value.group;
            entry.control.name =
              group === null || group === ""
                ? `${groupNamespace}:isolated:${String(entry.value.id)}`
                : `${groupNamespace}:group:${encodeURIComponent(group)}`;
          }
          for (const entry of prepared) {
            entry.control.checked = entry.value.checked;
            entry.control.setAttribute("aria-checked", String(entry.value.checked));
            entry.current.reportedChecked = entry.value.checked;
          }
          tree.checkProjectionRevision = revision;
          committed = true;
        } catch (error) {
          try {
            restore();
            rolledBack = true;
          } catch (restoreError) {
            throw new AggregateError([error, restoreError], "DOM check projection commit failed");
          }
          throw error;
        }
      },
      rollback: () => {
        if (rolledBack) return;
        validate(committed ? revision : previousRevision);
        restore();
        tree.checkProjectionRevision = previousRevision;
        rolledBack = true;
      },
    };
  }

  prepareSliderProjection(
    tree: DomTree,
    revision: number,
    value: SliderProjectionValue,
  ): PreparedSliderProjection {
    if (tree.stopped) throw new Error("cannot prepare a Slider for an unmounted DOM tree");
    const current = tree.attachments.get(value.id);
    if (!current || current.kind !== "slider")
      throw new Error(`Slider projection target ${value.id} is not realized`);
    const control = nativeControl(current);
    if (!(control instanceof HTMLInputElement) || control.type !== "range")
      throw new Error(`Slider projection target ${value.id} has no native range input`);
    const numericValue = Number(value.value);
    if (
      !Number.isFinite(value.min) ||
      !Number.isFinite(value.max) ||
      !Number.isFinite(value.step) ||
      value.step <= 0 ||
      !Number.isFinite(numericValue)
    )
      throw new Error("Slider projection requires finite normalized values and a positive step");
    const ledger = (current.sliderProjection ??= {
      issuedRevision: 0,
      acceptedRevision: 0,
      accepted: null,
      token: null,
    });
    if (!Number.isSafeInteger(revision) || revision <= ledger.issuedRevision)
      throw new Error("DOM Slider projection revision is stale");
    const previousRevision = ledger.acceptedRevision;
    const previous = ledger.accepted ?? {
      id: value.id,
      value: control.value,
      min: Number(control.min),
      max: Number(control.max),
      step: Number(control.step),
    };
    const token = {};
    ledger.issuedRevision = revision;
    ledger.token = token;
    let committed = false;
    let rolledBack = false;
    const validate = (acceptedRevision: number): void => {
      if (
        tree.stopped ||
        tree.attachments.get(value.id) !== current ||
        current.sliderProjection !== ledger ||
        ledger.token !== token ||
        ledger.acceptedRevision !== acceptedRevision
      )
        throw new Error("DOM Slider projection lifetime is stale");
    };
    const apply = (projection: SliderProjectionValue): void => {
      const min = String(projection.min);
      const max = String(projection.max);
      const step = String(projection.step);
      if (control.min !== min) control.min = min;
      if (control.max !== max) control.max = max;
      if (control.step !== step) control.step = step;
      if (control.value !== projection.value) control.value = projection.value;
      if (control.getAttribute("aria-valuemin") !== min) control.setAttribute("aria-valuemin", min);
      if (control.getAttribute("aria-valuemax") !== max) control.setAttribute("aria-valuemax", max);
      if (control.getAttribute("aria-valuenow") !== projection.value)
        control.setAttribute("aria-valuenow", projection.value);
    };
    return {
      commit: () => {
        if (committed || rolledBack) throw new Error("DOM Slider projection is already settled");
        validate(previousRevision);
        apply(value);
        validate(previousRevision);
        ledger.accepted = { ...value };
        ledger.acceptedRevision = revision;
        committed = true;
      },
      rollback: () => {
        if (rolledBack) return;
        validate(committed ? revision : previousRevision);
        apply(previous);
        ledger.accepted = { ...previous };
        ledger.acceptedRevision = previousRevision;
        ledger.token = null;
        rolledBack = true;
      },
      publish: () => {
        if (!committed || rolledBack)
          throw new Error("DOM Slider projection must commit before publication");
        validate(revision);
        ledger.token = null;
        if (previousRevision === 0 && current.sliderIsolation) {
          const isolation = current.sliderIsolation;
          control.disabled = isolation.disabled;
          if (isolation.tabIndex === null) control.removeAttribute("tabindex");
          else control.setAttribute("tabindex", isolation.tabIndex);
          current.sliderIsolation = undefined;
        }
      },
    };
  }

  prepareSliderKey(tree: DomTree, correlation: NativeSliderKeyCorrelation): void {
    const current = tree.attachments.get(correlation.id);
    if (!current || current.kind !== "slider") return;
    if (correlation.phase === "cancel") {
      clearNativeSliderOperation(current, correlation.operation);
      return;
    }
    if (correlation.phase === "up") {
      if (current.nativeSliderKeyDefault === correlation.operation)
        current.nativeSliderKeyDefault = undefined;
      return;
    }
    const pending: NativeSliderOperation = {
      operation: correlation.operation,
      cause: "keyboard",
      phase: "active",
      inputSeen: false,
      timer: null,
    };
    (current.nativeSliderOperations ??= new Map()).set(correlation.operation, pending);
    current.nativeSliderKeyDefault = correlation.operation;
    scheduleNativeSliderNone(tree, current, pending);
  }

  prepareCheckKey(tree: DomTree, correlation: NativeCheckKeyCorrelation): void {
    const current = tree.attachments.get(correlation.id);
    if (!current || (current.kind !== "checkbox" && current.kind !== "radio")) return;
    if (correlation.phase === "cancel") {
      if (current.nativeCheckKeyOperation === correlation.operation)
        current.nativeCheckKeyOperation = undefined;
      return;
    }
    current.nativeCheckKeyOperation = correlation.operation;
    if (correlation.phase === "up") {
      window.setTimeout(() => {
        if (current.nativeCheckKeyOperation === correlation.operation)
          current.nativeCheckKeyOperation = undefined;
      }, 0);
    }
  }

  requestCheckActivation(tree: DomTree, id: WidgetId, operation: number): void {
    const current = tree.attachments.get(id);
    if (!current || (current.kind !== "checkbox" && current.kind !== "radio")) return;
    current.nativeCheckProgrammaticOperation = operation;
    nativeControl(current).click();
    if (current.nativeCheckSettlement?.operation === operation)
      settleNativeCheck(tree, current, operation, "none");
    if (current.nativeCheckProgrammaticOperation === operation)
      current.nativeCheckProgrammaticOperation = undefined;
  }

  projectCheckPressed(tree: DomTree, id: WidgetId, pressed: boolean): void {
    const current = tree.attachments.get(id);
    if (!current || (current.kind !== "checkbox" && current.kind !== "radio")) return;
    nativeControl(current).toggleAttribute("data-yore-check-pressed", pressed);
  }

  prepareButtonKey(tree: DomTree, correlation: NativeButtonKeyCorrelation): void {
    const current = tree.attachments.get(correlation.id);
    if (!current || current.kind !== "button") return;
    if (correlation.phase === "cancel") {
      current.nativeButtonKeyOperation = undefined;
      return;
    }
    current.nativeButtonKeyOperation = {
      operation: correlation.operation,
      key: correlation.key,
    };
    if (correlation.phase === "up") {
      const operation = correlation.operation;
      setTimeout(() => {
        if (current.nativeButtonKeyOperation?.operation === operation)
          current.nativeButtonKeyOperation = undefined;
      }, 0);
    }
  }

  requestButtonActivation(tree: DomTree, id: WidgetId, operation: number): void {
    const current = tree.attachments.get(id);
    if (!current || current.kind !== "button") return;
    current.nativeButtonProgrammaticOperation = operation;
    nativeControl(current).click();
    if (current.nativeButtonProgrammaticOperation === operation)
      current.nativeButtonProgrammaticOperation = undefined;
  }

  requestFocus(tree: DomTree, request: HostFocusRequest): HostFocusRequestResult {
    if (tree.stopped) return "rejected";
    if (request.id !== null) {
      const current = tree.attachments.get(request.id);
      if (!current) return "rejected";
      if (current.capabilityFocus) {
        current.capabilityFocus();
        return capabilityFocusRequestResult(focusedWithin(current) !== null);
      }
      const control = nativeControl(current);
      control.focus({
        preventScroll: request.preventScroll,
        focusVisible: request.focusVisible,
      });
      const root = control.getRootNode();
      const active =
        root instanceof ShadowRoot ? root.activeElement : control.ownerDocument.activeElement;
      return active === control ? "confirmed" : "rejected";
    }
    let active: Element | null =
      tree.target instanceof ShadowRoot
        ? tree.target.activeElement
        : tree.target.ownerDocument.activeElement;
    while (active instanceof HTMLElement && active.shadowRoot?.activeElement)
      active = active.shadowRoot.activeElement;
    if (!(active instanceof HTMLElement)) return "confirmed";
    const ownsActive = (candidate: Attachment): boolean =>
      candidate.element === active ||
      candidate.element.contains(active) ||
      candidate.contentRoot?.contains(active) === true;
    const owned =
      request.releaseId === undefined
        ? [...tree.attachments.values()].some(ownsActive)
        : (() => {
            const retiring = tree.attachments.get(request.releaseId);
            return retiring !== undefined && ownsActive(retiring);
          })();
    if (!owned) return "confirmed";
    active.blur();
    const root = active.getRootNode();
    const after =
      root instanceof ShadowRoot ? root.activeElement : active.ownerDocument.activeElement;
    return after === active ? "rejected" : "confirmed";
  }

  legacyTabStops(tree: DomTree): readonly WidgetId[] {
    const stops: WidgetId[] = [];
    for (const current of tree.attachments.values()) {
      if (
        current.kind === "button" ||
        current.kind === "checkbox" ||
        current.kind === "radio" ||
        current.kind === "slider"
      )
        continue;
      const control = nativeControl(current);
      if (control.tabIndex < 0) continue;
      stops.push(current.id);
    }
    // The transitional contract represents at most one native tab stop per
    // semantic widget. Multi-stop editor internals remain native-owned and are
    // outside the Button/Calculator Step 2 acceptance scope.
    return stops;
  }

  readInputAvailability(tree: DomTree, id: WidgetId): { attached: boolean; displayed: boolean } {
    const current = tree.attachments.get(id);
    const attached = Boolean(current && !tree.stopped && current.element.isConnected);
    if (!current || !attached) return { attached, displayed: false };
    const displayed = perfPhase(
      "visibility-layout",
      () =>
        !(current.kind === "slider" && current.sliderIsolation) &&
        (typeof current.element.checkVisibility === "function"
          ? current.element.checkVisibility({
              checkOpacity: false,
              checkVisibilityCSS: true,
            })
          : current.element.getClientRects().length > 0),
    );
    return { attached, displayed };
  }

  /** Resolve a mounted semantic Window to the platform's interned policy handle. */
  applicationWindow(id: WidgetId): WindowHandle {
    const handle = applicationWindowHandle(id);
    if (!handle || !this.#trees.has(id)) throw new Error("semantic Window is not mounted");
    return handle;
  }

  apply(tree: DomTree, patches: readonly RenderPatch[]): void {
    return perfPhase("renderer-apply", () => this.#applyPatches(tree, patches));
  }

  #applyPatches(tree: DomTree, patches: readonly RenderPatch[]): void {
    if (tree.stopped) throw new Error("retained DOM tree is unmounted");
    patches = patches.map((patch): RenderPatch => {
      if (patch.type === "children")
        return { ...patch, children: patch.children.map(copyWindowFramePaperSnapshot) };
      if (patch.type === "content" && "windowPaper" in patch.changes) {
        const { windowPaper, ...changes } = patch.changes;
        return {
          ...patch,
          changes: {
            ...changes,
            windowPaper:
              windowPaper === undefined ? undefined : copyWindowFramePaperAppearance(windowPaper),
          },
        };
      }
      return patch;
    });
    const futureKinds = new Map<WidgetId, WidgetKind>();
    for (const [id, current] of tree.attachments) futureKinds.set(id, current.kind);
    const collectKinds = (snapshot: RenderSnapshot): void => {
      futureKinds.set(snapshot.id, snapshot.kind);
      for (const child of snapshot.children) collectKinds(child);
    };
    for (const patch of patches)
      if (patch.type === "children") for (const child of patch.children) collectKinds(child);
    for (const patch of patches) {
      if (patch.type === "layout") validateGridAutoFillLayoutInput(patch.changes);
      if (patch.type === "children") {
        for (const child of patch.children) validateWindowFrameSnapshotGeometry(child);
        for (const child of patch.children) validateGridAutoFillSnapshot(child);
      }
      if (patch.type === "content" && "windowPaper" in patch.changes) {
        if (futureKinds.get(patch.id) !== "application-window")
          throw new Error("window paper appearance requires an application-window");
      }
    }
    const futureParents = new Map<WidgetId, WidgetId>();
    for (const patch of patches) {
      if (patch.type !== "children") continue;
      for (const child of patch.children) futureParents.set(child.id, patch.id);
    }
    // A widget moving to another window keeps its element connected until
    // that window adopts it (see preserveSubtree), so its old parent must not
    // detach it here.
    for (const patch of patches) {
      if (patch.type === "release" && patch.preserve && !futureParents.has(patch.id))
        futureParents.set(patch.id, patch.id);
    }
    for (const patch of patches) {
      if (patch.type === "release" && patch.preserve) {
        preserveSubtree(tree, patch.id);
        continue;
      }
      if (patch.type === "dispose" || patch.type === "release") {
        forget(tree, patch.id, false);
        continue;
      }
      const current = attachment(tree, patch.id);
      switch (patch.type) {
        case "layout":
          {
            const layout = current.windowFrame
              ? { position: "absolute" as const, ...patch.changes }
              : patch.changes;
            const applyPatchLayout = () =>
              applyLayout(current.windowContent ?? current.element, layout);
            if (current.windowFrame)
              current.windowFrame.applyAuthoredLayout(applyPatchLayout, "height" in patch.changes);
            else applyPatchLayout();
          }
          break;
        case "paint":
          applyPaint(current.windowContent ?? current.element, patch.changes);
          break;
        case "content":
          applyContent(current, patch.changes, tree.loadCanvasKit);
          if (current.kind === "surface" && "surface" in patch.changes) {
            applySurfaceStyles(current);
          }
          break;
        case "control":
          if (current.kind === "checkbox" || current.kind === "radio") {
            const { checked: _checked, group: _group, ...ordinary } = patch.changes;
            applyControl(current, ordinary);
          } else if (current.kind === "slider") {
            const { value: _value, min: _min, max: _max, step: _step, ...ordinary } = patch.changes;
            applyControl(current, ordinary);
            if (current.sliderIsolation)
              isolateSlider(current, {
                disabled: "enabled" in ordinary,
                tabIndex: false,
              });
          } else applyControl(current, patch.changes);
          break;
        case "semantics":
          if (
            (current.kind === "checkbox" || current.kind === "radio") &&
            "checked" in patch.changes
          ) {
            const { checked: _checked, ...ordinary } = patch.changes;
            applySemantics(semanticsControl(current), ordinary, current.element);
          } else if (current.kind === "slider") {
            const {
              valueNow: _valueNow,
              valueMin: _valueMin,
              valueMax: _valueMax,
              ...ordinary
            } = patch.changes;
            applySemantics(semanticsControl(current), ordinary, current.element);
            if (current.sliderIsolation)
              isolateSlider(current, {
                disabled: false,
                tabIndex: "tabIndex" in ordinary || "focusable" in ordinary,
              });
          } else applySemantics(semanticsControl(current), patch.changes, current.element);
          break;
        case "interactions":
          applyInteractions(tree, current, patch.changes);
          break;
        case "children":
          reconcileChildren(tree, current, patch.children, futureParents);
          if (current.windowFrame) bindWindowFrameChildren(tree, current, patch.children);
          break;
      }
    }
  }

  whenReady(tree: DomTree, id: WidgetId): Promise<void> {
    return tree.whenReady(id);
  }

  command(tree: DomTree, command: RenderCommand): RenderResult {
    if (tree.stopped) throw new Error("retained DOM tree is unmounted");
    const current = attachment(tree, command.id);
    const element = current.element;
    const control = nativeControl(current);
    switch (command.type) {
      case "focus":
        if (current.capabilityFocus) current.capabilityFocus();
        else control.focus({ preventScroll: command.preventScroll });
        return { type: "none" };
      case "blur":
        if (current.capabilityFocus) focusedWithin(current)?.blur();
        else control.blur();
        return { type: "none" };
      case "activate":
        control.click();
        return { type: "none" };
      case "measure": {
        const rect = element.getBoundingClientRect();
        return {
          type: "rect",
          rect: {
            left: rect.left,
            top: rect.top,
            right: rect.right,
            bottom: rect.bottom,
            width: rect.width,
            height: rect.height,
          },
        };
      }
      case "measure-layout":
        return { type: "rect", rect: layoutRect(element) };
      case "scroll-into-view": {
        const before = scrollOffsetSnapshot(element);
        element.scrollIntoView({ block: command.block });
        return {
          type: "scrolled",
          moved: scrollOffsetsMoved(before, scrollOffsetSnapshot(element)),
        };
      }
      case "scroll-to": {
        const owner = scrollOwner(current);
        const beforeTop = owner.scrollTop;
        const beforeLeft = owner.scrollLeft;
        owner.scrollTo({ left: command.left, top: command.top });
        return {
          type: "scrolled",
          moved: owner.scrollTop !== beforeTop || owner.scrollLeft !== beforeLeft,
        };
      }
      case "scroll-to-end": {
        const owner = scrollOwner(current);
        const beforeTop = owner.scrollTop;
        owner.scrollTo({
          left: owner.scrollLeft,
          top: owner.scrollHeight,
        });
        return { type: "scrolled", moved: owner.scrollTop !== beforeTop };
      }
      case "print":
        printSubtree(element, command.options);
        return { type: "none" };
      case "read-text-selection": {
        const text = textControl(control);
        const start = text?.selectionStart;
        const end = text?.selectionEnd;
        const direction = text?.selectionDirection ?? "none";
        return {
          type: "text-selection",
          selection:
            start === null || start === undefined || end === null || end === undefined
              ? null
              : { start, end, direction },
        };
      }
      case "set-text-selection": {
        const text = textControl(control);
        if (!text) throw new Error("text selection requires a text control");
        // Focus remains valid for non-text input types (e.g. a dialog's color field).
        // A number field has no ranges, but it can still select ALL of its
        // text — which is what "go into this field and retype it" asks for.
        if (!supportsTextSelection(text.type)) {
          const { start, end } = command.selection;
          if (start === 0 && end >= text.value.length && text.value.length > 0) text.select();
          return { type: "none" };
        }
        text.setSelectionRange(
          command.selection.start,
          command.selection.end,
          command.selection.direction,
        );
        return { type: "none" };
      }
      case "capture-pointer":
        element.setPointerCapture(command.pointerId);
        tree.genericPointerCaptures.set(command.pointerId, {
          attachment: current,
        });
        return { type: "none" };
      case "release-pointer":
        if (element.hasPointerCapture(command.pointerId))
          element.releasePointerCapture(command.pointerId);
        if (tree.genericPointerCaptures.get(command.pointerId)?.attachment === current)
          tree.genericPointerCaptures.delete(command.pointerId);
        return { type: "none" };
      case "write-clipboard":
        if (!navigator.clipboard) {
          console.warn("[retained-renderer] clipboard is unavailable");
          return { type: "none" };
        }
        void navigator.clipboard.writeText(command.text).catch((error: unknown) => {
          console.warn("[retained-renderer] clipboard write failed:", error);
        });
        return { type: "none" };
      case "window-title-label":
        windowTitleLabelCommand(tree, current, command.action);
        return { type: "none" };
      case "window-frame":
        if (!current.windowFrame)
          throw new Error("window-frame command requires an application window");
        if (command.command.type === "set-owner") {
          const owner =
            command.command.ownerId === null
              ? null
              : applicationWindowElement(command.command.ownerId as WidgetId);
          if (command.command.ownerId !== null && !owner)
            throw new Error("window owner is not mounted");
          applyWindowFrameOwner(current.element, owner ?? null);
          return { type: "window-frame", result: { type: "none" } };
        }
        if (command.command.type === "detach") {
          applyWindowFrameDetach(current.element);
          current.element.remove();
          return { type: "window-frame", result: { type: "none" } };
        }
        return {
          type: "window-frame",
          result: current.windowFrame.command(command.command),
        };
      case "rich-text":
        return richTextCommand(current, command.action);
      case "code-editor": {
        const result = codeEditorCommand(current, command.action);
        return result ? { type: "code-editor", result } : { type: "none" };
      }
      case "web-view-post-message": {
        if (!(element instanceof HTMLIFrameElement)) {
          throw new Error("web-view-post-message command requires an iframe element");
        }
        element.contentWindow?.postMessage(command.message, location.origin, [...command.transfer]);
        return { type: "none" };
      }
      case "engine-surface":
        engineSurfaceCommand(current, command.action);
        return { type: "none" };
      case "terminal-surface":
        return terminalSurfaceCommand(current, command.action);
      case "sheet":
        if (!current.sheetSurface) throw new Error("sheet command requires a sheet surface");
        current.sheetSurface.command(command.action);
        return { type: "none" };
      case "slide":
        if (!current.slideSurface) throw new Error("slide command requires a slide surface");
        return {
          type: "slide",
          result: current.slideSurface.command(command.action),
        };
      case "vector-canvas":
        if (!current.vectorCanvasSurface)
          throw new Error("vector canvas command requires a vector canvas surface");
        return current.vectorCanvasSurface.command(command.action);
      case "camera-source":
        return cameraSourceCommand(tree, current, command.action);
      case "wasm4-console":
        wasm4ConsoleCommand(current, command.action);
        return { type: "none" };
      case "flash-console":
        flashConsoleCommand(current, command.action);
        return { type: "none" };
      case "pdf-viewer-surface":
        return {
          type: "pdf-viewer-surface",
          surface: pdfViewerSurfaceCommand(tree, current, command.thumbnailsId),
        };
      case "canvas-surface": {
        if (!(element instanceof HTMLCanvasElement)) {
          throw new Error("canvas-surface command requires a canvas element");
        }
        if (!current.canvasSurface)
          throw new Error("canvas-surface command requires an initial Canvas profile");
        return current.canvasSurface.command(command.action);
      }
      case "media-player": {
        if (!(element instanceof HTMLMediaElement)) {
          throw new Error("media-player command requires a media element");
        }
        if (command.action.type === "play") {
          const requestId = command.action.requestId;
          void element.play().then(
            () => {
              tree.events({
                type: "media-play-result",
                id: command.id,
                requestId,
                error: null,
              });
            },
            (error: unknown) => {
              tree.events({
                type: "media-play-result",
                id: command.id,
                requestId,
                error: error instanceof Error ? error.message : String(error),
              });
            },
          );
        } else if (command.action.type === "pause") {
          element.pause();
        } else {
          element.currentTime = Math.max(0, command.action.seconds);
          tree.events({
            type: "media-time",
            id: command.id,
            currentTime: Number.isFinite(element.currentTime) ? element.currentTime : 0,
            duration: Number.isFinite(element.duration) ? element.duration : 0,
          });
        }
        return { type: "none" };
      }
    }
  }

  unmount(tree: DomTree): void {
    if (tree.stopped) return;
    tree.stopped = true;
    mountedTrees.delete(tree);
    this.#trees.delete(tree.rootId);
    tree.resizeObserver.disconnect();
    for (const dispose of tree.listeners.splice(0)) dispose();
    forget(tree, tree.rootId);
    for (const id of tree.attachments.keys()) forget(tree, id);
    tree.styleElement.remove();
    tree.portalRoot?.remove();
    tree.portalRoot = null;
    tree.attachments.clear();
  }
}
