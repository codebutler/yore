import { requiredValue as checkedInvariant } from "../../required-value.ts";
import { mediaElementPlayer } from "./media-element-player.ts";
import { prepareCopiedText } from "../../clipboard.ts";
import { InsetBackground } from "./inset-background.ts";
import { paintIconMask } from "./icon-mask.ts";
import { drawEdgeStrokes, hasVisibleEdgeStroke } from "./edge-strokes.ts";
import { drawTitledFrame } from "./titled-frame.ts";
import { domInputOwner } from "./input-owner.ts";
import { snapshotExternalDrop } from "./external-drop.ts";
import {
  cancelRemoteNativeTextPointers,
  cancelRemoteNativeTextComposition,
  remoteNativeTextInsert,
  remoteNativeTextKey,
  remoteNativeTextPointer,
  remoteNativeTextPreedit,
} from "./remote-native-text.ts";
import { flagLog, perfPhase } from "../../perf-debug.ts";
import { PROGRESS_INDETERMINATE_RECIPE } from "../progress-defaults.ts";
import type { UiEnvironmentServices } from "../../ui-environment.ts";
import { FRAME_CONTROL_PATHS, FRAME_CONTROL_RULE, WINDOW_BODY_LAYOUT } from "../frame-defaults.ts";
import { domFontFamily, setFauxBoldFace } from "./dom-fonts.ts";
import { renderStyledText } from "./dom-styled-text.ts";
import {
  frameSource,
  sandboxTokens,
  withDesktopWebChrome,
  withNavigationReports,
} from "./web-view-document.ts";
import { documentHtml } from "./rich-text-document.ts";
import { readRichDocument } from "../rich-text-blocks-read.ts";
import { WINDOW_TYPOGRAPHY } from "../../font-assets.ts";
import { cssColor as color } from "./css-color.ts";
import { layoutDeclarations, paintDeclarations } from "./style-declarations.ts";
import { LOOP_KEYFRAMES_CSS, SPIN_KEYFRAMES_CSS } from "./paint-css.ts";
import { applyColorScheme } from "./color-scheme-preview.ts";
import { supportsTextSelection } from "../../text-selection.ts";
// Private DOM realization for the retained UI protocol (#950).
//
// Browser nodes and browser-shaped operations stop here. The renderer keeps
// one stable native node per mounted widget identity and updates it in place;
// child reconciliation moves existing nodes instead of rebuilding subtrees.

import {
  drawsMenuCaret,
  ICON_LAYOUT_DEFAULTS,
  MENU_CARET,
  MENU_CARET_TRAILING,
  recipeDefaults,
  resolveWidgetStyle,
  phoneControlStyle,
  WINDOW_FOREGROUND,
  widgetPaintContext,
} from "../widget-defaults.ts";
import { InteractionTracker, isPressTarget } from "../interaction-tracker.ts";
import { ICON_ASSETS } from "../icon-assets.ts";
import {
  frameControlMark,
  frameChromeStyle,
  frameRootBase,
  frameRootOverride,
  isFrameChromeKind,
} from "../frame-chrome-style.ts";
import { focusDebug, type InteractionEvents, trackInteractions } from "./interaction-events.ts";

import type {
  CodeEditorAction,
  CanvasTextInput,
  CanvasTextInputArea,
  ContentState,
  ControlState,
  InteractionState,
  LayoutState,
  PaintState,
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
  SemanticsState,
  TerminalSurfaceAction,
  TerminalSurfaceSize,
  TerminalMark,
  TerminalViewport,
  TextStyle,
  WidgetId,
  WidgetKind,
  GlyphState,
  WebViewMessage,
} from "../types.ts";
import type {
  DesktopKeySample,
  DesktopPointerSample,
  DesktopWheelSample,
} from "../../desktop-input-routing.ts";
import { nextPointerPress } from "../pointer-press.ts";
import { attachRichText, type EmbedInfo, type RichTextSurface } from "./rich-text.ts";
import { richTextOptions } from "./rich-text-recipes.ts";
import { placeholderCss, progressCss } from "./recipe-css.ts";
import { SLIDER_MARKS_ATTRIBUTE, SLIDER_WRAPPER_ATTRIBUTE } from "./native-controls-css.ts";
import { projectSliderMarks, releaseSliderMarks } from "./slider-marks.ts";
import { sliderNativeDomain, type SliderNativeDomain } from "../slider-scale.ts";
import { richTextDebug, richTextDebugEnabled } from "./rich-text-debug.ts";
import { pdfBytesFromTallElement } from "./pdf-raster.ts";
import { printSubtree } from "./print.ts";
import { CodeEditorSurface } from "./code-editor.ts";
import { type PageNavigation, reportedNavigation, wireIframeNav } from "./web-view-navigation.ts";
import { DomCanvasSurface } from "./canvas-surface.ts";
import type { CanvasKitLoader } from "./canvas-presentation.ts";
import { TerminalSurface, type TerminalSurfaceEvents } from "./terminal-surface.ts";
import { VectorCanvasSurface } from "./vector-canvas-surface.ts";
import { createPdfPageSurface, type PdfPageSurface } from "./pdf-page-surface.ts";
import { PDF_PAGE_DEFAULT } from "../pdf-page-contract.ts";
import { keyContextFromPath } from "../../browser-key-input.ts";
import { localKeysAttribute } from "../../local-keys.ts";
import { isDesktopBackgroundTarget } from "./chrome-hit.ts";
import { wordAtPoint } from "./dom.ts";
import { tabDbg } from "../../tab-routing-debug.ts";
import { observeProIconCanvases } from "./pro-icon-canvases.ts";
import { layeredBaseSheets } from "./app-styles.ts";
import { clickRouteIndex, shouldRouteAtRoot } from "../event-routing.ts";
import {
  applyWindowFrameDetach,
  DomWindowFrameAttachment,
  DRAG_BLOCK_ATTRIBUTE,
  frameMask,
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
import { glyphBoxStyle, paintGlyph } from "./glyph-painter.ts";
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

interface Attachment {
  /** The widget's authored state as the renderer last received it: what its
   *  look is resolved from (`restyle`). */
  layoutState: LayoutState;
  paintState: PaintState;
  controlState: ControlState;
  semanticsState: SemanticsState;
  /** The layout and paint `restyle` last wrote inline. */
  resolvedLayout: LayoutState;
  resolvedPaint: PaintState;
  /** The tree the attachment is in now (a subtree may move between trees). */
  home: DomTree;
  insetBackground?: InsetBackground;
  titledFrameDisposer?: () => void;
  edgeStrokesDisposer?: () => void;
  edgeStrokesValue?: PaintState["edgeStrokes"];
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
  richText: RichTextSurface | null;
  richTextProfile: RichTextProfile | null;
  codeEditor: CodeEditorSurface | null;
  terminalSurface: TerminalSurface | null;
  vectorCanvasSurface: VectorCanvasSurface | null;
  canvasSurface: DomCanvasSurface | null;
  textInputPeer: HTMLTextAreaElement | null;
  textInputArea: CanvasTextInputArea | null;
  pdfPage: PdfPageSurface | null;
  /** Forwards a focus request to a capability's private native peer (an
   *  editor's content element, a terminal's input). Null for widgets whose
   *  host element or control element is itself the focusable peer. */
  capabilityFocus: (() => void) | null;
  autoGrowRows: number | null;
  readonly capabilityDisposers: Array<() => void>;
  parent: WidgetId | null;
  children: WidgetId[];
  iconClass: string | null;
  /** The `px-` icon this widget shows, as restyle paints it. */
  iconName: string | null;
  glyph: GlyphState | null;
  interactions: Partial<InteractionState>;
  visibilityObserver: IntersectionObserver | null;
  fileDragDisposer: (() => void) | null;
  fileDragBlobUrl: string | null;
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
  /** Under a piecewise scale the native range runs in track positions
   *  (`sliderNativeDomain`): the domain it was last given and the position
   *  last written with the value it shows. Absent: the range runs in values. */
  sliderNative?: { domain: SliderNativeDomain; position: string; value: string; step: number };
  /** The range the native range was last given, so marks follow a change. */
  sliderRange?: { min: number; max: number };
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

export const RETAINED_CSS = `
[hidden] { display:none !important; }
@media print { [data-yore-frame-edge] { display:none; } }
[data-yore-animation="marquee"] { will-change:transform; }
[data-yore-animation="pulse"] { will-change:opacity; }
[data-yore-animation="attention"] { will-change:opacity,transform; }
[data-yore-animation="background-pulse"] { will-change:background-color; }
${LOOP_KEYFRAMES_CSS}
${SPIN_KEYFRAMES_CSS}
@media (prefers-reduced-motion:reduce) { [data-yore-animation] { animation:none !important; } }
${placeholderCss()}
${progressCss()}
@property --yore-progress-phase { syntax:"<length>"; inherits:true; initial-value:0px; }
[data-yore-recipe^="progress"]:indeterminate, [data-yore-recipe^="progress"]:indeterminate::-webkit-progress-bar { background-image:linear-gradient(${String(PROGRESS_INDETERMINATE_RECIPE.angleDegrees)}deg, rgb(var(--c-accent) / ${String(PROGRESS_INDETERMINATE_RECIPE.hatchOpacity)}) ${String(PROGRESS_INDETERMINATE_RECIPE.stops[0] * 100)}%, transparent ${String(PROGRESS_INDETERMINATE_RECIPE.stops[0] * 100)}% ${String(PROGRESS_INDETERMINATE_RECIPE.stops[1] * 100)}%, rgb(var(--c-accent) / ${String(PROGRESS_INDETERMINATE_RECIPE.hatchOpacity)}) ${String(PROGRESS_INDETERMINATE_RECIPE.stops[1] * 100)}% ${String(PROGRESS_INDETERMINATE_RECIPE.stops[2] * 100)}%, transparent ${String(PROGRESS_INDETERMINATE_RECIPE.stops[2] * 100)}%); background-position:var(--yore-progress-phase) 0; background-size:${String(PROGRESS_INDETERMINATE_RECIPE.tileSize)}px ${String(PROGRESS_INDETERMINATE_RECIPE.tileSize)}px; }
[data-yore-recipe^="progress"]:indeterminate { background-color:transparent; }
[data-yore-recipe^="progress"]:indeterminate::-webkit-progress-bar { background-color:rgb(var(--c-accent) / ${String(PROGRESS_INDETERMINATE_RECIPE.trackOpacity)}); }
[data-yore-recipe^="progress"]:indeterminate { animation:var(--yore-progress-animation, yore-retained-progress-march ${String(PROGRESS_INDETERMINATE_RECIPE.periodMs)}ms linear infinite); }
[data-yore-recipe^="progress"]:indeterminate::-webkit-progress-bar { animation:none; }
@keyframes yore-retained-progress-march { to { --yore-progress-phase:${String(PROGRESS_INDETERMINATE_RECIPE.travelX)}px; } }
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
  observeProIconCanvases(root);
}

function applyWindowBodyStyles(attachment: Attachment): void {
  const root = attachment.contentRoot;
  if (attachment.kind !== "window-body" || !root) return;
  const sheets = layeredBaseSheets();
  root.adoptedStyleSheets = [...sheets];
  observeProIconCanvases(root);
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
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  return Object.values(value).every(isWebViewMessage);
}

let retainedGlyphProvider: ((element: HTMLElement, glyph: GlyphState) => void) | null = paintGlyph;

export function setWidgetGlyphProvider(
  provider: (element: HTMLElement, glyph: GlyphState) => void,
): void {
  retainedGlyphProvider = provider;
  for (const tree of mountedTrees) {
    for (const attachment of tree.attachments.values()) {
      if (attachment.kind !== "icon" || !attachment.element.classList.contains("yore-glyph"))
        continue;
      attachment.element.replaceChildren();
      if (attachment.glyph) provider(attachment.element, attachment.glyph);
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
  readonly genericPointerCaptures = new Map<number, { readonly attachment: Attachment }>();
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

  /** The tree that owns `id` now: this one, or the one it was adopted into
   *  (and on, if that tree passed it along again). Calls a native peer bound
   *  at creation makes — a code editor's editing requests — go there. */
  ownerOf(id: WidgetId): DomTree {
    return this.forwarded.get(id)?.ownerOf(id) ?? this;
  }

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
    if (!attachment) return Promise.reject(new Error(`widget ${String(id)} is not realized`));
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
  const root = checkedInvariant(moved[0], "required moved[0]");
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
    for (const [pointerId, pending] of from.nativeButtonPointers)
      if (pending.attachment === attachment) from.nativeButtonPointers.delete(pointerId);
    for (const [pointerId, pending] of from.nativeCheckPointers)
      if (pending.attachment === attachment) from.nativeCheckPointers.delete(pointerId);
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
    attachment.home = tree;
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

// A provisional event callback can install a settlement synchronously.
function hasNativeCheckSettlement(attachment: Attachment): boolean {
  return attachment.nativeCheckSettlement !== undefined;
}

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

/** The value a native range shows, in the slider's units. Under a scale the
 *  range holds a position: the one last written reads back as exactly the
 *  value written (never through the lossy inverse), any other converts. A
 *  move that is not a drag (an assistive increment: one native step, which
 *  is a sliver of a value on a wide segment) means at least one step of the
 *  slider in that direction, or it would snap straight back. */
function observedSliderValue(
  current: Attachment,
  control: HTMLInputElement,
  cause: SliderInputCause = "pointer",
): string {
  const native = current.sliderNative;
  if (!native) return control.value;
  const position = Number(control.value);
  if (control.value === native.position) return native.value;
  const value = native.domain.fromNative(position);
  if (cause === "pointer") return String(value);
  const accepted = Number(native.value);
  const direction = Math.sign(position - Number(native.position));
  if (direction > 0 && value < accepted + native.step) return String(accepted + native.step);
  if (direction < 0 && value > accepted - native.step) return String(accepted - native.step);
  return String(value);
}

/** Show a value on the native range, converting it to a position under a
 *  scale. */
function showNativeSliderValue(
  current: Attachment,
  control: HTMLInputElement,
  value: string,
): void {
  const native = current.sliderNative;
  if (!native) {
    if (control.value !== value) control.value = value;
    return;
  }
  const position = String(native.domain.toNative(Number(value)));
  if (control.value !== position) control.value = position;
  current.sliderNative = { ...native, position, value };
}

/** After an observation under a scale, put the thumb back on the position of
 *  the value the toolkit holds: a drag between two values' positions leaves
 *  the thumb on the snapped value, as a stepped native range would. */
function snapNativeSlider(current: Attachment): void {
  const native = current.sliderNative;
  const control = nativeControl(current);
  if (native && control instanceof HTMLInputElement && control.value !== native.position)
    control.value = native.position;
}

/** Write a projection onto the native range: its limits and value in values,
 *  or in track positions under a scale. ARIA always carries the values. */
function writeNativeSlider(
  current: Attachment,
  control: HTMLInputElement,
  projection: Readonly<{ value: string; min: number; max: number; step: number }>,
): void {
  const domain = sliderNativeDomain(current.controlState.scale, projection.min, projection.max);
  const valueMin = String(projection.min);
  const valueMax = String(projection.max);
  const min = domain ? String(domain.min) : valueMin;
  const max = domain ? String(domain.max) : valueMax;
  const step = domain ? String(domain.step) : String(projection.step);
  const value = domain ? String(domain.toNative(Number(projection.value))) : projection.value;
  current.sliderNative = domain
    ? { domain, position: value, value: projection.value, step: projection.step }
    : undefined;
  // Native ranges sanitize each assignment: limits before the value.
  if (control.min !== min) control.min = min;
  if (control.max !== max) control.max = max;
  if (control.step !== step) control.step = step;
  if (control.value !== value) control.value = value;
  if (control.getAttribute("aria-valuemin") !== valueMin)
    control.setAttribute("aria-valuemin", valueMin);
  if (control.getAttribute("aria-valuemax") !== valueMax)
    control.setAttribute("aria-valuemax", valueMax);
  if (control.getAttribute("aria-valuenow") !== projection.value)
    control.setAttribute("aria-valuenow", projection.value);
  // The range moved (a commit, or a rollback of one): marks follow it.
  const drawn = current.sliderRange;
  if (drawn?.min !== projection.min || drawn.max !== projection.max) {
    current.sliderRange = { min: projection.min, max: projection.max };
    projectSliderControl(current, { min: projection.min, max: projection.max }, projection);
  }
}

/** Redraw a slider's marks and re-express its native range when its marks,
 *  scale, range or orientation changed. */
function projectSliderControl(
  current: Attachment,
  changes: Partial<ControlState>,
  range: Readonly<{ min: number; max: number }> | null = current.sliderProjection?.accepted ?? null,
): void {
  if (
    !("marks" in changes) &&
    !("scale" in changes) &&
    !("orientation" in changes) &&
    !("min" in changes) &&
    !("max" in changes)
  )
    return;
  const layer = current.element.querySelector<HTMLElement>(`[${SLIDER_MARKS_ATTRIBUTE}]`);
  // The range the native range was last given wins over control state that
  // may not have caught up with it yet.
  if (layer)
    projectSliderMarks(
      current.element,
      layer,
      range ? { ...current.controlState, min: range.min, max: range.max } : current.controlState,
    );
  // A scale arrives as control state, not a projection: re-express the
  // accepted projection in the new domain.
  const accepted = current.sliderProjection?.accepted;
  const control = nativeControl(current);
  if ("scale" in changes && accepted && control instanceof HTMLInputElement)
    writeNativeSlider(current, control, accepted);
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
    if (control instanceof HTMLInputElement) showNativeSliderValue(current, control, effect.value);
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
    observedValue: observedSliderValue(current, control, pending.cause),
    notification,
  });
  applyNativeSliderResult(tree, current, event, result);
  snapNativeSlider(current);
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
  const operations = (current.nativeSliderOperations ??= new Map<number, NativeSliderOperation>());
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
      observedValue: observedSliderValue(current, control, pending.cause),
    });
    applyNativeSliderResult(tree, current, event, result);
    snapNativeSlider(current);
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
      : `yore-retained-progress-march ${String(PROGRESS_INDETERMINATE_RECIPE.periodMs)}ms linear infinite`,
  );
}

/** The element a text style is realized as: the inline styles a span, a
 *  code block a pre, a fieldset's caption the legend, a field's caption a
 *  label, and every block style a div. Chosen when the element is made. */
function textElementTag(style: TextStyle | undefined): string {
  switch (style) {
    case "inline":
    case "bold":
    case "code":
      return "span";
    case "codeBlock":
      return "pre";
    case "caption":
      return "label";
    default:
      return "div";
  }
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
      // A wrapper holding the native range (the control element) and the
      // marks layer, so marks and labels never re-realize the slider. The
      // wrapper takes the range's box (native-controls-css.ts); the layer is
      // empty and draws nothing until the slider has marks.
      const wrapper = document.createElement("span");
      wrapper.setAttribute(SLIDER_WRAPPER_ATTRIBUTE, "");
      const input = document.createElement("input");
      input.type = "range";
      const marks = document.createElement("span");
      marks.setAttribute(SLIDER_MARKS_ATTRIBUTE, "");
      // Decoration: the range itself announces the value.
      marks.setAttribute("aria-hidden", "true");
      wrapper.append(marks, input);
      return wrapper;
    }
    case "progress":
      return document.createElement("progress");
    case "image":
      return document.createElement("img");
    case "link":
      return document.createElement("a");
    case "separator":
      return document.createElement("hr");
    case "canvas":
      return document.createElement("canvas");
    case "engine-surface":
    case "terminal-surface":
    case "pdf-page":
    case "vector-canvas":
      return document.createElement("div");
    case "media-player":
      return document.createElement(content.mediaType === "audio" ? "audio" : "video");
    case "web-view": {
      // Sandboxed from the start: no page of it ever loads without.
      const frame = document.createElement("iframe");
      frame.setAttribute("sandbox", sandboxTokens(undefined));
      return frame;
    }
    case "rich-text-editor":
    case "code-editor":
      return document.createElement("div");
    case "text":
      return document.createElement(textElementTag(content.textStyle));
    case "icon":
    case "badge":
      return document.createElement("span");
    case "list":
      return document.createElement("ul");
    case "application-window":
      return document.createElement("section");
    case "window-body":
      return document.createElement("div");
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

function observedBoxSize(
  entry: ResizeObserverEntry,
  element: HTMLElement,
): { width: number; height: number } {
  // Older hosts can omit the optional observation detail or report no boxes.
  const dimensions: { readonly borderBoxSize?: readonly ResizeObserverSize[] } = entry;
  const box = dimensions.borderBoxSize?.at(0);
  if (box && box.inlineSize > 0 && box.blockSize > 0)
    return { width: box.inlineSize, height: box.blockSize };
  if (entry.contentRect.width > 0 && entry.contentRect.height > 0)
    return { width: entry.contentRect.width, height: entry.contentRect.height };
  return {
    width: element.clientWidth || element.getBoundingClientRect().width,
    height: element.clientHeight || element.getBoundingClientRect().height,
  };
}

function setStyle(style: CSSStyleDeclaration, name: string, value: string | undefined): void {
  if (value === undefined) style.removeProperty(name);
  else style.setProperty(name, value);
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
  if (active === attachment.textInputPeer) return active;
  for (let node: Node | null = active; node; ) {
    if (node === attachment.element) return active;
    node = node.parentNode ?? (node instanceof ShadowRoot ? node.host : null);
  }
  return null;
}

function applyLayout(element: HTMLElement, changes: Partial<LayoutState>): void {
  const style = element.style;
  const traits = { contentMinimum: !(element instanceof HTMLCanvasElement) };
  for (const [property, value] of layoutDeclarations(changes, traits))
    setStyle(style, property, value);
  if (isReplaced(element) && STRETCH_KEYS.some((key) => key in changes)) stretchReplaced(element);
  if ("verticalAlignment" in changes) applyVerticalAlignment(element, changes.verticalAlignment);
  if ("hidden" in changes) element.hidden = changes.hidden ?? false;
}

/** An element whose `auto` size is its own intrinsic size (a canvas's
 *  backing, an image's pixels), not the space its offsets leave. */
function isReplaced(element: HTMLElement): boolean {
  return (
    element instanceof HTMLCanvasElement ||
    element instanceof HTMLImageElement ||
    element instanceof HTMLVideoElement
  );
}

/** The layout keys that decide whether a positioned axis is Fill. */
const STRETCH_KEYS: readonly (keyof LayoutState)[] = [
  "position",
  "mode",
  "inset",
  "top",
  "right",
  "bottom",
  "left",
  "width",
  "height",
];

/** CSS's keyword for "fill the space the offsets leave", where supported. */
let stretchKeyword: string | undefined;
function stretchValue(): string {
  stretchKeyword ??=
    typeof CSS !== "undefined" && CSS.supports("width", "stretch")
      ? "stretch"
      : "-webkit-fill-available";
  return stretchKeyword;
}

/** Positioned Fill is `auto` between two offsets (sdk/gui/sizing.ts), which
 *  stretches a box but leaves a replaced element at its intrinsic size: a
 *  Fill canvas drew at the default 300x150, or at its backing (Clock's face,
 *  140 in a 180 box). Such an axis is written as `stretch` instead, which
 *  fills the same space for any element (Yoga, under Skia, already does). */
function stretchReplaced(element: HTMLElement): void {
  const style = element.style;
  const positioned = style.position === "absolute" || style.position === "fixed";
  for (const [axis, start, end] of [
    ["width", "left", "right"],
    ["height", "top", "bottom"],
  ] as const) {
    const current = style.getPropertyValue(axis);
    const stretched = current === "stretch" || current === "-webkit-fill-available";
    const between =
      positioned &&
      (current === "auto" || stretched) &&
      style.getPropertyValue(start) !== "" &&
      style.getPropertyValue(start) !== "auto" &&
      style.getPropertyValue(end) !== "" &&
      style.getPropertyValue(end) !== "auto";
    if (between && !stretched) style.setProperty(axis, stretchValue());
    else if (!between && stretched) style.setProperty(axis, "auto");
  }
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
  let current = element;
  for (;;) {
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
  for (const [property, value] of paintDeclarations(changes)) setStyle(style, property, value);
  if ("animation" in changes) setAttribute(element, "data-yore-animation", changes.animation?.kind);
  if ("colorScheme" in changes) applyColorScheme(element, changes.colorScheme);
  if ("brightness" in changes)
    setStyle(
      style,
      "--yore-brightness",
      changes.brightness === undefined ? undefined : String(changes.brightness),
    );
  if ("saturation" in changes)
    setStyle(
      style,
      "--yore-saturation",
      changes.saturation === undefined ? undefined : String(changes.saturation),
    );
  if ("brightness" in changes || "saturation" in changes) {
    const brightness = style.getPropertyValue("--yore-brightness");
    const saturation = style.getPropertyValue("--yore-saturation");
    setStyle(
      style,
      "filter",
      [brightness && `brightness(${brightness})`, saturation && `saturate(${saturation})`]
        .filter(Boolean)
        .join(" ") || undefined,
    );
  }
  if ("scrollbar" in changes) setAttribute(element, "data-yore-scrollbar", changes.scrollbar);
  // A marker only: a `scrollbar-width` here would give Chromium's native
  // scrollbar precedence over the WebKit face (see scrollbarWidthStyleValue).
  if ("scrollbars" in changes) setAttribute(element, "data-yore-scrollbars", changes.scrollbars);
  if ("typography" in changes) {
    if (alignedButtons.has(element)) {
      style.setProperty("justify-content", BUTTON_JUSTIFY[style.textAlign] ?? "center");
      // The white-space shorthand just reset its collapse half.
      style.setProperty("white-space-collapse", "preserve");
    }
  }
  if ("recipe" in changes) setAttribute(element, "data-yore-recipe", changes.recipe);
}

// Where the pointer and focus are, across every tree the renderer mounts
// (one pointer, one focus). Fed by `trackInteractions` once a tree mounts.
const interactions = new InteractionTracker<Attachment>();
/** Nodes that mark where the keyboard is inside a focus stop
 *  (`PaintState.focusMark`): restyled whenever focus or its visibility moves. */
const focusMarks = new Set<Attachment>();

/** A focus mark shows its ring while the focused widget around it has
 *  keyboard-visible focus. */
function focusMarkVisible(attachment: Attachment): boolean {
  if (attachment.paintState.focusMark) focusMarks.add(attachment);
  else {
    focusMarks.delete(attachment);
    return false;
  }
  const focused = interactions.focused();
  if (!focused || !interactions.focusVisible() || focused.home !== attachment.home) return false;
  const tree = attachment.home;
  for (let id = attachment.parent; id !== null; ) {
    const node = tree.attachments.get(id);
    if (!node) return false;
    if (node === focused) return true;
    id = node.parent;
  }
  return false;
}
const attachmentOfElement = new WeakMap<EventTarget, Attachment>();
let interactionEvents: InteractionEvents | null = null;

// `localStorage["yore.dom.interactionDebug"] = "1"` → every observation
// change the tracker reports, with the widgets it restyles.
let interactionDebugFlag: boolean | null = null;
function interactionDebug(): boolean {
  if (interactionDebugFlag === null) {
    try {
      interactionDebugFlag = localStorage.getItem("yore.dom.interactionDebug") === "1";
    } catch {
      interactionDebugFlag = false;
    }
  }
  return interactionDebugFlag;
}

function ensureInteractionEvents(): void {
  if (interactionEvents || typeof document === "undefined") return;
  interactionEvents = trackInteractions(interactions, {
    widget: (element) => {
      const attachment = attachmentOfElement.get(element);
      return attachment && !attachment.home.stopped ? attachment : undefined;
    },
    pressTarget: (path) =>
      path.find((attachment) => isPressTarget(attachment.kind, attachment.interactions)) ?? null,
    spacePresses: (attachment) =>
      attachment.kind === "button" || attachment.kind === "checkbox" || attachment.kind === "radio",
    changed: (changed) => {
      if (interactionDebug())
        console.debug(
          "[dom-interaction] changed",
          [...changed].map(
            (a) => `${a.kind}#${String(a.id)} ${JSON.stringify(interactions.observe(a))}`,
          ),
        );
      for (const attachment of changed) {
        restyle(attachment);
        // A child's parent-hover look follows its parent's hover.
        for (const id of attachment.children) {
          const child = attachment.home.attachments.get(id);
          if (child?.paintState.states?.parentHover) restyle(child);
        }
      }
      // A focus mark follows the focus around it.
      for (const mark of focusMarks) {
        if (mark.home.stopped || mark.home.attachments.get(mark.id) !== mark)
          focusMarks.delete(mark);
        else restyle(mark);
      }
    },
  });
}

// Inline keys that one CSS shorthand writes together with others: when one
// changes, the whole group is written again, shorthand first (the order
// `layoutDeclarations`/`paintDeclarations` emit in), so a shorthand never
// clears a longhand still in force.
const LAYOUT_GROUPS: readonly (readonly string[])[] = [
  ["mode", "inline", "position"],
  // A centred offset is written as `left`/`top`, after them.
  ["left", "centerLeft"],
  ["top", "centerTop"],
  [
    "padding",
    "paddingTop",
    "paddingRight",
    "paddingBottom",
    "paddingLeft",
    "paddingTopSafeArea",
    "paddingRightSafeArea",
    "paddingBottomSafeArea",
    "paddingLeftSafeArea",
  ],
  ["margin", "marginLeft", "marginRight"],
];
const PAINT_GROUPS: readonly (readonly string[])[] = [
  [
    "background",
    "overlay",
    "ruledLines",
    "gridLines",
    "linearGradient",
    "repeatingLinearGradient",
    "radialGradient",
    "texture",
    "maskImage",
  ],
  ["border", "borderTop", "borderRight", "borderBottom", "borderLeft"],
  ["shadow", "shadows"],
  ["brightness", "saturation"],
];

/** What differs between two resolved states, as two writes: the keys that
 *  are gone (removed first, so a removed shorthand cannot clear a value the
 *  second write sets) and the keys that are new or changed, with their
 *  shorthand groups. */
function styleChanges<T extends object>(
  before: T,
  after: T,
  groups: readonly (readonly string[])[],
): { removed: Partial<T>; set: Partial<T> } | null {
  const was = before as Record<string, unknown>;
  const now = after as Record<string, unknown>;
  const removed: Record<string, undefined> = {};
  const set: Record<string, unknown> = {};
  let changed = false;
  for (const key of Object.keys(was))
    if (!(key in now)) {
      removed[key] = undefined;
      changed = true;
    }
  for (const key of Object.keys(now))
    if (!(key in was) || JSON.stringify(was[key]) !== JSON.stringify(now[key])) {
      set[key] = now[key];
      changed = true;
    }
  if (!changed) return null;
  for (const group of groups) {
    if (!group.some((key) => key in set || key in removed)) continue;
    for (const key of group) if (key in now) set[key] = now[key];
  }
  return { removed: removed as Partial<T>, set: set as Partial<T> };
}

function defined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T;
}

function hasDecoration(typography: PaintState["typography"]): boolean {
  return typography !== undefined && ("underline" in typography || "strike" in typography);
}

/** A window frame's base style: the shared frame look under its state,
 *  less the opacity, which the frame's fade owns in this renderer. */
function windowFrameBase(frame: DomWindowFrameAttachment): {
  layout: LayoutState;
  paint: PaintState;
} {
  const { layout, paint } = frameRootBase(frame.chromeEnvironment());
  const { opacity: _opacity, ...rest } = paint;
  return { layout: { ...layout, position: "absolute" }, paint: rest };
}

/** Write a widget's look inline: its authored state over its recipe's typed
 *  defaults, in the states it is in now — hover, press, focus, selection,
 *  enablement, its place among its siblings — resolved by
 *  `resolveWidgetStyle`, exactly as the Skia renderer resolves it. */
function restyle(attachment: Attachment): void {
  const tree = attachment.home;
  if (tree.stopped || tree.attachments.get(attachment.id) !== attachment) return;
  const parent = attachment.parent === null ? undefined : tree.attachments.get(attachment.parent);
  const siblings = parent?.children ?? [attachment.id];
  const iconChild = attachment.children.some((id) => {
    const child = tree.attachments.get(id);
    return child?.kind === "icon" && child.iconClass !== null;
  });
  const windowActive = enclosingFrame(attachment)?.chromeEnvironment().active !== false;
  const context = widgetPaintContext(
    attachment.kind,
    {
      paint: attachment.paintState,
      control: attachment.controlState,
      semantics: attachment.semanticsState,
      interactions: attachment.interactions as InteractionState,
    },
    {
      firstSibling: siblings[0] === attachment.id,
      lastSibling: siblings[siblings.length - 1] === attachment.id,
      iconChild,
    },
    {
      ...interactions.observe(attachment),
      ...(!windowActive
        ? {
            focused: false,
            focusVisible: false,
            focusWithin: false,
            focusWithinVisible: false,
          }
        : {}),
      parentHovered: parent ? interactions.observe(parent).hovered : false,
      focusMarkVisible: focusMarkVisible(attachment) && windowActive,
    },
  );
  let resolved = resolveWidgetStyle(
    attachment.layoutState,
    attachment.paintState,
    context,
    attachment.windowFrame
      ? windowFrameBase(attachment.windowFrame)
      : attachment.kind === "icon" && attachment.glyph === null
        ? ICON_BASE
        : undefined,
  );
  if (document.documentElement.classList.contains("mobile"))
    resolved = phoneControlStyle(
      attachment.kind,
      resolved,
      {
        layout: attachment.layoutState,
        paint: attachment.paintState,
      },
      {
        compoundCheckControl:
          (attachment.kind === "checkbox" || attachment.kind === "radio") &&
          attachment.controlElement !== null,
      },
    );
  if (attachment.windowFrame)
    resolved = {
      ...resolved,
      paint: {
        ...resolved.paint,
        ...frameRootOverride(attachment.windowFrame.chromeEnvironment()),
      },
    };
  if (isFrameChromeKind(attachment.kind)) {
    const frame = enclosingFrame(attachment);
    if (frame)
      resolved = frameChromeStyle(
        attachment.kind,
        resolved,
        frame.chromeEnvironment(),
        context.pressed ?? false,
      );
  }
  const { states: _states, ...paint } = resolved.paint;
  const nextPaint = defined({
    ...paint,
    ...(paint.typography && Object.keys(paint.typography).length
      ? { typography: defined(paint.typography) }
      : { typography: undefined }),
  }) as PaintState;
  const caret = menuCaretOf(attachment, nextPaint, iconChild);
  // An inset fill is drawn by a peer behind the content; the node has none.
  let elementPaint = insetFill(attachment, nextPaint);
  // A code editor's layers cover its host, so it draws its outline itself.
  if (attachment.codeEditor) {
    attachment.codeEditor.windowActive(windowActive);
    attachment.codeEditor.outline(elementPaint.outline);
    const { outline: _outline, ...rest } = elementPaint;
    elementPaint = rest;
  }
  // A caret or an inset fill is placed against the node's own box.
  const nextLayout = defined(
    (caret || elementPaint !== nextPaint) && resolved.layout.position === undefined
      ? { ...resolved.layout, position: "relative" as const }
      : resolved.layout,
  );
  const element = attachment.windowContent ?? attachment.element;
  syncMenuCaret(attachment, caret);
  if (attachment.kind === "icon" && attachment.glyph === null)
    paintIconMask(element, attachment.iconName, {
      fill: elementPaint.background === undefined,
      display: nextLayout.mode === undefined,
      align: nextLayout.lineAlign === undefined,
    });
  syncControlMark(attachment, nextPaint, context.hovered === true);
  const layout = styleChanges(attachment.resolvedLayout, nextLayout, LAYOUT_GROUPS);
  if (layout) {
    const write = () => {
      applyLayout(element, layout.removed);
      applyLayout(element, layout.set);
    };
    if (attachment.windowFrame)
      attachment.windowFrame.applyAuthoredLayout(write, "height" in attachment.layoutState);
    else write();
    attachment.resolvedLayout = nextLayout;
  }
  const paintChanges = styleChanges(attachment.resolvedPaint, elementPaint, PAINT_GROUPS);
  if (
    paintChanges &&
    focusDebug() &&
    (context.focused ||
      "outline" in paintChanges.set ||
      "outline" in paintChanges.removed ||
      "shadow" in paintChanges.set ||
      "shadow" in paintChanges.removed)
  )
    console.debug(
      "[dom-focus] restyle",
      `${attachment.kind}#${String(attachment.id)}`,
      `set=${Object.keys(paintChanges.set).join(",")}`,
      `removed=${Object.keys(paintChanges.removed).join(",")}`,
      `focused=${String(context.focused)} visible=${String(context.focusVisible)}`,
    );
  if (paintChanges) {
    applyPaint(element, paintChanges.removed);
    applyPaint(element, paintChanges.set);
    // A decoration the typography no longer names is the element's own again.
    if (
      hasDecoration(attachment.resolvedPaint.typography) &&
      !hasDecoration(elementPaint.typography)
    )
      element.style.removeProperty("text-decoration");
    attachment.resolvedPaint = elementPaint;
  }
}

/** An icon's box, as Skia gives it (scene-layout). */
const ICON_BASE = { layout: ICON_LAYOUT_DEFAULTS } as const;

/** Hand a node's inset fill (`backgroundInset`) to its peer and return the
 *  paint the node itself keeps: without its fill. */
function insetFill(attachment: Attachment, paint: PaintState): PaintState {
  if (!paint.backgroundInset) {
    attachment.insetBackground?.dispose();
    attachment.insetBackground = undefined;
    return paint;
  }
  attachment.insetBackground ??= new InsetBackground(attachment.element);
  attachment.insetBackground.update(paint);
  const {
    background: _background,
    overlay: _overlay,
    linearGradient: _linear,
    radialGradient: _radial,
    repeatingLinearGradient: _repeating,
    ...rest
  } = paint;
  return rest;
}

/** Which caret a button draws (MENU_CARET), as Skia decides it: an
 *  icon-only tool button that opens a menu draws one in its corner, a
 *  labeled picker (`menuCaret: "trailing"`) one after its label. */
function menuCaretOf(
  attachment: Attachment,
  paint: PaintState,
  iconChild: boolean,
): "corner" | "trailing" | null {
  if (paint.menuCaret === "trailing") return "trailing";
  return drawsMenuCaret(
    paint.recipe,
    attachment.semanticsState.hasPopup,
    iconChild,
    paint.menuCaret,
  )
    ? "corner"
    : null;
}

const menuCarets = new WeakMap<Attachment, { element: HTMLElement; kind: string }>();

/** Keep a button's caret element (a sprite masked in its own colour,
 *  outside its accessibility tree and hit testing) in step with `caret`. */
function syncMenuCaret(attachment: Attachment, caret: "corner" | "trailing" | null): void {
  const host = attachment.element;
  const current = menuCarets.get(attachment);
  if (!caret) {
    current?.element.remove();
    menuCarets.delete(attachment);
    return;
  }
  if (current?.kind === caret) {
    if (current.element.parentNode !== host) host.append(current.element);
    return;
  }
  current?.element.remove();
  const geometry = caret === "corner" ? MENU_CARET : MENU_CARET_TRAILING;
  const element = document.createElement("span");
  element.setAttribute("aria-hidden", "true");
  element.dataset.yoreMenuCaret = caret;
  const mask = `url("${new URL(`../../../../${ICON_ASSETS[geometry.icon]}`, import.meta.url).href}") center/contain no-repeat`;
  Object.assign(element.style, {
    position: "absolute",
    right: `${String(geometry.right)}px`,
    width: `${String(geometry.width)}px`,
    height: `${String(geometry.height)}px`,
    backgroundColor: "currentColor",
    mask,
    webkitMask: mask,
    pointerEvents: "none",
  });
  if (caret === "corner") element.style.bottom = `${String(MENU_CARET.bottom)}px`;
  else element.style.top = `calc(50% - ${String(MENU_CARET_TRAILING.height / 2)}px)`;
  host.append(element);
  menuCarets.set(attachment, { element, kind: caret });
}

const controlMarks = new WeakMap<Attachment, { element: HTMLElement; key: string }>();

/** Keep a window control's hover mark (frameControlMark, which Skia draws
 *  too) as an element in the control: a glyph masked in its colour, or one
 *  or two rules, faded in while the control is hovered. */
function syncControlMark(attachment: Attachment, paint: PaintState, hovered: boolean): void {
  const frame = enclosingFrame(attachment);
  const env = frame?.chromeEnvironment();
  const mark = env
    ? frameControlMark(attachment.kind, {
        unsaved: env.unsaved,
        paper: env.options.paper === true,
        collapsed: env.collapsed ?? false,
        touchDialog: env.touchDialog ?? false,
      })
    : null;
  const host = attachment.element;
  const current = controlMarks.get(attachment);
  if (!mark) {
    current?.element.remove();
    controlMarks.delete(attachment);
    return;
  }
  // The shared inset is from the border box; the element sits in the padding box.
  const border = paint.border?.width ?? 0;
  const key = JSON.stringify([mark.shape, mark.inset - border, mark.color]);
  let element = current?.element;
  if (!element || current?.key !== key) {
    element?.remove();
    element = document.createElement("span");
    element.setAttribute("aria-hidden", "true");
    element.dataset.yoreControlMark = mark.shape;
    const ink =
      "token" in mark.color && mark.color.token === "inherit" ? "currentColor" : color(mark.color);
    const style: Partial<CSSStyleDeclaration> = {
      position: "absolute",
      pointerEvents: "none",
      transition: "opacity 0.15s ease",
    };
    if (mark.shape === "close" || mark.shape === "maximize") {
      const mask = `url("${frameMask(FRAME_CONTROL_PATHS[mark.shape])}") center/contain no-repeat`;
      Object.assign(style, {
        inset: `${String(mark.inset - border)}px`,
        backgroundColor: ink,
        mask,
        webkitMask: mask,
      });
    } else {
      const rule = FRAME_CONTROL_RULE;
      Object.assign(style, {
        left: `${String(rule.inset)}px`,
        right: `${String(rule.inset)}px`,
        height: `${String(rule.thickness)}px`,
      });
      if (mark.shape === "rule-bottom")
        Object.assign(style, {
          bottom: `${String(3 - border - rule.thickness)}px`,
          background: ink,
        });
      else
        Object.assign(style, {
          top: "50%",
          transform: "translateY(-50%)",
          background: mark.shape === "rule-double" ? "transparent" : ink,
          boxShadow:
            mark.shape === "rule-double"
              ? `0 -${String(rule.collapsedOffset)}px 0 ${ink}, 0 ${String(rule.collapsedOffset)}px 0 ${ink}`
              : "",
        });
    }
    Object.assign(element.style, style);
    controlMarks.set(attachment, { element, key });
  }
  if (element.parentNode !== host) host.append(element);
  element.style.opacity = hovered || mark.alwaysShown ? "1" : "0";
}

/** The window frame a widget is part of, if any. */
function enclosingFrame(attachment: Attachment): DomWindowFrameAttachment | null {
  for (let current: Attachment | undefined = attachment; current; ) {
    if (current.windowFrame) return current.windowFrame;
    current = current.parent === null ? undefined : current.home.attachments.get(current.parent);
  }
  return null;
}

/** Restyle a window's chrome parts after its frame state changed. Nested
 *  windows have their own frame and are left alone. */
function restyleChrome(window: Attachment): void {
  restyle(window);
  const visit = (attachment: Attachment) => {
    const observed = interactions.observe(attachment);
    if (
      isFrameChromeKind(attachment.kind) ||
      observed.focused ||
      observed.focusWithin ||
      attachment.paintState.focusMark
    )
      restyle(attachment);
    for (const id of attachment.children) {
      const child = attachment.home.attachments.get(id);
      if (child && !child.windowFrame) visit(child);
    }
  };
  visit(window);
}

/** Restyle the children whose look depends on their place among their
 *  siblings, and the parent whose look depends on an icon child. */
function restyleRelations(tree: DomTree, parent: Attachment): void {
  for (const id of parent.children) {
    const child = tree.attachments.get(id);
    const defaults = child && recipeDefaults(child.paintState.recipe);
    if (defaults && (defaults.firstSibling || defaults.lastSibling || defaults.nonFirstSibling))
      restyle(child);
  }
  if (recipeDefaults(parent.paintState.recipe)?.disabledDirectIcon) restyle(parent);
}

function setLeadingText(element: HTMLElement, text: string): void {
  const first = element.firstChild;
  if (first?.nodeType === Node.TEXT_NODE) first.nodeValue = text;
  else element.insertBefore(document.createTextNode(text), first);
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
      element.style.backgroundColor = `light-dark(rgb(0 0 0 / ${String(backdrop.light)}), rgb(0 0 0 / ${String(backdrop.dark)}))`;
    } else if (attachment.surfaceBackdropRestore !== undefined) {
      element.style.backgroundColor = attachment.surfaceBackdropRestore;
      attachment.surfaceBackdropRestore = undefined;
    }
  }
  if ("elementId" in changes) setAttribute(element, "id", changes.elementId);
  if ("documentTitle" in changes && kind === "window-title") {
    setAttribute(element, "data-document-title", changes.documentTitle ? "" : undefined);
  }
  if ("windowTitleIcon" in changes)
    setAttribute(element, "data-window-title-icon", changes.windowTitleIcon ? "" : undefined);
  if ("windowTitleLabel" in changes && kind === "window-title-label") {
    setLeadingText(element, changes.windowTitleLabel ?? "");
  }
  if (changes.styledText && (attachment.contentElement || attachment.children.length === 0)) {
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
    const value = "text" in changes ? (changes.text ?? "") : element.textContent;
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

  if ("glyph" in changes && kind === "icon") {
    const glyph = changes.glyph;
    attachment.glyph = glyph ?? null;
    element.classList.toggle("yore-glyph", glyph !== undefined);
    const metric = (name: string, value: string | number | undefined) => {
      if (value === undefined) element.style.removeProperty(name);
      else element.style.setProperty(name, String(value));
    };
    metric("--yore-glyph-size", glyph && `${String(glyph.metrics.box)}px`);
    metric("--yore-glyph-icon", glyph && `${String(glyph.metrics.icon)}px`);
    metric("--yore-glyph-overlay", glyph?.metrics.overlay && `${String(glyph.metrics.overlay)}px`);
    metric(
      "--yore-glyph-overlay-offset",
      glyph?.metrics.overlayOffset !== undefined
        ? `${String(glyph.metrics.overlayOffset)}px`
        : undefined,
    );
    metric("--yore-glyph-inside", glyph?.metrics.inside && `${String(glyph.metrics.inside)}px`);
    metric("--yore-glyph-badge", glyph?.metrics.badge && `${String(glyph.metrics.badge)}px`);
    metric("--yore-glyph-accent", glyph?.metrics.accent);
    glyphBoxStyle(element.style, glyph);
    element.replaceChildren();
    if (glyph) retainedGlyphProvider?.(element, glyph);
  }
  if (element instanceof HTMLImageElement) {
    if ("imageSource" in changes) {
      if (changes.imageSource === undefined) element.removeAttribute("src");
      else element.src = changes.imageSource;
    }
    if ("imageAlt" in changes) element.alt = changes.imageAlt ?? "";
    if ("imageFit" in changes) element.style.objectFit = changes.imageFit ?? "";
    if ("imageDeferred" in changes) element.loading = changes.imageDeferred ? "lazy" : "eager";
  }
  if (element instanceof HTMLMediaElement) {
    mediaElementPlayer(element).sync(changes);
    if ("mediaFit" in changes) element.style.objectFit = changes.mediaFit ?? "";
    if ("mediaPixelated" in changes)
      element.style.imageRendering = changes.mediaPixelated ? "pixelated" : "auto";
  }
  if (element instanceof HTMLIFrameElement) {
    // Before the page: the flags are read as a load starts.
    if ("webSandbox" in changes) element.setAttribute("sandbox", sandboxTokens(changes.webSandbox));
    const hasSource = "webSource" in changes;
    const hasDocument = "webDocument" in changes;
    const source =
      hasSource && changes.webSource !== undefined
        ? frameSource(changes.webSource, document.baseURI)
        : null;
    if (source !== null) {
      element.removeAttribute("srcdoc");
      element.src = source;
    } else if (hasDocument && changes.webDocument !== undefined) {
      if (changes.webHeld) setInert(element, "loading", true);
      element.removeAttribute("src");
      const page = changes.webDesktopChrome
        ? withDesktopWebChrome(changes.webDocument)
        : changes.webDocument;
      element.srcdoc = element.sandbox.contains("allow-scripts")
        ? withNavigationReports(page)
        : page;
    } else {
      if (hasSource) element.removeAttribute("src");
      if (hasDocument) element.removeAttribute("srcdoc");
    }
  }
  if ("headingLevel" in changes) {
    if (changes.headingLevel === undefined) element.removeAttribute("aria-level");
    else element.setAttribute("aria-level", String(changes.headingLevel));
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
  if ("codeEditor" in changes && changes.codeEditor && attachment.codeEditor) {
    attachment.codeEditor.update(changes.codeEditor);
  } else if (attachment.codeEditor) attachment.codeEditor.refresh();
  if ("vectorCanvas" in changes && changes.vectorCanvas && attachment.vectorCanvasSurface) {
    attachment.vectorCanvasSurface.update(changes.vectorCanvas);
  }
  if (changes.pdfPage && attachment.pdfPage) attachment.pdfPage.update(changes.pdfPage);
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
  element.style.height = `${String(Math.min(contentHeight, maxHeight))}px`;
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
    if ("orientation" in changes) {
      const orientation = changes.orientation === "vertical" ? "vertical" : undefined;
      setAttribute(element, "data-yore-orientation", orientation);
      // The wrapper takes the range's box, transposed when vertical.
      if (attachment.element !== element)
        setAttribute(attachment.element, "data-yore-orientation", orientation);
    }
  }
  if ("value" in changes) {
    const value = changes.value ?? "";
    if (input && input.value !== value) input.value = value;
  }
  if ("checked" in changes && element instanceof HTMLInputElement) {
    element.checked = changes.checked ?? false;
    attachment.reportedChecked = element.checked;
  }
  if ("group" in changes && element instanceof HTMLInputElement)
    setAttribute(element, "name", changes.group);
  if ("enabled" in changes) {
    if ("disabled" in element) (element as HTMLButtonElement).disabled = changes.enabled === false;
    // An element with no native disabled state (a box, a list) is disabled
    // the way the Skia renderer's hit test treats it: nothing in it takes
    // pointer, focus or keys.
    else setInert(attachment.element, "disabled", changes.enabled === false);
  }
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
  // Safari's own attribute: "off" stops an on-screen keyboard correcting
  // words. Absent writes nothing, so a prose field keeps the browser's default.
  if ("autocorrect" in changes && input)
    setAttribute(
      input,
      "autocorrect",
      changes.autocorrect === undefined ? undefined : changes.autocorrect ? "on" : "off",
    );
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

/** Why a subtree is inert: the semantic flag, a disabled element with no
 *  native disabled state, or a held page (`webHeld`) that is not loaded. */
type InertReason = "semantic" | "disabled" | "loading";
const inertReasons = new WeakMap<HTMLElement, Partial<Record<InertReason, boolean>>>();

/** Whether a browser focuses `element` without a tabindex (a control, a link,
 *  an editable region). */
function nativelyFocusable(element: HTMLElement): boolean {
  return (
    element.isContentEditable ||
    element.matches("a[href], button, input, select, textarea, iframe, summary, [contenteditable]")
  );
}

function setInert(subtree: HTMLElement, reason: InertReason, on: boolean): void {
  const reasons = inertReasons.get(subtree) ?? {};
  reasons[reason] = on;
  inertReasons.set(subtree, reasons);
  subtree.inert = Object.values(reasons).includes(true);
}

function applySemantics(
  element: HTMLElement,
  changes: Partial<SemanticsState>,
  subtree: HTMLElement,
): void {
  const peer = (id: WidgetId | undefined): HTMLElement | null => {
    if (id === undefined) return null;
    for (const tree of mountedTrees) {
      const attachment = tree.attachments.get(id);
      if (attachment) return semanticsControl(attachment);
    }
    return null;
  };
  // Element reflection also works from an editor's shadow root to an overlay
  // in the containing document; IDREF strings cannot cross that boundary.
  if ("controls" in changes) {
    const target = peer(changes.controls);
    element.ariaControlsElements = target ? [target] : [];
  }
  if ("activeDescendant" in changes)
    element.ariaActiveDescendantElement = peer(changes.activeDescendant);
  if ("describedBy" in changes) {
    const target = peer(changes.describedBy);
    element.ariaDescribedByElements = target ? [target] : [];
  }
  // Composite controls put ordinary semantics on their inner native peer;
  // inert belongs on the wrapper so labels and all descendants are covered.
  if ("inert" in changes)
    perfPhase("inert-native", () => {
      setInert(subtree, "semantic", changes.inert ?? false);
    });
  if ("capturesInput" in changes) {
    element.toggleAttribute("data-capture-input", changes.capturesInput ?? false);
  }
  if ("role" in changes) setAttribute(element, "role", changes.role);
  if ("label" in changes) setAttribute(element, "aria-label", changes.label);
  if ("description" in changes) setAttribute(element, "aria-description", changes.description);
  // `tabindex="-1"` leaves an element focusable by a click, so a widget that
  // is not focusable (an icon's glyph) has no tabindex at all; only a native
  // control, which a browser focuses anyway, keeps -1 to leave the Tab order.
  if ("focusable" in changes && !("tabIndex" in changes)) {
    if (changes.focusable) element.tabIndex = 0;
    else if (nativelyFocusable(element)) element.tabIndex = -1;
    else element.removeAttribute("tabindex");
  }
  if ("tabIndex" in changes) setAttribute(element, "tabindex", changes.tabIndex?.toString());
  if ("orientation" in changes) setAttribute(element, "aria-orientation", changes.orientation);
  if ("valueNow" in changes) setAttribute(element, "aria-valuenow", changes.valueNow?.toString());
  if ("valueMin" in changes) setAttribute(element, "aria-valuemin", changes.valueMin?.toString());
  if ("valueMax" in changes) setAttribute(element, "aria-valuemax", changes.valueMax?.toString());
  if ("valueText" in changes) setAttribute(element, "aria-valuetext", changes.valueText);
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
  if ("accessKey" in changes)
    setAttribute(
      element,
      "aria-keyshortcuts",
      changes.accessKey ? `Alt+${changes.accessKey.toUpperCase()}` : undefined,
    );
}

/** Under the html-in-canvas compositor a desktop-layer root's `bottom` does
 *  not resolve against the viewport, so a root placed from the bottom edge
 *  is placed from the top instead and moved on every viewport resize. */
function anchorDesktopLayerToViewport(tree: DomTree, element: HTMLElement): void {
  const view = element.ownerDocument.defaultView;
  if (!view || !element.ownerDocument.documentElement.dataset.htmlCanvasHosts) return;
  const computed = view.getComputedStyle(element);
  if (computed.bottom === "auto" || element.style.top) return;
  const left = parseFloat(computed.left) || 0;
  const bottom = parseFloat(computed.bottom) || 0;
  const place = (): void => {
    element.style.left = `${String(left)}px`;
    element.style.bottom = "auto";
    element.style.top = `${String(Math.max(0, (view.innerHeight || 0) - bottom - element.offsetHeight))}px`;
  };
  place();
  view.addEventListener("resize", place);
  tree.listeners.push(() => {
    view.removeEventListener("resize", place);
  });
}

function applyInteractions(
  tree: DomTree,
  attachment: Attachment,
  changes: Partial<InteractionState>,
): void {
  for (const key of Object.keys(changes) as Array<keyof InteractionState>) {
    const value = changes[key];
    if (value === undefined) Reflect.deleteProperty(attachment.interactions, key);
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
      // The first sample waits for a microtask, not this call: this runs
      // inside the toolkit's flush, and a resize handler that claims a
      // surface and then commands it (a painting Canvas handing its surface
      // to a worker) needs its own patch applied first, which a nested flush
      // cannot do. Emitting here broke every desktop toy game whose host
      // measured its new layer (G5).
      queueMicrotask(emit);
      requestAnimationFrame(emit);
    } else tree.resizeObserver.unobserve(attachment.element);
  }
  if ("keyboard" in changes || "localKeys" in changes) {
    // Window-wide observers (menus, modifier tracking) do not make every
    // descendant a local keyboard control. Only the controls themselves do.
    const keys =
      attachment.kind === "window-body" ? null : localKeysAttribute(attachment.interactions);
    if (keys === null) attachment.element.removeAttribute("data-yore-local-keys");
    else attachment.element.setAttribute("data-yore-local-keys", keys);
  }
  if ("dragBlock" in changes)
    attachment.element.toggleAttribute(DRAG_BLOCK_ATTRIBUTE, changes.dragBlock === true);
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
        { root: root.element, rootMargin: `${String(observation.marginPx)}px` },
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

function projectEdgeStrokes(attachment: Attachment, changes: Partial<PaintState>): void {
  if (!("edgeStrokes" in changes)) return;
  attachment.edgeStrokesDisposer?.();
  attachment.edgeStrokesDisposer = undefined;
  attachment.edgeStrokesValue = changes.edgeStrokes;
  if (changes.edgeStrokes && hasVisibleEdgeStroke(changes.edgeStrokes))
    attachment.edgeStrokesDisposer = drawEdgeStrokes(
      attachment.element,
      changes.edgeStrokes,
      color,
    );
}

function projectTitledFrame(
  tree: DomTree,
  attachment: Attachment,
  changes: Partial<PaintState>,
): void {
  if (!("titledFrame" in changes)) return;
  attachment.titledFrameDisposer?.();
  attachment.titledFrameDisposer = undefined;
  const frame = changes.titledFrame;
  if (!frame) return;
  const title = tree.attachments.get(frame.title);
  if (!title) throw new Error("Titled frame requires its title child");
  attachment.titledFrameDisposer = drawTitledFrame(
    attachment.element,
    title.element,
    frame.border.width,
    color(frame.border.color),
  );
}

function complete(tree: DomTree, attachment: Attachment, snapshot: RenderSnapshot): void {
  attachment.layoutState = snapshot.state.layout;
  attachment.paintState = snapshot.state.paint;
  attachment.controlState = snapshot.state.control;
  attachment.semanticsState = snapshot.state.semantics;
  if (snapshot.kind === "surface") {
    applySurfaceStyles(attachment);
  }
  if (snapshot.kind === "icon") {
    attachment.glyph = snapshot.state.content.glyph ?? null;
    // An empty name is no icon (a tree's leaf spacer).
    attachment.iconName = snapshot.state.content.icon || null;
  }
  restyle(attachment);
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
  if (snapshot.state.interactions.fileDropActive) restyle(attachment);
  reconcileChildren(tree, attachment, snapshot.children, new Map());
  if (attachment.windowFrame) bindWindowFrameChildren(tree, attachment, snapshot.children);
  projectTitledFrame(tree, attachment, snapshot.state.paint);
  projectEdgeStrokes(attachment, snapshot.state.paint);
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
    projectSliderControl(attachment, ordinary);
    if (!attachment.sliderIsolationApplied)
      isolateSlider(attachment, { disabled: true, tabIndex: true });
    else if (attachment.sliderIsolation)
      isolateSlider(attachment, {
        disabled: "enabled" in snapshot.state.control,
        tabIndex: "tabIndex" in snapshot.state.semantics || "focusable" in snapshot.state.semantics,
      });
  } else applyControl(attachment, snapshot.state.control);
}

function positionCanvasTextInputPeer(attachment: Attachment): void {
  const field = attachment.textInputPeer;
  if (!field) return;
  const caret = attachment.textInputArea?.caret;
  const baseLeft = attachment.element.offsetLeft;
  const baseTop = attachment.element.offsetTop;
  const left = caret ? Math.max(0, Math.round(baseLeft + caret.left)) : baseLeft;
  const top = caret ? Math.max(0, Math.round(baseTop + caret.top)) : baseTop;
  const width = caret ? Math.max(1, Math.round(caret.width)) : 1;
  const height = caret ? Math.max(1, Math.round(caret.height)) : 1;
  field.style.left = `${String(left)}px`;
  field.style.top = `${String(top)}px`;
  field.style.width = `${String(width)}px`;
  field.style.height = `${String(height)}px`;
}

function attachCanvasTextInputPeer(tree: DomTree, attachment: Attachment): void {
  if (attachment.textInputPeer) return;
  const field = document.createElement("textarea");
  field.tabIndex = -1;
  field.setAttribute("aria-hidden", "true");
  field.setAttribute("autocomplete", "off");
  field.setAttribute("autocapitalize", "off");
  field.spellcheck = false;
  field.style.cssText =
    "position:absolute;left:0;top:0;width:1px;height:1px;padding:0;border:0;margin:0;opacity:0;resize:none;overflow:hidden;pointer-events:none";
  let retired = false;
  let pendingFrame = 0;
  const attachField = () => {
    if (retired || field.isConnected) return;
    if (attachment.element.parentNode) {
      attachment.element.after(field);
      positionCanvasTextInputPeer(attachment);
    } else pendingFrame = requestAnimationFrame(attachField);
  };
  attachment.textInputPeer = field;
  positionCanvasTextInputPeer(attachment);
  attachField();
  attachment.capabilityFocus = () => {
    field.focus({ preventScroll: true });
  };
  tree.elements.set(field, attachment.id);
  realizedWidgetIds.set(field, attachment.id);
  attachmentOfElement.set(field, attachment);
  let composing = false;
  let pendingCompositionInput: string | null = null;
  let compositionTimer: ReturnType<typeof setTimeout> | null = null;
  const emit = (input: CanvasTextInput) =>
    tree.events({ type: "text-input", id: attachment.id, input });
  const onStart = () => {
    composing = true;
  };
  const onUpdate = (event: CompositionEvent) =>
    emit({ type: "preedit", text: event.data, start: event.data.length, length: 0 });
  const onEnd = (event: CompositionEvent) => {
    composing = false;
    pendingCompositionInput = event.data || null;
    if (compositionTimer !== null) clearTimeout(compositionTimer);
    compositionTimer = setTimeout(() => {
      pendingCompositionInput = null;
      compositionTimer = null;
    }, 0);
    field.value = "";
    if (event.data) emit({ type: "text", text: event.data });
    else emit({ type: "cancel-composition" });
  };
  const onInput = (event: InputEvent) => {
    if (composing || event.isComposing) return;
    const value = field.value;
    field.value = "";
    if (pendingCompositionInput === value) {
      pendingCompositionInput = null;
      return;
    }
    pendingCompositionInput = null;
    if (value) emit({ type: "text", text: value });
  };
  const onKeyDown = () => {
    pendingCompositionInput = null;
  };
  const onBlur = () => {
    if (!composing) return;
    composing = false;
    field.value = "";
    emit({ type: "cancel-composition" });
  };
  field.addEventListener("compositionstart", onStart);
  field.addEventListener("compositionupdate", onUpdate);
  field.addEventListener("compositionend", onEnd);
  field.addEventListener("input", onInput);
  field.addEventListener("keydown", onKeyDown);
  field.addEventListener("blur", onBlur);
  attachment.capabilityDisposers.push(() => {
    retired = true;
    if (pendingFrame) cancelAnimationFrame(pendingFrame);
    if (compositionTimer !== null) clearTimeout(compositionTimer);
    field.removeEventListener("compositionstart", onStart);
    field.removeEventListener("compositionupdate", onUpdate);
    field.removeEventListener("compositionend", onEnd);
    field.removeEventListener("input", onInput);
    field.removeEventListener("keydown", onKeyDown);
    field.removeEventListener("blur", onBlur);
    tree.elements.delete(field);
    realizedWidgetIds.delete(field);
    attachmentOfElement.delete(field);
    field.remove();
    attachment.textInputPeer = null;
    attachment.textInputArea = null;
  });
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
  attachment.windowBody = directBodies.length === 1 ? (directBodies[0] ?? null) : null;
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
  if (snapshot.kind === "popover") element.classList.add("yore-popup");
  const surface = snapshot.kind === "surface" ? snapshot.state.content.surface : undefined;
  if (snapshot.kind === "surface" && !desktopSurface && surface?.layer !== "desktop") {
    element.classList.add("yore-popup");
    if (surface?.marker === "context-menu") element.classList.add("yore-context-menu");
  }
  const contentRoot =
    surface?.shadow || snapshot.kind === "window-body"
      ? element.attachShadow({ mode: "open" })
      : null;
  const attachment: Attachment = {
    id: snapshot.id,
    kind: snapshot.kind,
    checkIsolationApplied: false,
    element,
    layoutState: snapshot.state.layout,
    paintState: snapshot.state.paint,
    controlState: snapshot.state.control,
    semanticsState: snapshot.state.semantics,
    resolvedLayout: {},
    resolvedPaint: {},
    home: tree,
    controlElement:
      compoundControl || snapshot.kind === "slider"
        ? element.querySelector<HTMLInputElement>("input")
        : null,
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
    richText: null,
    richTextProfile: null,
    codeEditor: null,
    terminalSurface: null,
    vectorCanvasSurface: null,
    canvasSurface: null,
    textInputPeer: null,
    textInputArea: null,
    pdfPage: null,
    capabilityFocus: null,
    autoGrowRows: null,
    capabilityDisposers: [],
    parent: null,
    children: [],
    iconClass: null,
    iconName: null,
    glyph: null,
    interactions: {},
    visibilityObserver: null,
    fileDragDisposer: null,
    fileDragBlobUrl: null,
  };
  tree.attachments.set(snapshot.id, attachment);
  tree.elements.set(attachment.element, snapshot.id);
  realizedWidgetIds.set(attachment.element, snapshot.id);
  attachmentOfElement.set(attachment.element, attachment);
  // Focus on a captioned check control's native input is the control's own
  // (its focus ring goes round the box and caption, on the label).
  if (attachment.controlElement) attachmentOfElement.set(attachment.controlElement, attachment);
  if (attachment.windowFrame)
    attachment.windowFrame.onChromeChange = () => {
      restyleChrome(attachment);
    };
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
      attachmentOfElement.set(windowContent, attachment);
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
        onHoverPosition: (offset) => {
          tree
            .ownerOf(attachment.id)
            .events({ type: "code-editor-hover-position", id: attachment.id, offset });
        },
        onChrome: (chrome) => {
          tree
            .ownerOf(attachment.id)
            .events({ type: "code-editor-chrome", id: attachment.id, chrome });
        },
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
      // Resolved per call: the editor's pane may have moved to another
      // window's tree (a document tab torn off), whose kernel owns it now.
      (request) => {
        const owner = tree.ownerOf(attachment.id);
        if (!owner.inputs.editing)
          throw new Error("DOM code editor requires shared editing ownership");
        return owner.inputs.editing(attachment.id, request);
      },
      {
        prepareNavigation: tree.inputs.prepareEditingNavigation
          ? (session, right, extend) => {
              const inputs = tree.ownerOf(attachment.id).inputs;
              if (!inputs.prepareEditingNavigation)
                throw new Error("No editing navigation capability");
              return inputs.prepareEditingNavigation(attachment.id, session, right, extend);
            }
          : undefined,
        retire: tree.inputs.retireEditingWork
          ? (work) => {
              const inputs = tree.ownerOf(attachment.id).inputs;
              if (!inputs.retireEditingWork) throw new Error("No editing retirement capability");
              inputs.retireEditingWork(work);
            }
          : undefined,
        preparePointer: tree.inputs.prepareEditingPointer
          ? (session, offset) => {
              const inputs = tree.ownerOf(attachment.id).inputs;
              if (!inputs.prepareEditingPointer) throw new Error("No editing pointer capability");
              return inputs.prepareEditingPointer(attachment.id, session, offset);
            }
          : undefined,
      },
    );
    attachment.codeEditor = surface;
    attachment.capabilityFocus = () => void surface.command({ type: "focus" });
    // Focus on the editor's input peer is the editor's own (its focus ring).
    attachmentOfElement.set(surface.focusPeer, attachment);
    attachment.capabilityDisposers.push(() => {
      surface.dispose();
    });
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
    });
    attachment.vectorCanvasSurface = surface;
    attachment.capabilityDisposers.push(() => {
      surface.dispose();
    });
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
      onReady: (state) => {
        tree.events({ type: "terminal-ready", id: attachment.id, state });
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
    const surface =
      lease?.surface ?? new TerminalSurface(attachment.element, state, events, attachment.id);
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
  if (snapshot.kind === "pdf-page") {
    const id = attachment.id;
    const surface = createPdfPageSurface(
      attachment.element,
      snapshot.state.content.pdfPage ?? PDF_PAGE_DEFAULT,
      { highlight: (placement) => void tree.events({ type: "pdf-page-highlight", id, placement }) },
    );
    attachment.pdfPage = surface;
    attachment.capabilityDisposers.push(() => {
      surface.dispose();
    });
  }
  if (snapshot.kind === "canvas" && attachment.element instanceof HTMLCanvasElement) {
    const state = snapshot.state.content.canvasSurface;
    if (!state) throw new Error("retained canvas requires initial surface state");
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
    attachment.capabilityDisposers.push(() => {
      surface.dispose();
    });
    if (snapshot.state.interactions.textInput) {
      attachCanvasTextInputPeer(tree, attachment);
    }
  }
  if (snapshot.kind === "media-player" && attachment.element instanceof HTMLMediaElement) {
    const player = mediaElementPlayer(attachment.element);
    player.bind(attachment.id, (event) => tree.events(event));
    attachment.capabilityDisposers.push(() => {
      player.dispose();
    });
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
    const onNavigation = (navigation: PageNavigation) => {
      tree.events({ type: "web-view-navigation", id: attachment.id, navigation });
    };
    const onMessage = (event: MessageEvent) => {
      // Both are null for a sender that is gone and a frame that is out.
      if (!event.source || event.source !== frame.contentWindow) return;
      const navigation = reportedNavigation(event.data);
      if (navigation) onNavigation(navigation);
      else if (isWebViewMessage(event.data)) {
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
    attachment.capabilityDisposers.push(wireIframeNav(frame, onNavigation));
    // After it, so the page's links are heard of from its first press on.
    const usable = () => {
      setInert(frame, "loading", false);
    };
    frame.addEventListener("load", usable);
    attachment.capabilityDisposers.push(() => {
      frame.removeEventListener("load", usable);
    });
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
    const owner = tree.inputs.attachRichEditing(
      attachment.id,
      (value, signal) => surface.preparePresentation(value, signal),
      richTextDebugEnabled() ? richTextDebug : undefined,
    );
    const reportFailure = (error: unknown) => {
      richTextDebug("renderer:failure", { id: attachment.id, error: String(error) });
      console.error("[rich-editor] editing failed:", error);
      tree.events({ type: "rich-text-error", id: attachment.id, error });
    };
    surface.attachSharedInput(owner, reportFailure);
    surface.setEditable(snapshot.state.control.readOnly !== true);
    void owner.open(snapshot.state.content.richTextHtml ?? "").catch(reportFailure);
    attachment.capabilityFocus = () => {
      surface.focus();
    };
    attachment.capabilityDisposers.push(
      surface.onInput((sample) => {
        richTextDebug("renderer:input-event", {
          id: attachment.id,
          type: sample.inputType,
          dataLength: sample.data?.length,
        });
        tree.events({ type: "rich-text-input", id: attachment.id, sample });
        richTextDebug("renderer:input-delivered", { id: attachment.id, type: sample.inputType });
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
      () => {
        surface.dispose();
      },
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
  restyleRelations(tree, parent);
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
      // Removing a focused editor dispatches blur synchronously. Retire its
      // capability listeners before detaching the element, while its old
      // editing kernel may already have stopped (for example after killApp).
      forget(tree, id);
    }
  }
  const realized = snapshots.map((snapshot) => realize(tree, snapshot));
  realized.forEach((child, index) => {
    projectSiblingPosition(child.element, index === 0, index === realized.length - 1);
  });
  const inline = realized.filter((child) => child.kind !== "popover");
  let before: ChildNode | null = null;
  for (let index = inline.length - 1; index >= 0; index--) {
    const child = inline[index];
    if (!child) throw new RangeError(`Inline child index ${String(index)} is out of range`);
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
      if (!child) throw new RangeError(`Portaled child index ${String(index)} is out of range`);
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
  restyleRelations(tree, parent);
}

function forget(tree: DomTree, id: WidgetId, preserve = false): void {
  const attachment = tree.attachments.get(id);
  if (!attachment) return;
  if (preserve) preserveTerminalSurface(attachment);
  for (const child of attachment.children) forget(tree, child, preserve);
  attachment.fileDragDisposer?.();
  attachment.fileDragDisposer = null;
  if (attachment.fileDragBlobUrl) URL.revokeObjectURL(attachment.fileDragBlobUrl);
  attachment.fileDragBlobUrl = null;
  attachment.windowFrame?.dispose();
  interactions.forget(attachment);
  attachmentOfElement.delete(attachment.element);
  if (attachment.windowContent) attachmentOfElement.delete(attachment.windowContent);
  for (const [pointerId, record] of tree.genericPointerCaptures) {
    if (record.attachment !== attachment) continue;
    tree.genericPointerCaptures.delete(pointerId);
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
  if (attachment.kind === "slider") releaseSliderMarks(attachment.element);
  attachment.titledFrameDisposer?.();
  attachment.edgeStrokesDisposer?.();
  attachment.insetBackground?.dispose();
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
  if (embed.kind !== "fancytext" && embed.kind !== "clipart" && embed.kind !== "picture") {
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

function richTextCommand(
  attachment: Attachment,
  action: RichTextAction,
): { readonly type: "rich-text"; readonly result: RichTextResult } | { readonly type: "none" } {
  const surface = attachment.richText;
  const profile = attachment.richTextProfile;
  if (!surface || !profile) throw new Error("rich-text command requires a rich-text attachment");
  switch (action.type) {
    case "checkpoint-document":
      return {
        type: "rich-text",
        result: { type: "document-snapshot-task", value: surface.checkpointDocument() },
      };
    case "checkpoint-html":
      return {
        type: "rich-text",
        result: {
          type: "string-task",
          value: surface.checkpointHtml(action.standalone),
        },
      };
    case "checkpoint-tree":
      return {
        type: "rich-text",
        result: { type: "tree-task", value: surface.checkpointTree() },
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
    case "load-tree":
      return {
        type: "rich-text",
        result: { type: "string-task", value: surface.loadTree(action.root) },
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
    case "receive-over":
      return {
        type: "rich-text",
        result: {
          type: "nullable-string-task",
          value: surface.receiveOver(action.content, action.over),
        },
      };
    case "apply-change":
      return {
        type: "rich-text",
        result: { type: "nullable-state-task", value: surface.applyChange(action.change) },
      };
    case "set-html":
      surface.setHtml(action.html);
      return { type: "none" };
    case "set-document":
      surface.setHtml(documentHtml(action.blocks));
      return { type: "none" };
    case "read-document": {
      return {
        type: "rich-text",
        result: { type: "document", value: readRichDocument(surface.getTree().childNodes) },
      };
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
    case "tab":
      return {
        type: "rich-text",
        result: { type: "boolean", value: surface.tab(action.backward) },
      };
    case "read-format-state": {
      const state = surface.formatState(action.commands);
      return {
        type: "rich-text",
        result: {
          type: "format-state",
          value: {
            active: action.commands.filter((command) => state.active.has(command)),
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
    case "reveal-caret":
      surface.revealCaret();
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
        result: {
          type: "string-task",
          value: surface.pasteText(action.text, action.range, action.html),
        },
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
    case "read-offset-at": {
      const box = surface.hostRect();
      return {
        type: "rich-text",
        result: {
          type: "offset",
          value: surface.offsetAtPoint(box.left + action.x, box.top + action.y),
        },
      };
    }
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
  if (!found) {
    flagLog("yore.gui.patchDebug", "gui-patch", "missing attachment", tree.rootId, id, {
      present: Array.from(tree.attachments.keys()),
    });
    throw new Error(`retained DOM attachment ${String(id)} is unavailable`);
  }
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

/** Controls whose native peer takes the focus when pressed. */
const PRESS_FOCUS_CONTROLS: ReadonlySet<WidgetKind> = new Set<WidgetKind>([
  "button",
  "checkbox",
  "radio",
  "slider",
  "text-field",
  "text-area",
]);

/** Whether a press keeps the focus where it is, given the widgets on its
 *  path from the innermost out: the nearest control on it decides (what sits
 *  inside the control, its glyph or its label, defers to it), by declaring
 *  `pressFocus: "keep"`. */
export function pathKeepsFocus(
  path: readonly { readonly kind: WidgetKind; readonly controlState: ControlState }[],
): boolean {
  for (const widget of path) {
    if (widget.controlState.pressFocus === "keep") return true;
    if (widget.controlState.pressFocus !== undefined) return false;
    if (PRESS_FOCUS_CONTROLS.has(widget.kind)) return false;
  }
  return false;
}

function pressKeepsFocus(tree: DomTree, event: Event): boolean {
  const path: Attachment[] = [];
  for (const value of event.composedPath()) {
    if (!(value instanceof Element)) continue;
    const id = tree.elements.get(value);
    const attachment = id === undefined ? undefined : tree.attachments.get(id);
    if (attachment) path.push(attachment);
  }
  return pathKeepsFocus(path);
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
  return null;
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

/** What a pinch reads off Safari's GestureEvent, which lib.dom does not
 *  declare: the scale since the gesture began, where the pointer is, and the
 *  modifier keys. Null for an event without them. */
function gestureReading(event: Event): {
  scale: number;
  clientX: number;
  clientY: number;
  modifiers: { shift: boolean; alt: boolean; ctrl: boolean; meta: boolean };
} | null {
  const number = (key: string): number => {
    const value: unknown = Reflect.get(event, key);
    return typeof value === "number" && Number.isFinite(value) ? value : NaN;
  };
  const flag = (key: string): boolean => Reflect.get(event, key) === true;
  const scale = number("scale");
  const clientX = number("clientX");
  const clientY = number("clientY");
  if (![scale, clientX, clientY].every(Number.isFinite)) return null;
  return {
    scale,
    clientX,
    clientY,
    modifiers: {
      shift: flag("shiftKey"),
      alt: flag("altKey"),
      ctrl: flag("ctrlKey"),
      meta: flag("metaKey"),
    },
  };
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

const pointerPresses = new WeakMap<Event, number>();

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
  (disposers ?? tree.routingDisposers ?? tree.listeners).push(() => {
    root.removeEventListener(type, routed, capture);
  });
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
  // A control that keeps the focus on press (`pressFocus: "keep"`: a toolbar
  // button acting on the focused editor) must not take it, and a native
  // button focuses itself on mousedown — so that default is prevented. Not on
  // pointerdown: cancelling it also cancels the compatibility mouse events
  // and a native drag. The nearest control on the path decides, so a field
  // inside such a control still takes the focus.
  listen(
    tree,
    root,
    "mousedown",
    (nativeEvent) => {
      if (pressKeepsFocus(tree, nativeEvent)) nativeEvent.preventDefault();
    },
    true,
  );
  const clickPointerType = (event: MouseEvent): "mouse" | "touch" | "pen" | "unknown" =>
    typeof PointerEvent !== "undefined" && event instanceof PointerEvent
      ? pointerType(event.pointerType)
      : // detail 0 = keyboard/programmatic activation, no pointer involved.
        event.detail === 0
        ? "mouse"
        : lastPressPointerType;
  listen(tree, root, "click", (nativeEvent) => {
    const event = nativeEvent as MouseEvent;
    const pointerId =
      event.detail > 0 && "pointerId" in event && typeof event.pointerId === "number"
        ? event.pointerId
        : undefined;
    const retainedPath = retainedEventPath(tree, event);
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
          ...(pointerId === undefined ? {} : { pointerId }),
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
        hasNativeCheckSettlement(target)
      )
        return;
      const pending = { operation, timer: null as number | null };
      target.nativeCheckSettlement = pending;
      if (cause !== "programmatic")
        pending.timer = window.setTimeout(() => {
          settleNativeCheck(tree, target, operation, "none");
        }, 0);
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
          ...(pointerId === undefined ? {} : { pointerId }),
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
        ...(pointerId === undefined ? {} : { pointerId }),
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
    // Prefer the caret in the event's shadow roots. A live selection is only
    // a fallback: nonselectable text has none even after a double-click.
    const path = event.composedPath();
    const holder = path.find((value) => value instanceof Node);
    const rootSelection = holder?.getRootNode() as
      | (Node & {
          getSelection?: () => Selection | null;
        })
      | undefined;
    const word =
      wordAtPoint(
        event.clientX,
        event.clientY,
        path.filter((value): value is ShadowRoot => value instanceof ShadowRoot),
      ) ||
      (rootSelection?.getSelection?.() ?? window.getSelection())?.toString().trim() ||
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
  // Middle-clicks are link activations inside the desktop too. Never let
  // native anchor behavior create a tab outside the desktop session.
  listen(tree, root, "auxclick", (nativeEvent) => {
    const event = nativeEvent as MouseEvent;
    if (event.button !== 1) return;
    const anchor = event
      .composedPath()
      .find((value): value is HTMLAnchorElement => value instanceof HTMLAnchorElement);
    if (!anchor) return;
    event.preventDefault();
    const owner = anchor.hasAttribute("data-yore-run-link")
      ? ownerAttachment(tree, event)
      : interactionAttachment(tree, event, "link");
    const href = anchor.getAttribute("href");
    if (owner && href) respond(event, tree.events({ type: "link", id: owner.id, href }));
  });
  listen(tree, root, "contextmenu", (nativeEvent) => {
    const event = nativeEvent as MouseEvent;
    // Native link menus expose "Open in new tab" outside Yore.
    if (event.composedPath().some((value) => value instanceof HTMLAnchorElement))
      event.preventDefault();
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
    const exported = result.export?.download;
    if (exported) {
      // Only bytes: the type is told below, and a page would be one of ours.
      const blob = new Blob([Uint8Array.from(exported.bytes).buffer], {
        type: "application/octet-stream",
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
      setTimeout(() => {
        URL.revokeObjectURL(url);
      }, 60_000);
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
      point: { x: event.clientX, y: event.clientY, modifiers: { alt: event.altKey } },
      external,
    });
    if (
      response.type !== "file-drop-over" ||
      !response.accepted ||
      tree.attachments.get(target.id) !== target
    )
      return;
    event.preventDefault();
    const transfer = event.dataTransfer;
    if (!transfer) throw new Error("Accepted file drag has no transfer");
    transfer.dropEffect = response.effect;
  });
  listen(tree, root, "dragleave", (nativeEvent) => {
    const event = nativeEvent as DragEvent;
    const target = capabilityAttachment(tree, event, "fileDropTarget");
    if (!target) return;
    const related = event.relatedTarget;
    if (related instanceof Node && target.element.contains(related)) return;
    tree.events({ type: "file-drop-leave", id: target.id });
  });
  listen(tree, root, "drop", (nativeEvent) => {
    const event = nativeEvent as DragEvent;
    const target = capabilityAttachment(tree, event, "fileDropTarget");
    if (!target) return;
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
          point: { x: event.clientX, y: event.clientY, modifiers: { alt: event.altKey } },
          drop: { type: "internal", paths, itemId },
        }),
      );
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const data = event.dataTransfer;
    const point = { x: event.clientX, y: event.clientY };
    const snapshot = snapshotExternalDrop(data);
    void (async () => {
      const files = await snapshot;
      if (files.length && tree.attachments.get(target.id) === target) {
        tree.events({
          type: "file-drop",
          id: target.id,
          point,
          targetRevision: over.targetRevision,
          drop: { type: "external", files },
        });
      }
    })().catch((error: unknown) => {
      if (tree.attachments.get(target.id) === target)
        tree.events({
          type: "file-drop-error",
          id: target.id,
          error,
          targetRevision: over.targetRevision,
        });
    });
  });
  // Every tree listens on the document, so one press is reported once per
  // tree with the same number; shared policy hears it once and tells every
  // root of the environment.
  const outsidePress = (nativeEvent: Event): void => {
    const pointer = nativeEvent as PointerEvent;
    const path = nativeEvent.composedPath();
    if (tree.inputBoundary && !path.includes(tree.inputBoundary)) return;
    const targetWidgets = path.flatMap((value) => {
      const id = value instanceof Element ? realizedWidgetIds.get(value) : undefined;
      return id === undefined ? [] : [id];
    });
    let press = pointerPresses.get(nativeEvent);
    if (press === undefined) pointerPresses.set(nativeEvent, (press = nextPointerPress()));
    respond(
      nativeEvent,
      tree.inputs.pointerDown({
        press,
        clientX: pointer.clientX,
        clientY: pointer.clientY,
        targetWidgets,
      }),
    );
  };
  if (installGlobal) {
    document.addEventListener("pointerdown", outsidePress);
    tree.listeners.push(() => {
      document.removeEventListener("pointerdown", outsidePress);
    });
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
    const value = "value" in element ? (element as HTMLInputElement).value : "";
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
    // Text editing commits from the toolkit's shared Enter/focus policy.
    if (target.kind === "text-field" || target.kind === "text-area") return;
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
          // Legacy keyCode is part of the terminal/editor compatibility protocol.
          // oxlint-disable-next-line typescript/no-deprecated
          keyCode: event.keyCode,
          location: event.location,
          repeat: event.repeat,
          shift: event.shiftKey,
          alt: event.altKey,
          ctrl: event.ctrlKey,
          meta: event.metaKey,
          ...keyContextFromPath(event, event.composedPath()),
          composing: event.isComposing,
          preventDefault: () => {
            event.preventDefault();
          },
          stopPropagation: () => {
            event.stopPropagation();
          },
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
      // Under the html-in-canvas compositor the desktop host lets pointers
      // through, so a press on the bare desktop targets the wallpaper behind
      // it. That press is still the desktop's (its rubber band starts there).
      const target =
        eventAttachment(tree, event) ??
        (phase === "enter" || phase === "leave" ? null : desktopBackgroundAttachment(tree, event));
      const retainedPath = retainedEventPath(tree, event);
      if (target) {
        let nativeButtonOperation: number | undefined;
        let nativeCheckOperation: number | undefined;
        let nativeSliderOperation: NativeSliderOperation | undefined;
        if (target.kind === "button") {
          const operations = (target.nativeButtonPointerOperations ??= new Map<
            number,
            { operation: number; ready: boolean }
          >());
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
          const operations = (target.nativeCheckPointerOperations ??= new Map<
            number,
            { operation: number; ready: boolean }
          >());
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
          const operations = (target.nativeSliderOperations ??= new Map<
            number,
            NativeSliderOperation
          >());
          const pointers = (target.nativeSliderPointers ??= new Map<number, number>());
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
            target.kind === "button" || target.kind === "checkbox" || target.kind === "radio"
              ? tree.inputs.event(sample)
              : tree.events(sample),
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
  // Safari reports a trackpad pinch as gesturestart/change/end with a scale
  // since the gesture began, never as the ctrl-wheel Chromium and Firefox
  // send. Each event becomes a wheel sample marked `pinch`, its `deltaY` in
  // the ctrl-wheel's units (−100 × ln of this step's scale), so a widget
  // reads one shape from every browser. A consumed sample prevents Safari's
  // page zoom; one nobody handles leaves it alone.
  let pinchScale = 1;
  for (const type of ["gesturestart", "gesturechange", "gestureend"]) {
    listen(tree, root, type, (event) => {
      const target = eventAttachment(tree, event);
      const gesture = gestureReading(event);
      if (!target || !gesture) return;
      if (type === "gesturestart") pinchScale = 1;
      const step = gesture.scale > 0 && pinchScale > 0 ? gesture.scale / pinchScale : 1;
      if (gesture.scale > 0) pinchScale = gesture.scale;
      respond(
        event,
        tree.events({
          type: "wheel",
          id: target.id,
          deltaX: 0,
          deltaY: type === "gesturechange" ? -100 * Math.log(step) : 0,
          unit: "pixel",
          clientX: gesture.clientX,
          clientY: gesture.clientY,
          bounds: rect(target.element),
          modifiers: gesture.modifiers,
          pinch: true,
        }),
      );
    });
  }
  const focus =
    (focused: boolean) =>
    (event: Event): void => {
      const target = eventAttachment(tree, event);
      if (!target) return;
      tree.inputs.observeFocus({ id: target.id, focused });
    };
  listen(tree, root, "focusin", focus(true));
  listen(tree, root, "focusout", focus(false));
  // The document never hears a focus move between two elements of a shadow
  // root, so the interaction tracker listens inside each one too.
  if (root instanceof ShadowRoot && interactionEvents)
    disposers.push(interactionEvents.watchRoot(root));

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

/** The type and ink every root on a mount target inherits when no widget
 *  names its own: the same `WINDOW_TYPOGRAPHY` a Skia scene starts its
 *  layout from and the `WINDOW_FOREGROUND` its painter seeds. Written on the
 *  target so window bodies in shadow roots inherit it through their hosts. */
function applyRootDefaults(target: HTMLElement): void {
  const style = target.style;
  const family = domFontFamily(WINDOW_TYPOGRAPHY.family);
  if (family === undefined) throw new Error("Window typography requires a font family");
  style.fontFamily = family;
  style.fontSize = `${String(WINDOW_TYPOGRAPHY.size)}px`;
  style.letterSpacing = `${String(WINDOW_TYPOGRAPHY.letterSpacing)}em`;
  style.color = color(WINDOW_FOREGROUND);
  setFauxBoldFace(style, WINDOW_TYPOGRAPHY.family);
}

export class DomWidgetRenderer
  implements
    WidgetRenderer<EventRouteRoot | ModalHost, DomTree>,
    CheckRendererContract<DomTree>,
    SliderRendererContract<DomTree>
{
  readonly #trees = new Map<WidgetId, DomTree>();
  readonly nativeWebContent = true;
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
      editingExecutor: "native-peer",
      scrollExecutor: { wheel: "native-peer", key: "native-peer", reveal: "native-peer" },
      tabExecutor: "shared",
      pressFocusExecutor: "native-peer",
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
    // A shadow-root target inherits through its host.
    if (nativeTarget instanceof HTMLElement) applyRootDefaults(nativeTarget);
    ensureInteractionEvents();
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
        const preferences = this.preferences;
        const attachment = rootAttachment;
        tree.listeners.push(
          this.preferences.subscribe(() => {
            if (tree?.stopped || tree?.attachments.get(admittedRoot.id) !== attachment) return;
            tree.reducedMotion = preferences.read().reducedMotion;
            projectProgressMotion(attachment.element, tree.reducedMotion);
            if (tree.portalRoot) projectProgressMotion(tree.portalRoot, tree.reducedMotion);
          }),
        );
      }
      // A desktop-layer surface (the desktop, the preview stamp) precedes the
      // window container at the same authored layer, as the original static
      // desktop did. Keep it inside the capturable screen.
      const desktopLayer = admittedRoot.state.content.surface?.layer === "desktop";
      const desktopContent = desktopLayer
        ? nativeTarget.ownerDocument.getElementById("content")
        : null;
      if (desktopContent?.parentNode) desktopContent.before(rootAttachment.element);
      else nativeTarget.append(rootAttachment.element);
      if (desktopLayer) anchorDesktopLayerToViewport(tree, rootAttachment.element);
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
      throw new Error(`Window frame projection target ${String(input.id)} is not realized`);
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
        throw new Error(`check projection target ${String(value.id)} is not realized`);
      const control = nativeControl(current);
      if (!(control instanceof HTMLInputElement))
        throw new Error(`check projection target ${String(value.id)} has no native input`);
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
          throw new Error(`check projection target ${String(entry.value.id)} was replaced`);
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
        entry.control.setAttribute("aria-checked", entry.ariaChecked);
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
      throw new Error(`Slider projection target ${String(value.id)} is not realized`);
    const control = nativeControl(current);
    if (!(control instanceof HTMLInputElement) || control.type !== "range")
      throw new Error(`Slider projection target ${String(value.id)} has no native range input`);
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
    // Never accepted: the range still holds what realization gave it, in
    // values (no projection has put it in positions yet).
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
      writeNativeSlider(current, control, projection);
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
    (current.nativeSliderOperations ??= new Map<number, NativeSliderOperation>()).set(
      correlation.operation,
      pending,
    );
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

  keyboardUsed(_tree: DomTree): void {
    interactionEvents?.keyboardUsed();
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
      interactionEvents?.expectFocus(request.focusVisible);
      control.focus({
        preventScroll: request.preventScroll,
        focusVisible: request.focusVisible,
      });
      interactionEvents?.expectFocus(undefined);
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
      candidate.textInputPeer === active ||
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
    perfPhase("renderer-apply", () => {
      this.#applyPatches(tree, patches);
    });
  }

  #applyPatches(tree: DomTree, patches: readonly RenderPatch[]): void {
    if (tree.stopped) throw new Error("retained DOM tree is unmounted");
    flagLog(
      "yore.gui.patchDebug",
      "gui-patch",
      "renderer",
      tree.rootId,
      patches.map((patch) => `${patch.type}:${String(patch.id)}`),
    );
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
      if (patch.type === "release" && !futureParents.has(patch.id))
        futureParents.set(patch.id, patch.id);
    }
    const work = [...patches];
    const deferred = new Set<RenderPatch>();
    for (const patch of work) {
      if (patch.type === "release") {
        preserveSubtree(tree, patch.id);
        continue;
      }
      if (patch.type === "dispose") {
        forget(tree, patch.id);
        continue;
      }
      const current = tree.attachments.get(patch.id);
      if (!current) {
        // An artboard can create and retire a preview child before its first
        // snapshot. Its queued property patches have no realized target and
        // no final child snapshot; the renderer must leave them behind.
        if (!futureKinds.has(patch.id)) continue;
        // A parent's children patch later in this batch may realize the
        // widget. Apply its own state patch after that snapshot exists.
        if (!deferred.has(patch)) {
          deferred.add(patch);
          work.push(patch);
          continue;
        }
        // If no structural patch realized it, it left the tree again during
        // this same transaction. Its pending state no longer has a target.
        continue;
      }
      switch (patch.type) {
        case "layout":
          current.layoutState = { ...current.layoutState, ...patch.changes };
          restyle(current);
          break;
        case "paint":
          current.paintState = { ...current.paintState, ...patch.changes };
          restyle(current);
          projectTitledFrame(tree, current, patch.changes);
          projectEdgeStrokes(current, patch.changes);
          break;
        case "content":
          applyContent(current, patch.changes, tree.loadCanvasKit);
          if (current.kind === "icon" && ("icon" in patch.changes || "glyph" in patch.changes)) {
            current.iconName = current.iconClass?.slice("px-".length) ?? null;
            restyle(current);
          }
          // Content may have replaced the children a caret sits among.
          else if (menuCarets.has(current)) restyle(current);
          if (current.edgeStrokesValue)
            projectEdgeStrokes(current, { edgeStrokes: current.edgeStrokesValue });
          if (current.kind === "surface" && "surface" in patch.changes) {
            applySurfaceStyles(current);
          }
          break;
        case "control":
          current.controlState = { ...current.controlState, ...patch.changes };
          if ("enabled" in patch.changes) restyle(current);
          if (current.kind === "checkbox" || current.kind === "radio") {
            const { checked: _checked, group: _group, ...ordinary } = patch.changes;
            applyControl(current, ordinary);
          } else if (current.kind === "slider") {
            const { value: _value, min: _min, max: _max, step: _step, ...ordinary } = patch.changes;
            applyControl(current, ordinary);
            projectSliderControl(current, patch.changes);
            if (current.sliderIsolation)
              isolateSlider(current, {
                disabled: "enabled" in ordinary,
                tabIndex: false,
              });
          } else applyControl(current, patch.changes);
          break;
        case "semantics":
          current.semanticsState = { ...current.semanticsState, ...patch.changes };
          restyle(current);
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
          if (current.kind === "canvas" && patch.changes.textInput && !current.textInputPeer) {
            attachCanvasTextInputPeer(tree, current);
          }
          if ("fileDropActive" in patch.changes || "press" in patch.changes) restyle(current);
          break;
        case "children":
          reconcileChildren(tree, current, patch.children, futureParents);
          if (current.edgeStrokesValue)
            projectEdgeStrokes(current, { edgeStrokes: current.edgeStrokesValue });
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
        owner.scrollTo({
          left: command.left,
          top: command.top,
          behavior: command.smooth ? "smooth" : "auto",
        });
        return {
          type: "scrolled",
          moved: owner.scrollTop !== beforeTop || owner.scrollLeft !== beforeLeft,
        };
      }
      case "scroll-metrics": {
        const owner = scrollOwner(current);
        const style = getComputedStyle(owner);
        const overflow = (value: string) =>
          value === "auto" || value === "scroll" || value === "hidden"
            ? value
            : value === "clip"
              ? "hidden"
              : "visible";
        return {
          type: "scroll-metrics",
          metrics: {
            overflowX: overflow(style.overflowX),
            overflowY: overflow(style.overflowY),
            scrollLeft: owner.scrollLeft,
            scrollTop: owner.scrollTop,
            clientWidth: owner.clientWidth,
            clientHeight: owner.clientHeight,
            scrollWidth: owner.scrollWidth,
            scrollHeight: owner.scrollHeight,
          },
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
        return { type: "print-task", value: printSubtree(element, command.options) };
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
      case "write-clipboard": {
        const host: { readonly clipboard?: Clipboard } = navigator;
        const clipboard = host.clipboard;
        if (!clipboard) {
          console.warn("[retained-renderer] clipboard is unavailable");
          return { type: "none" };
        }
        void clipboard.writeText(prepareCopiedText(command.text)).catch((error: unknown) => {
          console.warn("[retained-renderer] clipboard write failed:", error);
        });
        return { type: "none" };
      }
      case "window-frame":
        if (!current.windowFrame)
          throw new Error("window-frame command requires an application window");
        if (command.command.type === "set-owner") {
          // Window.owner already updated the shared desktop policy. The DOM
          // attachment has no native ownership state to mirror.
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
        // A page that listens runs scripts, so its origin has no name to address.
        element.contentWindow?.postMessage(command.message, "*", [...command.transfer]);
        return { type: "none" };
      }
      case "terminal-surface":
        return terminalSurfaceCommand(current, command.action);
      case "vector-canvas":
        if (!current.vectorCanvasSurface)
          throw new Error("vector canvas command requires a vector canvas surface");
        return current.vectorCanvasSurface.command(command.action);
      case "canvas-surface": {
        if (!(element instanceof HTMLCanvasElement)) {
          throw new Error("canvas-surface command requires a canvas element");
        }
        if (!current.canvasSurface)
          throw new Error("canvas-surface command requires an initial Canvas profile");
        if (command.action.type === "set-text-input-area") {
          current.textInputArea = command.action.area;
          positionCanvasTextInputPeer(current);
          return { type: "none" };
        }
        return current.canvasSurface.command(command.action);
      }
      case "media-player": {
        if (!(element instanceof HTMLMediaElement)) {
          throw new Error("media-player command requires a media element");
        }
        mediaElementPlayer(element).command(command.action);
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

/** Native hit testing already accounts for portals, transforms and shadow
 * trees. Translate that exact path into the semantic desktop identity. */
export function domDesktopInputTarget(event: Event): {
  windowId: WidgetId | null;
  background: boolean;
} {
  const path = event.composedPath();
  for (const node of path) {
    if (!(node instanceof Element)) continue;
    for (const tree of mountedTrees) {
      if (tree.stopped) continue;
      const id = tree.elements.get(domInputOwner(node));
      if (id === undefined) continue;
      const frame = tree.attachments.get(tree.rootId)?.windowFrame;
      if (frame) return { windowId: tree.rootId, background: false };
      // Surface children (icons, menus, taskbar controls) own their input.
      const root = tree.attachments.get(tree.rootId);
      return {
        windowId: null,
        background: id === tree.rootId && root?.element.id === "yore-desktop",
      };
    }
  }
  return { windowId: null, background: true };
}

export function cancelDomDesktopPointers(): void {
  for (const tree of Array.from(mountedTrees)) {
    for (const [id, record] of Array.from(tree.genericPointerCaptures)) {
      tree.genericPointerCaptures.delete(id);
      if (record.attachment.element.hasPointerCapture(id))
        record.attachment.element.releasePointerCapture(id);
    }
    tree.inputs.cancelPointerGestures(null);
  }
}

interface RemoteDomHit {
  readonly tree: DomTree;
  readonly target: Attachment;
  readonly path: readonly WidgetId[];
}

const remoteDomPointers = new Map<number, RemoteDomHit>();
const remoteDomHover = new Map<number, RemoteDomHit>();
const remoteDomSliderOperations = new Map<number, number>();
let remoteDomCompositionOwner: Attachment | null = null;

export function domRemoteDesktopCancelComposition(): void {
  const owner = remoteDomCompositionOwner;
  remoteDomCompositionOwner = null;
  cancelRemoteNativeTextComposition();
  owner?.codeEditor?.remoteComposition({ type: "cancel-composition" });
  owner?.richText?.remoteTextInput({ type: "cancel-composition" });
}

function remoteDomPath(x: number, y: number): Element[] {
  const path: Element[] = [];
  let deepest = document.elementFromPoint(x, y);
  for (let depth = 0; deepest?.shadowRoot && depth < 8; depth++) {
    const child = deepest.shadowRoot.elementFromPoint(x, y);
    if (!child || child === deepest) break;
    deepest = child;
  }
  for (let node: Element | null = deepest; node; ) {
    path.push(node);
    const parent: Node | null = node.parentNode;
    node = parent instanceof ShadowRoot ? parent.host : node.parentElement;
  }
  return path;
}

function remoteDomHit(x: number, y: number): RemoteDomHit | null {
  const elements = remoteDomPath(x, y);
  for (const element of elements) {
    for (const tree of mountedTrees) {
      if (tree.stopped) continue;
      const id = tree.elements.get(domInputOwner(element));
      const target = id === undefined ? null : tree.attachments.get(id);
      if (!target) continue;
      const path: WidgetId[] = [];
      for (
        let current: Attachment | null = target;
        current;
        current = current.parent === null ? null : (tree.attachments.get(current.parent) ?? null)
      )
        path.push(current.id);
      return { tree, target, path };
    }
  }
  return null;
}

/** `DesktopProbe.at` over the mounted trees. Unlike a press it looks past the
 *  roots in `skip`: the mode asking covers the screen with its own. */
export function domDesktopProbe(
  x: number,
  y: number,
  skip: ReadonlySet<WidgetId> = new Set(),
): { root: WidgetId; path: WidgetId[] } | null {
  const owner = (element: Element): { tree: DomTree; id: WidgetId } | null => {
    for (const tree of mountedTrees) {
      if (tree.stopped) continue;
      const id = tree.elements.get(domInputOwner(element));
      if (id !== undefined && tree.attachments.has(id)) return { tree, id };
    }
    return null;
  };
  const inShadow = (element: Element): Element[] => {
    // A shadow root also answers with what lies over it from outside.
    const inner = element.shadowRoot
      ?.elementsFromPoint(x, y)
      .find((candidate) => candidate.getRootNode() === element.shadowRoot);
    return inner ? [...inShadow(inner), element] : [element];
  };
  for (const top of document.elementsFromPoint(x, y)) {
    for (const deepest of inShadow(top)) {
      for (let node: Element | null = deepest; node; ) {
        const hit = owner(node);
        if (hit) {
          if (skip.has(hit.tree.rootId)) break;
          const path: WidgetId[] = [];
          for (let id: WidgetId | null = hit.id; id !== null; ) {
            path.unshift(id);
            id = hit.tree.attachments.get(id)?.parent ?? null;
          }
          return { root: hit.tree.rootId, path };
        }
        const parent: Node | null = node.parentNode;
        node = parent instanceof ShadowRoot ? parent.host : node.parentElement;
      }
    }
  }
  return null;
}

/** Native pointerenter/leave target every widget boundary, including menu
 * rows above their text children. Remote samples have coordinates but no DOM
 * event, so derive the same retained transitions from the hit paths. */
function remoteDomHoverAt(id: number, hit: RemoteDomHit | null, sample: DesktopPointerSample) {
  const previous = remoteDomHover.get(id);
  if (previous?.tree === hit?.tree && previous?.target === hit?.target) return;
  const oldPath = previous?.tree.stopped ? [] : [...(previous?.path ?? [])].reverse();
  const nextPath = hit?.tree.stopped ? [] : [...(hit?.path ?? [])].reverse();
  let common = 0;
  if (previous?.tree === hit?.tree)
    while (common < oldPath.length && oldPath[common] === nextPath[common]) common++;
  const emit = (owner: RemoteDomHit, widget: WidgetId, phase: "enter" | "leave") => {
    const target = owner.tree.attachments.get(widget);
    if (!target) return;
    const event = {
      type: "pointer" as const,
      id: widget,
      phase,
      pointerId: id,
      pointerType: sample.pointerType ?? ("mouse" as const),
      primary: sample.primary ?? true,
      button: sample.button ?? 0,
      buttons: sample.buttons ?? 0,
      clientX: sample.x,
      clientY: sample.y,
      movementX: sample.movementX ?? 0,
      movementY: sample.movementY ?? 0,
      pressure: sample.pressure ?? 0,
      bounds: rect(target.element),
      modifiers: sample.modifiers ?? { shift: false, alt: false, ctrl: false, meta: false },
    };
    if (target.kind === "button" || target.kind === "checkbox" || target.kind === "radio")
      owner.tree.inputs.event(event);
    else owner.tree.events(event);
  };
  if (previous && !previous.tree.stopped)
    for (let i = oldPath.length - 1; i >= common; i--)
      emit(previous, checkedInvariant(oldPath[i], "required oldPath[i]"), "leave");
  if (hit && !hit.tree.stopped)
    for (let i = common; i < nextPath.length; i++)
      emit(hit, checkedInvariant(nextPath[i], "required nextPath[i]"), "enter");
  if (hit && !hit.tree.stopped) remoteDomHover.set(id, hit);
  else remoteDomHover.delete(id);
}

/** Coordinate-driven identity for externally admitted input. This uses the
 * same retained attachments as real DOM events, without dispatching events. */
export function domRemoteDesktopTarget(
  x: number,
  y: number,
  pointerId?: number,
): { windowId: WidgetId | null; background: boolean } {
  const hit =
    (pointerId === undefined ? null : remoteDomPointers.get(pointerId)) ?? remoteDomHit(x, y);
  if (!hit) return { windowId: null, background: true };
  return {
    windowId: hit.tree.attachments.get(hit.tree.rootId)?.windowFrame ? hit.tree.rootId : null,
    background:
      hit.path.length === 1 &&
      hit.tree.attachments.get(hit.tree.rootId)?.element.id === "yore-desktop",
  };
}

export function domRemoteDesktopPointer(sample: DesktopPointerSample): boolean {
  const id = sample.pointerId ?? 1;
  let pressed = remoteDomPointers.get(id);
  if (sample.type === "cancel") {
    remoteDomPointers.delete(id);
    if (pressed && !pressed.tree.stopped) {
      const captured = pressed;
      captured.target.codeEditor?.remotePointer(sample);
      remoteNativeTextPointer(nativeControl(captured.target), sample);
      const framePart = captured.path
        .map((widget) => captured.tree.attachments.get(widget))
        .find((item) => item && ["window-titlebar", "window-resize"].includes(item.kind));
      if (framePart)
        captured.tree.attachments
          .get(captured.tree.rootId)
          ?.windowFrame?.remotePointer(sample, framePart.kind);
    }
    const operation = remoteDomSliderOperations.get(id);
    remoteDomSliderOperations.delete(id);
    if (operation !== undefined && pressed && !pressed.tree.stopped)
      pressed.tree.inputs.slider({
        type: "slider-operation-cancel",
        id: pressed.target.id,
        operation,
        reason: "pointer-cancel",
      });
    pressed?.tree.inputs.cancelPointerGestures(id);
    return true;
  }
  if (sample.type === "down" && pressed) {
    // A new press supersedes a missing release. The viewer has already
    // started a new gesture with this pointer ID, so an old live capture
    // must not redirect the new click to its former target.
    domRemoteDesktopPointer({ ...sample, type: "cancel", buttons: 0 });
    pressed = undefined;
  }
  if (
    pressed &&
    (pressed.tree.stopped || pressed.tree.attachments.get(pressed.target.id) !== pressed.target)
  ) {
    // A press can close its own dialog or replace its surface before its
    // release arrives. Retaining that dead capture would reject every later
    // click from the same remote pointer ID.
    remoteDomPointers.delete(id);
    remoteDomSliderOperations.delete(id);
    if (!pressed.tree.stopped) pressed.tree.inputs.cancelPointerGestures(id);
    pressed = undefined;
    if (sample.type === "up") return true;
  }
  if (sample.type === "up" && !pressed) return true;
  const current = remoteDomHit(sample.x, sample.y);
  if (sample.type === "move" && !pressed) remoteDomHoverAt(id, current, sample);
  const hit = pressed ?? current;
  if (!hit || hit.tree.stopped || hit.tree.attachments.get(hit.target.id) !== hit.target) {
    if (sample.type === "down") {
      if (remoteDomCompositionOwner) domRemoteDesktopCancelComposition();
      // Physical background presses still enter the shared outside-press
      // policy even though no retained widget owns the point. Give that same
      // empty path to an admitted remote press so menus and desktop selection
      // retire without synthesizing a DOM event.
      const press = nextPointerPress();
      const physicalTarget = document.elementFromPoint(sample.x, sample.y);
      for (const tree of mountedTrees) {
        // Respect the same boundary as a physical document press. Trees in
        // one input scope share the press identifier and deliver it once.
        if (
          tree.stopped ||
          (tree.inputBoundary && (!physicalTarget || !tree.inputBoundary.contains(physicalTarget)))
        )
          continue;
        tree.inputs.pointerDown({
          press,
          clientX: sample.x,
          clientY: sample.y,
          targetWidgets: [],
        });
      }
      if (interactionDebug()) console.debug("[dom-remote-input] background down");
      return true;
    }
    return sample.type === "move";
  }
  const { tree, target } = hit;
  if (sample.type === "down" && remoteDomCompositionOwner && remoteDomCompositionOwner !== target)
    domRemoteDesktopCancelComposition();
  const bounds = rect(target.element);
  const pointer = {
    pointerId: id,
    pointerType: sample.pointerType ?? ("mouse" as const),
    primary: sample.primary ?? true,
    button: sample.button ?? 0,
    buttons: sample.buttons ?? 0,
    clientX: sample.x,
    clientY: sample.y,
    movementX: sample.movementX ?? 0,
    movementY: sample.movementY ?? 0,
    pressure: sample.pressure ?? 0,
    bounds,
    modifiers: sample.modifiers ?? { shift: false, alt: false, ctrl: false, meta: false },
  };
  if (sample.type === "down") {
    remoteDomPointers.set(id, hit);
    // A root that yields physical hit testing (for example a full-viewport
    // compositor layer) must also be outside the press path for shared
    // outside-press policy. Keep routing the pointer to the retained root so
    // its drag behavior still works, just as with a local background press.
    const rootPointerEvents =
      hit.path.length === 1 ? getComputedStyle(target.element).pointerEvents : null;
    const pressPath = rootPointerEvents === "none" ? [] : hit.path;
    const pressResult = tree.inputs.pointerDown({
      press: nextPointerPress(),
      clientX: sample.x,
      clientY: sample.y,
      targetWidgets: pressPath,
    });
    if (interactionDebug())
      console.debug("[dom-remote-input] down", {
        target: target.element.id || target.element.className,
        pathLength: hit.path.length,
        rootPointerEvents,
        outside: pressPath.length === 0,
        pressResult: pressResult.type,
      });
  }
  const framePart = hit.path
    .map((widget) => tree.attachments.get(widget))
    .find(
      (item) =>
        item &&
        [
          "window-titlebar",
          "window-resize",
          "window-close",
          "window-minimize",
          "window-maximize",
          "window-collapse",
        ].includes(item.kind),
    );
  const frame = tree.attachments.get(tree.rootId)?.windowFrame;
  if (
    framePart &&
    frame?.remotePointer(
      sample.type === "up" && !current?.path.includes(framePart.id)
        ? { ...sample, type: "cancel" }
        : sample,
      framePart.kind,
    )
  ) {
    if (sample.type === "up") remoteDomPointers.delete(id);
    return true;
  }
  if (target.codeEditor?.remotePointer(sample)) {
    if (sample.type === "up") remoteDomPointers.delete(id);
    return true;
  }
  if (remoteNativeTextPointer(nativeControl(target), sample)) {
    if (sample.type === "up") remoteDomPointers.delete(id);
    return true;
  }
  if (sample.type === "down") nativeControl(target).focus({ preventScroll: true });
  const pointerEvent = { type: "pointer" as const, id: target.id, phase: sample.type, ...pointer };
  if (target.kind === "slider") {
    let operation = remoteDomSliderOperations.get(id);
    if (sample.type === "down") {
      operation = tree.inputs.beginSliderOperation(target.id, "pointer");
      remoteDomSliderOperations.set(id, operation);
    }
    applyNativeSliderResult(
      tree,
      target,
      undefined,
      tree.inputs.slider({
        type: "slider-native-pointer",
        id: target.id,
        operation: sample.type === "move" ? null : (operation ?? null),
        phase: sample.type,
        sample: pointer,
      }),
    );
    const control = nativeControl(target);
    if (operation !== undefined && control instanceof HTMLInputElement) {
      const min = Number(control.min || 0);
      const max = Number(control.max || 100);
      if (Number.isFinite(min) && Number.isFinite(max) && max > min && bounds.width > 0) {
        const fraction = Math.max(0, Math.min(1, (sample.x - bounds.left) / bounds.width));
        control.value = String(min + (max - min) * fraction);
        applyNativeSliderResult(
          tree,
          target,
          undefined,
          tree.inputs.slider({
            type: "slider-native-input",
            id: target.id,
            operation,
            cause: "pointer",
            observedValue: observedSliderValue(target, control),
          }),
        );
        snapNativeSlider(target);
      }
      if (sample.type === "up") {
        applyNativeSliderResult(
          tree,
          target,
          undefined,
          tree.inputs.slider({
            type: "slider-native-change",
            id: target.id,
            operation,
            observedValue: observedSliderValue(target, control),
            notification: "change",
          }),
        );
        remoteDomSliderOperations.delete(id);
      }
    }
  } else if (target.kind === "button" || target.kind === "checkbox" || target.kind === "radio")
    tree.inputs.event(pointerEvent);
  else tree.events(pointerEvent);
  if (sample.type !== "up") return true;
  remoteDomPointers.delete(id);
  const activation =
    hit.path
      .map((widget) => tree.attachments.get(widget))
      .find(
        (item) =>
          item?.kind === "button" ||
          item?.kind === "checkbox" ||
          item?.kind === "radio" ||
          item?.interactions.press,
      ) ?? target;
  if (!current?.path.includes(activation.id) || sample.button !== 0) {
    if (sample.button === 2) {
      const context = hit.path
        .map((widget) => tree.attachments.get(widget))
        .find((item) => item?.interactions.contextPress);
      if (context)
        tree.events({
          type: "context-press",
          id: context.id,
          clientX: sample.x,
          clientY: sample.y,
          modifiers: pointer.modifiers,
        });
    }
    return true;
  }
  const press = {
    button: 0,
    clientX: sample.x,
    clientY: sample.y,
    clickCount: 1,
    pointerId: id,
    pointerType: pointer.pointerType,
    bounds: rect(activation.element),
    modifiers: pointer.modifiers,
  };
  if (activation.kind === "button") {
    const operation = tree.inputs.beginButtonOperation(activation.id, "native-observation");
    tree.inputs.button({
      type: "button-native-activation",
      id: activation.id,
      operation,
      cause: "assistive",
      sample: press,
    });
  } else if (activation.kind === "checkbox" || activation.kind === "radio") {
    const control = nativeControl(activation);
    if (control instanceof HTMLInputElement) {
      const operation = tree.inputs.beginCheckOperation(activation.id, "assistive");
      control.checked = activation.kind === "radio" ? true : !control.checked;
      const result = tree.inputs.check({
        type: "check-native-provisional",
        id: activation.id,
        operation,
        cause: "assistive",
        sample: press,
        observed: nativeCheckObservations(tree, activation),
      });
      applyNativeCheckEffect(tree, result.effect);
      const settled = tree.inputs.check({
        type: "check-native-settlement",
        id: activation.id,
        operation,
        observed: nativeCheckObservations(tree, activation),
        notification: "change",
      });
      applyNativeCheckEffect(tree, settled.effect);
    }
  } else if (activation.kind !== "slider") {
    if (tree.inputs.userInteractionEligible(activation.id, hit.path))
      tree.events({ type: "press", id: activation.id, ...press });
  }
  return true;
}

export function domRemoteDesktopWheel(sample: DesktopWheelSample): boolean {
  const hit = remoteDomHit(sample.x, sample.y);
  if (!hit) return false;
  const { tree, target } = hit;
  const response = tree.events({
    type: "wheel",
    id: target.id,
    deltaX: sample.deltaX,
    deltaY: sample.deltaY,
    unit: sample.unit ?? "pixel",
    clientX: sample.x,
    clientY: sample.y,
    bounds: rect(target.element),
    modifiers: sample.modifiers ?? { shift: false, alt: false, ctrl: false, meta: false },
    ...(sample.pinch ? { pinch: true } : {}),
  });
  if (response.type === "prevent-default" || response.type === "consume") return true;
  // A pinch nobody handled scrolls nothing.
  if (sample.pinch) return false;
  const scale =
    sample.unit === "line"
      ? (sample.lineStep ?? 16)
      : sample.unit === "page"
        ? window.innerHeight
        : 1;
  for (const id of hit.path) {
    const current = tree.attachments.get(id);
    if (!current) continue;
    const element = scrollOwner(current);
    if (element.scrollHeight <= element.clientHeight && element.scrollWidth <= element.clientWidth)
      continue;
    element.scrollBy(sample.deltaX * scale, sample.deltaY * scale);
    return true;
  }
  return false;
}

export function domRemoteDesktopKey(sample: DesktopKeySample): boolean {
  let node: Element | null = document.activeElement;
  for (let depth = 0; node?.shadowRoot?.activeElement && depth < 8; depth++)
    node = node.shadowRoot.activeElement;
  while (node) {
    for (const tree of mountedTrees) {
      if (tree.stopped) continue;
      const id = tree.elements.get(domInputOwner(node));
      const target = id === undefined ? null : tree.attachments.get(id);
      if (!target) continue;
      if (target.terminalSurface) return target.terminalSurface.remoteKey(sample);
      if (target.codeEditor) return target.codeEditor.remoteKey(sample);
      const result = tree.inputs.key({
        ...sample,
        ...sample.modifiers,
        inText:
          node instanceof HTMLInputElement ||
          node instanceof HTMLTextAreaElement ||
          node.hasAttribute("contenteditable"),
        inMultilineText:
          node instanceof HTMLTextAreaElement ||
          (node instanceof HTMLElement && node.isContentEditable),
        preventDefault() {},
        stopPropagation() {},
        consume() {},
      });
      if (
        result.nativeDefault === "allow" &&
        (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement)
      ) {
        const before = node.value;
        if (remoteNativeTextKey(node, sample)) {
          if (node.value !== before) {
            if (node instanceof HTMLTextAreaElement && target.autoGrowRows)
              autoGrowTextArea(node, target.autoGrowRows);
            tree.events({ type: "input", id: target.id, value: node.value });
          }
          return true;
        }
      }
      return result.response.type !== "ignored";
    }
    const parent: Node | null = node.parentNode;
    node = parent instanceof ShadowRoot ? parent.host : node.parentElement;
  }
  return false;
}

export function domRemoteDesktopText(value: string): boolean {
  let node: Element | null = document.activeElement;
  for (let depth = 0; node?.shadowRoot?.activeElement && depth < 8; depth++)
    node = node.shadowRoot.activeElement;
  while (node) {
    for (const tree of mountedTrees) {
      if (tree.stopped) continue;
      const id = tree.elements.get(domInputOwner(node));
      const target = id === undefined ? null : tree.attachments.get(id);
      if (!target) continue;
      if (remoteDomCompositionOwner && remoteDomCompositionOwner !== target)
        domRemoteDesktopCancelComposition();
      if (remoteDomCompositionOwner === target) remoteDomCompositionOwner = null;
      if (target.codeEditor) return target.codeEditor.remoteText(value);
      if (target.terminalSurface) return target.terminalSurface.remoteText(value);
      if (target.richText) return target.richText.remoteTextInput({ type: "text", text: value });
      if (!(node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement)) continue;
      if (node.disabled || node.readOnly) return false;
      if (
        node instanceof HTMLInputElement &&
        !["text", "password", "search", "tel", "url", "email"].includes(node.type)
      )
        return false;
      if (!remoteNativeTextInsert(node, value)) return false;
      if (node instanceof HTMLTextAreaElement && target.autoGrowRows)
        autoGrowTextArea(node, target.autoGrowRows);
      tree.events({ type: "input", id: target.id, value: node.value });
      return true;
    }
    const parent: Node | null = node.parentNode;
    node = parent instanceof ShadowRoot ? parent.host : node.parentElement;
  }
  return false;
}

export function domRemoteDesktopPreedit(value: string, start: number, length: number): boolean {
  let node: Element | null = document.activeElement;
  for (let depth = 0; node?.shadowRoot?.activeElement && depth < 8; depth++)
    node = node.shadowRoot.activeElement;
  while (node) {
    for (const tree of mountedTrees) {
      if (tree.stopped) continue;
      const id = tree.elements.get(domInputOwner(node));
      const target = id === undefined ? null : tree.attachments.get(id);
      if (!target) continue;
      if (remoteDomCompositionOwner && remoteDomCompositionOwner !== target)
        domRemoteDesktopCancelComposition();
      const input = { type: "preedit" as const, text: value, start, length };
      const accepted = target.codeEditor
        ? target.codeEditor.remoteComposition(input)
        : target.richText
          ? target.richText.remoteTextInput(input)
          : node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement
            ? remoteNativeTextPreedit(node, value, start, length)
            : false;
      if (accepted) remoteDomCompositionOwner = target;
      return accepted;
    }
    const parent: Node | null = node.parentNode;
    node = parent instanceof ShadowRoot ? parent.host : node.parentElement;
  }
  return false;
}

export function cancelDomRemoteDesktopInput(): void {
  domRemoteDesktopCancelComposition();
  for (const [id] of remoteDomHover)
    remoteDomHoverAt(id, null, { type: "move", x: 0, y: 0, pointerId: id });
  for (const [id, hit] of remoteDomPointers) {
    if (!hit.tree.stopped) {
      hit.target.codeEditor?.remotePointer({ type: "cancel", x: 0, y: 0, pointerId: id });
      remoteNativeTextPointer(nativeControl(hit.target), {
        type: "cancel",
        x: 0,
        y: 0,
        pointerId: id,
      });
      const framePart = hit.path
        .map((widget) => hit.tree.attachments.get(widget))
        .find((item) => item && ["window-titlebar", "window-resize"].includes(item.kind));
      if (framePart)
        hit.tree.attachments
          .get(hit.tree.rootId)
          ?.windowFrame?.remotePointer(
            { type: "cancel", x: 0, y: 0, pointerId: id },
            framePart.kind,
          );
      const operation = remoteDomSliderOperations.get(id);
      if (operation !== undefined)
        hit.tree.inputs.slider({
          type: "slider-operation-cancel",
          id: hit.target.id,
          operation,
          reason: "pointer-cancel",
        });
      hit.tree.inputs.cancelPointerGestures(id);
    }
  }
  remoteDomPointers.clear();
  remoteDomSliderOperations.clear();
  cancelRemoteNativeTextPointers();
}
