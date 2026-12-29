import {
  windowResizeGeometry,
  withContentSizeLimits,
  type WindowResizeMetrics,
} from "../window-resize.ts";
import { FRAME_RESIZE_GRIP } from "./frame-grip.ts";
// Renderer-owned mechanics for a semantic application-window attachment.
// The widget tree supplies the frame's semantic children; this module only
// decorates those nodes.

import type {
  WindowFrameCommand,
  WindowFrameCommandResult,
  WindowFrameAppearance,
  WindowFrameAuthoredGeometry,
  WindowFrameContextHandler,
  WindowFrameEventSink,
  WindowFrameGeometry,
  WindowFrameIdentity,
  WindowFrameOptions,
  WindowFramePaperAppearance,
  WindowFrameProjectionInput,
  PreparedWindowFrameProjection,
  WindowFramePositionClamp,
  WindowFrameRect,
} from "../window-frame-contract.ts";
import {
  normalizeWindowFrameGeometry,
  resolveWindowFrameLength,
  validateWindowFrameBodySize,
} from "../window-frame-contract.ts";
import type { FrameChromeEnvironment } from "../frame-chrome-style.ts";
import {
  WINDOW_PRESENCE,
  presenceDuration,
  presenceSample,
  presenceTarget,
  type Presence,
} from "../window-presence.ts";
import {
  windowDragPosition,
  windowDragEndPosition,
  type WindowDragEnd,
  windowDragStarted,
} from "../window-frame-math.ts";
import { WINDOW_FRAME_MOTION, WINDOW_MORPH_CURVE, WINDOW_MOVE_CURVE } from "../window-motion.ts";
import { windowHandle, type WindowHandle } from "./window.ts";
import { windowHostOf } from "./compositor.ts";
import { syncWindowDisplay } from "./window-display.ts";
import { syncHostedWindowFilter } from "./window-host-filter.ts";
import { PAPER_COLOR_PROPERTIES } from "./css-color.ts";

import { FRAME_DEFAULTS, FRAME_EDGE, WINDOW_BODY_VIEWPORT_LAYOUT } from "../frame-defaults.ts";
import { cssColor } from "./css-color.ts";
import { WINDOW_BODY_HOST_CLASS, WINDOW_CONTROL_HOST_SELECTOR } from "./host-classes.ts";
import { Z_LAYERS } from "../../z-bands.ts";

export { WINDOW_BODY_HOST_CLASS, WINDOW_BODY_HOST_SELECTOR } from "./host-classes.ts";

export const frameMask = (path: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="${path}"/></svg>`)}`;

/** The attribute the DOM renderer projects from a widget's
 * `interactions.dragBlock`: the kernel sets it on pointer-owning controls
 * (`sdk/gui/internal/pointer-ownership.ts`) and `Widget.noDrag()` on anything
 * else. A press under one never starts a window drag. Document titles are not
 * marked: their click-versus-drag intent is resolved by the movement
 * threshold below. */
export const DRAG_BLOCK_ATTRIBUTE = "data-no-drag";

/** Whether a press whose composed path is `path` lands on a drag-blocking
 *  widget below `owner` (the element whose drag would start). Marks at or
 *  above the owner do not count: a reorderable Button still drags itself. */
export function dragBlockedBelow(path: readonly EventTarget[], owner: EventTarget): boolean {
  for (const node of path) {
    if (node === owner) return false;
    if (node instanceof Element && node.hasAttribute(DRAG_BLOCK_ATTRIBUTE)) return true;
  }
  return false;
}

export { WINDOW_DRAG_START_DISTANCE, windowDragStarted } from "../window-frame-math.ts";

/** Only an un-dragged title release may reach the title click. */
export function shouldDispatchDocumentTitleClick(input: {
  readonly pending: boolean;
  readonly dragging: boolean;
  readonly eventType: string;
}): boolean {
  return input.pending && !input.dragging && input.eventType === "pointerup";
}

export function documentTitleFromDragTarget(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  const title = target.closest<HTMLElement>("[data-document-title]");
  if (!title || title.querySelector(".yore-title-label[contenteditable]")) return null;
  return title;
}

const DOCUMENT_TITLE_MULTI_CLICK_MS = 400;

/** What a press needs of the document to keep its focus: the element that
 *  has it, through open shadow roots. */
interface FocusDocument {
  readonly activeElement: Element | null;
  addEventListener?(type: "pointerup" | "pointercancel", listener: () => void, capture: true): void;
  removeEventListener?(
    type: "pointerup" | "pointercancel",
    listener: () => void,
    capture: true,
  ): void;
}

/** The element that has the focus, inside shadow roots (a window body's). */
export function deepActiveElement(document: FocusDocument): Element | null {
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active;
}

/**
 * A press on a document's title icon keeps the focus where it was, as a press
 * on the rest of the titlebar does. The rest of the titlebar cancels its
 * pointerdown for that, but the icon cannot: that would also cancel the
 * native drag of its file. So the frame remembers the focused element as the
 * press starts (`hold`) and puts it back as the press ends — the release, a
 * drag's start or end, a context menu — before shared policy reads the focus
 * owner for the palette, the path menu or a rename.
 */
export class PressFocusKeeper {
  #held: (Element & { focus(options?: FocusOptions): void }) | null = null;
  #stopWatching: (() => void) | null = null;

  hold(document: FocusDocument): void {
    this.#stopWatching?.();
    const active = deepActiveElement(document);
    this.#held = active && "focus" in active ? (active as HTMLElement) : null;
    // The press may end anywhere — a release off the titlebar never reaches
    // the titlebar's own listeners — so the document hears its end too, and
    // a stale hold can never be put back by some later press.
    if (!this.#held || !document.addEventListener) return;
    const end = () => {
      this.restore(document);
    };
    document.addEventListener("pointerup", end, true);
    document.addEventListener("pointercancel", end, true);
    this.#stopWatching = () => {
      this.#stopWatching = null;
      document.removeEventListener?.("pointerup", end, true);
      document.removeEventListener?.("pointercancel", end, true);
    };
  }

  restore(document: FocusDocument): void {
    this.#stopWatching?.();
    const held = this.#held;
    this.#held = null;
    if (!held || !held.isConnected || deepActiveElement(document) === held) return;
    held.focus({ preventScroll: true });
  }
}

export function documentTitleContainsPoint(
  title: Pick<DOMRectReadOnly, "left" | "right" | "top" | "bottom">,
  point: { readonly clientX: number; readonly clientY: number },
): boolean {
  return (
    point.clientX >= title.left &&
    point.clientX <= title.right &&
    point.clientY >= title.top &&
    point.clientY <= title.bottom
  );
}

export function documentTitleClickDetail(
  previous: { readonly timeStamp: number } | null,
  timeStamp: number,
): number {
  return previous && timeStamp - previous.timeStamp <= DOCUMENT_TITLE_MULTI_CLICK_MS ? 2 : 1;
}

/** Mouse pointerup can be lost (release off-window before capture, a
 *  rebind mid-press). A later hover must not inherit that armed gesture. */
export function windowDragMouseReleased(pointer: {
  readonly pointerType: string;
  readonly buttons: number;
}): boolean {
  return pointer.pointerType === "mouse" && pointer.buttons === 0;
}

const HIDDEN_PRESENCE: Presence = { alpha: 0, tilt: 1 };
/** Samples per presence animation; the shared curve is drawn through them. */
const PRESENCE_KEYFRAMES = 12;

/** The tilt `t` (0…1 of WINDOW_PRESENCE.tilt) as a transform hinged on the
 *  frame's top edge. A flat frame keeps its perspective, as it always has. */
function presenceTransform(t: number): string {
  const { degrees, perspective } = WINDOW_PRESENCE.tilt;
  return `perspective(${String(perspective)}px) rotateX(${String(-degrees * t)}deg)`;
}

export const WINDOW_FRAME_CSS = `
/* Active window-drag cursor override. wireDrag() adds
 * .yore-window-dragging to <html> only after pointer movement crosses the
 * drag threshold. Force the grabbing cursor globally so an interactive
 * document title starts with its pointer cursor but switches to grabbing for
 * the actual drag, even after pointer capture moves away from the title. */
html.yore-window-dragging,
html.yore-window-dragging * {
  cursor: var(--cursor-grabbing) !important;
}

`;

/** Lower shared frame motion to the DOM box after a drag or carried-phase change. */
function syncFrameTransition(element: HTMLElement): void {
  if (element.classList.contains("dragging")) {
    element.style.transition = "none";
  } else if (element.classList.contains("settling")) {
    const easing = `cubic-bezier(${WINDOW_MORPH_CURVE.join(", ")})`;
    element.style.transition = ["transform", "width"]
      .map((property) => `${property} ${String(WINDOW_FRAME_MOTION.settleMs)}ms ${easing}`)
      .join(", ");
  } else {
    element.style.transition = `background ${String(WINDOW_FRAME_MOTION.backgroundMs)}ms ease`;
  }
}

type WindowFrameDetachBridge = (window: WindowHandle) => void;
let detachBridge: WindowFrameDetachBridge | null = null;

/** Install host lifecycle cleanup at the DOM boundary. */
export function registerWindowFrameDetachBridge(bridge: WindowFrameDetachBridge): void {
  detachBridge = bridge;
}

/** Let the host manager perform registry/stack cleanup before removal. */
export function applyWindowFrameDetach(window: HTMLElement): void {
  detachBridge?.(windowHandle(window));
}

function ensureFrameStyles(): void {
  if (document.head.querySelector("style[data-yore-window-frame]") !== null) return;
  const style = document.createElement("style");
  style.dataset.yoreWindowFrame = "";
  style.textContent = WINDOW_FRAME_CSS;
  document.head.append(style);
}

function frameOf(element: HTMLElement): WindowFrameRect {
  const rect = element.getBoundingClientRect();
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

/** Authored window layout box. `getBoundingClientRect` goes stale while a
 *  host is skipped for wobble (the hit-test transform stops updating), and
 *  drag-end snap would then write the start position back. */
function layoutFrameOf(element: HTMLElement): WindowFrameRect {
  return windowHandle(element).frame();
}

function authoredLength(value: string): WindowFrameAuthoredGeometry["left"] {
  const source = value.trim();
  if (source === "") return null;
  const suffix = source.endsWith("%") ? "%" : source.endsWith("px") ? "px" : null;
  if (suffix === null) throw new Error(`Unsupported authored frame length: ${source}`);
  const number = Number(source.slice(0, -suffix.length));
  if (!Number.isFinite(number)) throw new Error(`Invalid authored frame length: ${source}`);
  return suffix === "%" ? { unit: "percent", value: number } : number;
}

function authoredGeometry(element: HTMLElement): WindowFrameAuthoredGeometry {
  const zIndex = element.style.zIndex.trim();
  const parsedZ = zIndex === "" ? null : Number(zIndex);
  if (parsedZ !== null && (!Number.isFinite(parsedZ) || !Number.isInteger(parsedZ)))
    throw new Error(`Invalid authored frame z-index: ${zIndex}`);
  return {
    left: authoredLength(element.style.left),
    top: authoredLength(element.style.top),
    width: authoredLength(element.style.width),
    height: authoredLength(element.style.height),
    zIndex: parsedZ,
  };
}

function cssLength(value: WindowFrameGeometry["left"]): string {
  if (value === null || value === undefined) return "";
  return typeof value === "number" ? `${String(value)}px` : `${String(value.value)}%`;
}

function normalizeDomGeometry(
  element: HTMLElement,
  geometry: WindowFrameGeometry,
): WindowFrameGeometry {
  const normalized = normalizeWindowFrameGeometry(geometry);
  const containing = element.offsetParent ?? element.parentElement;
  const width = containing?.clientWidth ?? 0;
  const height = containing?.clientHeight ?? 0;
  resolveWindowFrameLength(normalized.left, width);
  resolveWindowFrameLength(normalized.top, height);
  resolveWindowFrameLength(normalized.width, width);
  resolveWindowFrameLength(normalized.height, height);
  return normalized;
}

function setGeometry(element: HTMLElement, geometry: WindowFrameGeometry): void {
  const normalized = normalizeDomGeometry(element, geometry);
  const frame: Record<string, string | number | null> = {};
  for (const key of ["left", "top", "width", "height"] as const) {
    if (!(key in normalized)) continue;
    const value = normalized[key];
    frame[key] = value === null ? null : typeof value === "number" ? value : cssLength(value);
  }
  if ("zIndex" in normalized) frame.zIndex = normalized.zIndex ?? null;
  windowHandle(element).setFrame(frame);
}

function setIdentity(element: HTMLElement, identity: WindowFrameIdentity): void {
  element.setAttribute("app", identity.app);
  if (identity.instanceKey != null) element.dataset.instanceKey = String(identity.instanceKey);
}

function setAppearance(element: HTMLElement, appearance: WindowFrameAppearance): void {
  if (appearance.contentSizeLimits !== undefined)
    (
      element as HTMLElement & {
        setContentSizeLimits?: (limits: WindowFrameAppearance["contentSizeLimits"]) => void;
      }
    ).setContentSizeLimits?.(appearance.contentSizeLimits);
  if (appearance.clientDecorated !== undefined) {
    element.classList.toggle("wl-csd", appearance.clientDecorated !== false);
    element.toggleAttribute("frame-shadow", appearance.clientDecorated === "no-shadow");
  }
  if (appearance.independentStack !== undefined)
    element.toggleAttribute("independent-stack", appearance.independentStack);
  if (appearance.detached !== undefined) {
    if (appearance.detached) {
      element.dataset.detached = "1";
    } else {
      delete element.dataset.detached;
    }
  }
  if (appearance.group !== undefined) {
    if (appearance.group == null) {
      element.removeAttribute("group");
      delete element.dataset.group;
    } else {
      element.setAttribute("group", appearance.group);
      element.dataset.group = appearance.group;
    }
  }
  if (appearance.groupLead !== undefined) {
    element.toggleAttribute("group-lead", appearance.groupLead);
    if (appearance.groupLead) element.dataset.groupLead = "1";
    else delete element.dataset.groupLead;
  }
  if (appearance.independentClose !== undefined)
    element.toggleAttribute("independent-close", appearance.independentClose);
  if (appearance.mobileClusterSeparator !== undefined) {
    if (appearance.mobileClusterSeparator == null) {
      element.removeAttribute("mobile-cluster-separator");
      delete element.dataset.mobileClusterSeparator;
    } else {
      element.setAttribute("mobile-cluster-separator", appearance.mobileClusterSeparator);
      element.dataset.mobileClusterSeparator = appearance.mobileClusterSeparator;
    }
  }
  if (appearance.icon !== undefined) {
    if (appearance.icon == null) element.removeAttribute("icon");
    else element.setAttribute("icon", appearance.icon);
  }
  if (appearance.iconImage !== undefined) {
    if (appearance.iconImage == null) delete element.dataset.iconImg;
    else element.dataset.iconImg = appearance.iconImage;
  }
  if (appearance.taskLabel !== undefined) {
    if (appearance.taskLabel == null) delete element.dataset.taskLabel;
    else element.dataset.taskLabel = appearance.taskLabel;
  }
}

function paperColor(value: WindowFramePaperAppearance["palette"]["paper"]): string {
  return `rgb(${value.rgb.join(" ")} / ${String(value.opacity)})`;
}

function setPaperAppearance(
  element: HTMLElement,
  appearance: WindowFramePaperAppearance | undefined,
): void {
  if (!appearance) {
    delete element.dataset.color;
    for (const property of [
      "--c-accent",
      PAPER_COLOR_PROPERTIES.paper.property,
      PAPER_COLOR_PROPERTIES.ink.property,
      PAPER_COLOR_PROPERTIES.paperLine.property,
      "--paper-thumb",
    ])
      element.style.removeProperty(property);
    return;
  }
  const { palette } = appearance;
  if (appearance.colorId === null) delete element.dataset.color;
  else element.dataset.color = appearance.colorId;
  element.style.setProperty("--c-accent", palette.accent.rgb.join(" "));
  element.style.setProperty(PAPER_COLOR_PROPERTIES.paper.property, paperColor(palette.paper));
  element.style.setProperty(PAPER_COLOR_PROPERTIES.ink.property, paperColor(palette.ink));
  element.style.setProperty(
    PAPER_COLOR_PROPERTIES.paperLine.property,
    paperColor(palette.lineColor),
  );
  element.style.setProperty("--paper-thumb", paperColor(palette.thumb));
}

function frameHidesBodyEdge(element: HTMLElement, options: WindowFrameOptions): boolean {
  return (
    options.mobile === true ||
    element.classList.contains("wl-csd") ||
    document.documentElement.classList.contains("mobile")
  );
}

const bodyEdges = new WeakMap<HTMLElement, HTMLElement>();

/** The frame's bottom rule (FRAME_EDGE): an element laid over the end of
 *  the body's own content, so it paints above full-bleed content (Stickies'
 *  ruled paper) and the body's overflow still clips it on collapse. CSD,
 *  and phone frames hide it (frameHidesBodyEdge). A maximized frame keeps
 *  it: its geometry puts the rule just past the working area. */
function paintBodyBottomEdge(body: HTMLElement, hidden: boolean): void {
  body.style.position = "relative";
  body.style.overflowX = WINDOW_BODY_VIEWPORT_LAYOUT.overflowX;
  body.style.overflowY = WINDOW_BODY_VIEWPORT_LAYOUT.overflowY;
  const root: Node = body.shadowRoot ?? body;
  let edge = bodyEdges.get(body);
  if (!edge) {
    edge = document.createElement("div");
    edge.setAttribute("aria-hidden", "true");
    edge.dataset.yoreFrameEdge = "";
    Object.assign(edge.style, {
      position: "absolute",
      left: "0",
      right: "0",
      bottom: "0",
      pointerEvents: "none",
      zIndex: "1",
      background: cssColor(FRAME_EDGE.color),
    });
    bodyEdges.set(body, edge);
  }
  if (edge.parentNode !== root || root.lastChild !== edge) root.appendChild(edge);
  edge.style.height = hidden ? "0px" : `${String(FRAME_EDGE.width)}px`;
}

/** The grip marks on every realized `window-resize` part — a live frame's
 *  handle and a `WindowFramePreview`'s alike. */
export function paintResizeGrip(handle: HTMLElement): void {
  handle.style.backgroundRepeat = "no-repeat";
  handle.style.backgroundPosition = "center";
  handle.style.backgroundImage = `light-dark(${FRAME_RESIZE_GRIP.light}, ${FRAME_RESIZE_GRIP.dark})`;
}

function setLeadingLabel(element: HTMLElement, value: string): void {
  const first = element.firstChild;
  if (first?.nodeType === Node.TEXT_NODE) first.nodeValue = value;
  else element.prepend(element.ownerDocument.createTextNode(value));
}

/** The private attachment held by an application-window renderer node. */
export class DomWindowFrameAttachment {
  private remoteGesture: {
    kind: "drag" | "resize";
    pointerId: number;
    x: number;
    y: number;
    frame: WindowFrameRect;
    started: boolean;
  } | null = null;
  private readonly listeners: Array<() => void> = [];
  private partListeners: Array<() => void> = [];
  private titlebar: HTMLElement | null = null;
  private titleLabel: HTMLElement | null = null;
  private resizeHandle: HTMLElement | null = null;
  private bodyHost: HTMLElement | null = null;
  private bodyAmbiguous = false;
  private dragClamp: WindowFramePositionClamp | null = null;
  private snapSource: (() => boolean) | null = null;
  private lastTitleClick: { timeStamp: number } | null = null;
  private suppressNativeTitleClick = false;
  /** Whether the latest press landed on the bare titlebar (not its title or
   *  a caption button) and has not become a drag: its double-click maximizes. */
  private bareTitlebarPress = false;
  private titleCaptureCleanup: (() => void) | null = null;
  private readonly iconFocus = new PressFocusKeeper();
  private pendingDrag: {
    pointerId: number;
    x: number;
    y: number;
    frame: WindowFrameRect;
    title: HTMLElement | null;
    capture: HTMLElement;
  } | null = null;
  private drag: {
    pointerId: number;
    x: number;
    y: number;
    frame: WindowFrameRect;
    capture: HTMLElement;
  } | null = null;
  private resize: { pointerId: number; x: number; y: number; frame: WindowFrameRect } | null = null;
  private collapseDispose: (() => void) | null = null;
  private collapseGeneration = 0;
  private collapsedExpandedHeight: string | null = null;
  private motionGeneration = 0;
  private motionPreviousTransition: string | null = null;
  private resizeMetrics: WindowResizeMetrics | null = null;
  private resizeSettleTimer: ReturnType<typeof setTimeout> | null = null;
  /** Guest content-box limits (xdg min/max). 0 on an axis means unbounded. */
  private contentSizeLimits: {
    minWidth: number;
    minHeight: number;
    maxWidth: number;
    maxHeight: number;
  } | null = null;
  private frameProjectionIssuedRevision = 0;
  private frameProjectionAcceptedRevision = 0;
  private frameProjectionToken: object | null = null;
  private frameProjectionAcceptedState: WindowFrameProjectionInput["state"] | null = null;
  private disposed = false;
  /** Called after the frame state its chrome's look follows changes (an
   *  accepted projection, a rolled-back one, client decoration). */
  onChromeChange: (() => void) | null = null;
  /** The frame state the chrome was last styled for. */
  private chromeState: WindowFrameProjectionInput["state"] | null = null;
  /** The presence change in flight, or the settled one (window-presence.ts). */
  private presenceRun: {
    readonly from: Presence;
    readonly to: Presence;
    readonly start: number;
    readonly duration: number;
  } = { from: HIDDEN_PRESENCE, to: HIDDEN_PRESENCE, start: 0, duration: 0 };
  private presenceAnimation: Animation | null = null;

  private notRespondingLabel: HTMLElement | null = null;
  private responsiveOpacity: string | null = null;
  private paintResponsiveness(notResponding: boolean): void {
    if (notResponding && this.titleLabel && !this.notRespondingLabel) {
      this.notRespondingLabel = this.element.ownerDocument.createElement("span");
      this.notRespondingLabel.textContent = " (Not Responding)";
      this.titleLabel.after(this.notRespondingLabel);
    } else if (!notResponding) {
      this.notRespondingLabel?.remove();
      this.notRespondingLabel = null;
    }
    if (this.bodyHost) {
      if (notResponding) {
        this.responsiveOpacity ??= this.bodyHost.style.opacity;
        this.bodyHost.style.opacity = "0.45";
      } else if (this.responsiveOpacity !== null) {
        this.bodyHost.style.opacity = this.responsiveOpacity;
        this.responsiveOpacity = null;
      }
    }
  }

  /** Draw the frame's presence for `state`: how much of it shows and how far
   *  it is tipped back. The DOM animates the change itself; under
   *  html-in-canvas hosts the element stays opaque and flat (an animating
   *  opacity freezes in the host's raster cache) and the compositor fades
   *  the alpha published in `--yore-presence-alpha`. */
  private paintPresence(state: { visible: boolean; active: boolean | undefined }): void {
    const target = presenceTarget({
      visible: state.visible,
      active: state.active,
      dialog: !!this.options.dialog,
    });
    const style = this.element.style;
    if (document.documentElement.dataset.htmlCanvasHosts) {
      this.presenceAnimation?.cancel();
      this.presenceAnimation = null;
      this.presenceRun = { from: target, to: target, start: 0, duration: 0 };
      // Transform and origin are the compositor's here: it writes each
      // window's hit-test matrix into them (compositor.ts drawChild).
      if (style.opacity !== "1") style.opacity = "1";
      const alpha = String(target.alpha);
      if (style.getPropertyValue("--yore-presence-alpha") !== alpha)
        style.setProperty("--yore-presence-alpha", alpha);
      syncHostedWindowFilter(this.element, state.visible, !!this.options.dialog);
      // The live view reads the published alpha; the compositor owns this
      // frame's matrix and fades its screen blit separately.
      return;
    }
    syncHostedWindowFilter(this.element, false, false);
    const run = this.presenceRun;
    if (run.to.alpha === target.alpha && run.to.tilt === target.tilt) return;
    const now = performance.now();
    const from = presenceSample(run.from, run.to, now - run.start, run.duration);
    const duration = presenceDuration(target);
    this.presenceRun = { from, to: target, start: now, duration };
    this.presenceAnimation?.cancel();
    this.presenceAnimation = null;
    style.transformOrigin = "50% 0";
    style.opacity = String(target.alpha);
    style.transform = presenceTransform(target.tilt);
    if (duration <= 0 || typeof this.element.animate !== "function") return;
    const frames: Keyframe[] = [];
    for (let i = 0; i <= PRESENCE_KEYFRAMES; i++) {
      const sample = presenceSample(from, target, (i / PRESENCE_KEYFRAMES) * duration, duration);
      frames.push({ opacity: sample.alpha, transform: presenceTransform(sample.tilt) });
    }
    const animation = this.element.animate(frames, { duration, easing: "linear" });
    this.presenceAnimation = animation;
    animation.onfinish = () => {
      if (this.presenceAnimation === animation) this.presenceAnimation = null;
      animation.cancel();
    };
  }

  /** The body's bottom accent, hidden for CSD and phone frames. */
  private paintBodyEdge(): void {
    if (this.bodyHost)
      paintBodyBottomEdge(this.bodyHost, frameHidesBodyEdge(this.element, this.options));
  }

  /** What the frame's chrome parts look like under (frame-chrome-style.ts). */
  chromeEnvironment(): FrameChromeEnvironment {
    const state = this.chromeState;
    return {
      options: this.options,
      active: state?.active,
      unsaved: state?.unsaved ?? false,
      clientDecorated:
        this.element.classList.contains("wl-csd") &&
        (this.element.hasAttribute("frame-shadow") ? "no-shadow" : true),
      maximized: state?.maximized ?? false,
      collapsed: state?.collapsed ?? false,
      touchDialog:
        (this.options.mobile === true || document.documentElement.classList.contains("mobile")) &&
        !!this.options.dialog &&
        this.options.dialog !== "floating",
      separator:
        this.options.mobile === true || document.documentElement.classList.contains("mobile")
          ? ((this.element.getAttribute("mobile-cluster-separator") as
              | "subtle"
              | "strong"
              | null) ?? null)
          : null,
    };
  }

  /** The device scale a dragged frame's position is rounded to. */
  private devicePixelRatio(): number {
    return this.element.ownerDocument.defaultView?.devicePixelRatio || 1;
  }

  constructor(
    readonly element: HTMLElement,
    private readonly options: WindowFrameOptions,
    private readonly eventSink: WindowFrameEventSink,
  ) {
    ensureFrameStyles();
    (
      element as HTMLElement & {
        setContentSizeLimits?: (limits: DomWindowFrameAttachment["contentSizeLimits"]) => void;
      }
    ).setContentSizeLimits = (limits) => {
      this.contentSizeLimits = limits;
    };
    element.classList.add("yore-window", "fade-in");
    syncFrameTransition(element);
    element.setAttribute("name", options.name);
    element.setAttribute("label", options.label ?? options.name);
    element.dataset.name = options.name;
    if (options.group) {
      element.setAttribute("group", options.group);
      element.dataset.group = options.group;
    }
    if (options.groupLead) element.setAttribute("group-lead", "");
    if (options.groupLead) element.dataset.groupLead = "1";
    if (options.independentClose) element.setAttribute("independent-close", "");
    if (options.mobileClusterSeparator) {
      element.setAttribute("mobile-cluster-separator", options.mobileClusterSeparator);
      element.dataset.mobileClusterSeparator = options.mobileClusterSeparator;
    }
    if (options.minId) {
      element.setAttribute("min-id", options.minId);
      element.dataset.minId = options.minId;
    }
    if (options.dockTo) {
      element.dataset.dockTo = options.dockTo;
      element.setAttribute("dock-to", options.dockTo);
    }
    if (options.dockSide) {
      element.dataset.dockSide = options.dockSide;
      element.setAttribute("dock-side", options.dockSide);
    }
    if (options.dockAlign) {
      element.dataset.dockAlign = options.dockAlign;
      element.setAttribute("dock-align", options.dockAlign);
    }
    if (options.dockFitHeight) {
      element.dataset.dockFitHeight =
        options.dockFitHeight === true ? "column" : options.dockFitHeight;
      element.setAttribute(
        "dock-fit-height",
        options.dockFitHeight === true ? "column" : options.dockFitHeight,
      );
    }
    if (options.dockFitWidth === false) {
      element.dataset.dockFitWidth = "false";
      element.setAttribute("dock-fit-width", "false");
    }
    const flags: ReadonlyArray<readonly [keyof WindowFrameOptions, string]> = [
      ["utility", "utility"],
      ["document", "document"],
      ["resizeY", "resize-y"],
      ["alwaysOnTop", "always-on-top"],
      ["noResize", "no-resize"],
      ["noClose", "no-close"],
      ["noMinimize", "no-minimize"],
      ["noMaximize", "no-maximize"],
      ["noTitlebar", "no-titlebar"],
      ["noActivate", "no-activate"],
      ["dragAnywhere", "drag-anywhere"],
    ];
    for (const [key, attribute] of flags) {
      if (!options[key]) continue;
      element.setAttribute(attribute, "");
      const datasetKey = attribute.replace(/-([a-z])/g, (_, letter: string) =>
        letter.toUpperCase(),
      );
      element.dataset[datasetKey] = "1";
    }
    if (options.paper) element.setAttribute("skin", "paper");
    if (options.dialog) {
      element.classList.add(options.dialog === "floating" ? "yore-floating-dialog" : "yore-dialog");
      if (options.dialog === "resizable") element.classList.add("yore-dialog-resizable");
    }
    if (options.mobileGroupStack) element.setAttribute("mobile-group-stack", "");
    if (options.mobile) element.setAttribute("mobile", "");
    // A newly mounted frame is presentation-staged until reveal/admission.
    // Keep native descendants out of focus navigation during that interval.
    windowHandle(element).setFrameInputExcluded(true);
    element.style.position = "absolute";
    // The hosted compositor owns the fade and hit-test transform. A tilted
    // DOM element in a layoutsubtree host gives drawElementImage a transformed
    // paint layer; ordinary DOM windows start clear and tipped back.
    if (document.documentElement.dataset.htmlCanvasHosts) {
      element.style.opacity = "1";
      element.style.transformOrigin = "0 0";
      element.style.transform = "none";
    } else {
      element.style.opacity = "0";
      element.style.transformOrigin = "50% 0";
      element.style.transform = presenceTransform(HIDDEN_PRESENCE.tilt);
    }
    element.style.display = "flex";
    element.style.flexDirection = "column";
    element.style.boxSizing = FRAME_DEFAULTS.layout.boxSizing;
    element.style.overflowX = FRAME_DEFAULTS.layout.overflowX;
    element.style.overflowY = FRAME_DEFAULTS.layout.overflowY;
    // The frame's edge, fill and shadow are resolved with its state
    // (frameRootBase) when the renderer styles the window.
    const band = options.alwaysOnTop ? "alwaysOnTop" : "windowBase";
    element.style.zIndex = String(Z_LAYERS[band]);
    setGeometry(element, {
      left: options.left,
      top: options.top,
      width: options.width,
      height: options.height,
    });
    this.bindDragTracking();
  }

  /** External coordinate input realizes frame behavior through frame intents,
   * without manufacturing browser events or user activation. */
  remotePointer(
    sample: {
      type: "move" | "down" | "up" | "cancel";
      x: number;
      y: number;
      pointerId?: number;
      button?: number;
    },
    part: string,
  ): boolean {
    if (this.disposed) return false;
    const id = sample.pointerId ?? 1;
    if (sample.type === "down") {
      if (sample.button === 2 && part === "window-maximize") {
        this.eventSink({
          type: "intent",
          intent: { type: "snap-menu", anchor: frameOf(this.element) },
        });
        return true;
      }
      if (sample.button !== 0) return false;
      if (part === "window-titlebar" || part === "window-resize") {
        const kind = part === "window-resize" ? "resize" : "drag";
        this.remoteGesture = {
          kind,
          pointerId: id,
          x: sample.x,
          y: sample.y,
          frame: layoutFrameOf(this.element),
          started: false,
        };
        if (kind === "resize")
          this.eventSink({ type: "resize-start", gesture: { frame: this.remoteGesture.frame } });
        return true;
      }
      return ["window-close", "window-minimize", "window-maximize", "window-collapse"].includes(
        part,
      );
    }
    const gesture = this.remoteGesture;
    if (gesture?.pointerId === id) {
      if (sample.type === "move") {
        const dx = sample.x - gesture.x;
        const dy = sample.y - gesture.y;
        if (gesture.kind === "drag") {
          if (!gesture.started && !windowDragStarted(dx, dy)) return true;
          if (!gesture.started) {
            gesture.started = true;
            this.eventSink({
              type: "drag-start",
              gesture: { pointer: { x: gesture.x, y: gesture.y }, frame: gesture.frame },
            });
          }
          const scale = this.devicePixelRatio();
          const next = windowDragPosition(
            gesture.frame,
            dx,
            dy,
            !!this.snapSource?.(),
            this.dragClamp,
            scale,
          );
          setGeometry(this.element, next);
          this.eventSink({
            type: "drag-move",
            gesture: {
              frame: layoutFrameOf(this.element),
              delta: { x: next.left - gesture.frame.left, y: next.top - gesture.frame.top },
              scale,
            },
          });
        } else {
          const minWidth =
            this.options.minWidth === "content"
              ? this.measureContentMin().width
              : (this.options.minWidth ?? 220);
          const minHeight =
            this.options.minHeight === "content"
              ? this.measureContentMin().height
              : (this.options.minHeight ?? 60);
          const next = windowResizeGeometry(
            gesture.frame,
            {
              minWidth,
              minHeight,
              maxWidth: this.contentSizeLimits?.maxWidth || Infinity,
              maxHeight: this.contentSizeLimits?.maxHeight || Infinity,
              aspect: null,
            },
            dx,
            dy,
            !!this.options.resizeY,
            !!this.snapSource?.(),
          );
          setGeometry(this.element, next);
          this.eventSink({ type: "resize-move", gesture: { frame: layoutFrameOf(this.element) } });
        }
        return true;
      }
      this.remoteGesture = null;
      if (gesture.kind === "drag" && gesture.started) {
        // As a pointer drag settles: a release snaps, a cancel does not.
        this.settleDrag(sample.type === "up" ? "release" : "cancel");
        const frame = layoutFrameOf(this.element);
        this.eventSink({ type: "drag-end", gesture: { frame } });
        this.eventSink({ type: "geometry-settled", frame });
      } else if (gesture.kind === "resize") {
        const frame = layoutFrameOf(this.element);
        this.eventSink({ type: "resize-end", gesture: { frame } });
        this.eventSink({ type: "geometry-settled", frame });
      }
      return true;
    }
    if (sample.type !== "up" || sample.button !== 0) return false;
    const intent =
      part === "window-close"
        ? "close"
        : part === "window-minimize"
          ? "minimize"
          : part === "window-maximize"
            ? "maximize"
            : part === "window-collapse"
              ? "collapse"
              : null;
    if (!intent) return false;
    this.eventSink({
      type: "intent",
      intent:
        intent === "close" ? { type: "close", anchor: frameOf(this.element) } : { type: intent },
    });
    return true;
  }

  applyPaperAppearance(appearance: WindowFramePaperAppearance | undefined): void {
    setPaperAppearance(this.element, appearance);
  }

  /** Bind semantic frame children after the parent's reconciliation pass. */
  bindChildren(
    children: ReadonlyMap<string, HTMLElement>,
    directBodies: readonly HTMLElement[],
  ): void {
    for (const dispose of this.partListeners.splice(0)) dispose();
    this.paintResponsiveness(false);
    const oldBody = this.bodyHost;
    const nextBody = directBodies.length === 1 ? (directBodies[0] ?? null) : null;
    if (oldBody !== nextBody) {
      this.collapseGeneration++;
      this.collapseDispose?.();
      this.collapseDispose = null;
      if (oldBody) oldBody.inert = false;
    }
    const listenerStart = this.listeners.length;
    this.titlebar = children.get("window-titlebar") ?? null;
    this.titleLabel = children.get("window-title-label") ?? null;
    this.resizeHandle = children.get("window-resize") ?? null;
    this.bodyAmbiguous = directBodies.length > 1;
    this.bodyHost = nextBody;
    if (this.bodyHost) {
      const viewport = WINDOW_BODY_VIEWPORT_LAYOUT;
      this.bodyHost.classList.add(WINDOW_BODY_HOST_CLASS);
      this.bodyHost.style.flex = `${String(viewport.grow)} ${String(viewport.shrink)} auto`;
      this.bodyHost.style.minWidth = `${String(viewport.minWidth.value)}px`;
      this.bodyHost.style.minHeight = `${String(viewport.minHeight.value)}px`;
      this.bodyHost.style.display = "flex";
      this.bodyHost.style.flexDirection = viewport.mode;
      this.bodyHost.inert = this.element.classList.contains("collapsed");
      if (this.bodyHost.inert) this.bodyHost.style.height = "0px";
      if (this.options.mobile) this.bodyHost.setAttribute("mobile", "");
      this.paintBodyEdge();
    }
    this.paintResponsiveness(this.chromeState?.notResponding ?? false);
    for (const [kind, intent] of [
      ["window-close", "close"],
      ["window-minimize", "minimize"],
      ["window-maximize", "maximize"],
      ["window-collapse", "collapse"],
    ] as const) {
      const control = children.get(kind);
      if (!control) continue;
      this.listen(control, "click", (event) => {
        event.preventDefault();
        // Close carries its button's rect so the close effect can start there.
        this.eventSink({
          type: "intent",
          intent:
            intent === "close" ? { type: intent, anchor: frameOf(control) } : { type: intent },
        });
      });
    }
    const maximize = children.get("window-maximize");
    if (maximize) {
      this.listen(maximize, "contextmenu", (event) => {
        event.preventDefault();
        this.eventSink({
          type: "intent",
          intent: { type: "snap-menu", anchor: frameOf(maximize) },
        });
      });
    }
    if (this.titlebar) {
      const titlebar = this.titlebar;
      const doc = titlebar.ownerDocument;
      this.listen(titlebar, "pointerdown", (event) => {
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest("[data-window-title-icon]")) this.iconFocus.hold(doc);
      });
      // Each runs before the root's routing (they are on the titlebar), so
      // the focus is back before a press or context menu is reported.
      for (const end of [
        "pointerup",
        "pointercancel",
        "dragstart",
        "dragend",
        "contextmenu",
      ] as const)
        this.listen(titlebar, end, () => {
          this.iconFocus.restore(doc);
        });
      // A double-click on the bare titlebar maximizes or restores. The title
      // pill's own double-click is the title's (the palette, a document's
      // rename), and the caption buttons are their own. The drag path
      // captures the pointer on the frame, so the native click and dblclick
      // target the frame, not the titlebar: judge by where the press landed.
      this.listen(
        titlebar,
        "pointerdown",
        (event) => {
          const target = event.target instanceof Element ? event.target : null;
          this.bareTitlebarPress =
            event.button === 0 &&
            !!target &&
            !target.closest(`[data-document-title],${WINDOW_CONTROL_HOST_SELECTOR}`);
        },
        true,
      );
      this.listen(this.element, "dblclick", () => {
        if (!this.bareTitlebarPress) return;
        this.bareTitlebarPress = false;
        this.eventSink({ type: "intent", intent: { type: "maximize" } });
      });
    }
    if (this.resizeHandle && !(this.options.mobile && !this.options.utility))
      this.bindResize(this.resizeHandle);
    if (!this.options.sheet && !(this.options.mobile && !this.options.utility))
      this.bindDrag(this.options.dragAnywhere || !this.titlebar ? this.element : this.titlebar);
    this.partListeners = this.listeners.splice(listenerStart);
  }

  /** Frame-owned move/up/cancel/lost-capture. These must outlive titlebar
   *  rebinds — `bindChildren` disposes part listeners, and a lost pointerup
   *  used to leave pendingDrag armed so the next hover moved the window. */
  private bindDragTracking(): void {
    // A title captures its own press to keep its hover-sized hit box through
    // release. An off-title release or drag must discard the captured native click.
    this.listen(
      this.element,
      "pointerdown",
      () => {
        this.suppressNativeTitleClick = false;
        // The titlebar's own capture listener, below this one, sets it again.
        this.bareTitlebarPress = false;
      },
      true,
    );
    this.listen(
      this.element,
      "click",
      (event) => {
        if (!this.suppressNativeTitleClick || !event.isTrusted) return;
        this.suppressNativeTitleClick = false;
        event.preventDefault();
        event.stopImmediatePropagation();
      },
      true,
    );
    this.listen(this.element, "pointermove", (event) => {
      const pointer = event;
      if (
        (this.pendingDrag?.pointerId === pointer.pointerId ||
          this.drag?.pointerId === pointer.pointerId) &&
        windowDragMouseReleased(pointer)
      ) {
        this.finishPointerDrag(pointer, { snap: Boolean(this.drag) });
        return;
      }
      if (!this.drag) {
        const pending = this.pendingDrag;
        if (!pending || pending.pointerId !== pointer.pointerId) return;
        const deltaX = pointer.clientX - pending.x;
        const deltaY = pointer.clientY - pending.y;
        if (!windowDragStarted(deltaX, deltaY)) return;
        this.pendingDrag = null;
        this.bareTitlebarPress = false;
        this.drag = {
          pointerId: pending.pointerId,
          x: pending.x,
          y: pending.y,
          frame: pending.frame,
          capture: pending.capture,
        };
        this.element.classList.add("dragging");
        syncFrameTransition(this.element);
        document.documentElement.classList.add("yore-window-dragging");
        this.eventSink({
          type: "drag-start",
          gesture: {
            pointer: { x: pending.x, y: pending.y },
            frame: pending.frame,
          },
        });
      }
      if (this.drag.pointerId !== pointer.pointerId) return;
      const shouldSnap = !!this.snapSource?.();
      const dx = pointer.clientX - this.drag.x;
      const dy = pointer.clientY - this.drag.y;
      const scale = this.devicePixelRatio();
      const next = windowDragPosition(this.drag.frame, dx, dy, shouldSnap, this.dragClamp, scale);
      setGeometry(this.element, next);
      this.eventSink({
        type: "drag-move",
        gesture: {
          frame: layoutFrameOf(this.element),
          delta: { x: next.left - this.drag.frame.left, y: next.top - this.drag.frame.top },
          scale,
        },
      });
      event.preventDefault();
    });
    this.listen(this.element, "pointerup", (event) => {
      this.finishPointerDrag(event, { snap: true });
    });
    this.listen(this.element, "pointercancel", (event) => {
      this.finishPointerDrag(event, { snap: false });
    });
    this.listen(this.element, "lostpointercapture", (event) => {
      this.finishPointerDrag(event, { snap: Boolean(this.drag) });
    });
  }

  private bindDrag(source: HTMLElement | null): void {
    if (!source) return;
    this.listen(source, "pointerdown", (event) => {
      const target = event.target as Element;
      if (dragBlockedBelow(event.composedPath(), this.element)) return;
      const pointer = event;
      if (pointer.button !== 0) return;
      // A titlebar drag moves the window without becoming the focused
      // control. Preventing the pointer's focus default preserves the
      // active field/button. A title captures its own press so its native
      // click survives; other titlebar presses use the frame's drag path.
      event.preventDefault();
      const title = documentTitleFromDragTarget(target);
      const capture = title ?? this.element;
      this.titleCaptureCleanup?.();
      this.titleCaptureCleanup = null;
      if (title) {
        // A title replaced during the press may lose capture after leaving
        // the frame tree; hear that loss on the old element itself.
        const lost = (event: PointerEvent) => {
          this.finishPointerDrag(event, { snap: Boolean(this.drag) });
        };
        title.addEventListener("lostpointercapture", lost);
        this.titleCaptureCleanup = () => {
          title.removeEventListener("lostpointercapture", lost);
        };
      }
      this.pendingDrag = {
        pointerId: pointer.pointerId,
        x: pointer.clientX,
        y: pointer.clientY,
        frame: layoutFrameOf(this.element),
        title,
        capture,
      };
      // Capture immediately so a release off the frame still ends the
      // gesture. Waiting for the move threshold left pendingDrag armed.
      const capability: Partial<HTMLElement> = capture;
      capability.setPointerCapture?.(pointer.pointerId);
    });
  }

  /** Where every drag of this frame ends, pointer or remote
   *  (`windowDragEndPosition`): never the device-pixel fraction a drag step
   *  sits at. */
  private settleDrag(end: WindowDragEnd): void {
    const current = layoutFrameOf(this.element);
    const settled = windowDragEndPosition(current, end, !!this.snapSource?.(), this.dragClamp);
    if (settled.left !== current.left || settled.top !== current.top)
      setGeometry(this.element, settled);
  }

  private finishPointerDrag(pointer: PointerEvent, options: { snap: boolean }): void {
    const pending = this.pendingDrag;
    const capture = pending?.capture ?? this.drag?.capture ?? this.element;
    const wasPending = pending?.pointerId === pointer.pointerId;
    const dragging = this.drag?.pointerId === pointer.pointerId;
    if (!wasPending && !dragging) return;
    this.titleCaptureCleanup?.();
    this.titleCaptureCleanup = null;
    const title = shouldDispatchDocumentTitleClick({
      pending: wasPending,
      dragging,
      eventType: pointer.type,
    })
      ? pending?.title
      : null;
    this.pendingDrag = null;
    if (dragging) {
      this.settleDrag(options.snap ? "release" : "cancel");
      this.drag = null;
      this.element.classList.remove("dragging");
      if (options.snap) this.element.classList.add("settling");
      syncFrameTransition(this.element);
      document.documentElement.classList.remove("yore-window-dragging");
      this.element.classList.remove("snapped");
      delete this.element.dataset.snapRegion;
      if (options.snap)
        setTimeout(() => {
          this.element.classList.remove("settling");
          syncFrameTransition(this.element);
        }, WINDOW_FRAME_MOTION.settleCleanupMs);
      const frame = layoutFrameOf(this.element);
      this.eventSink({ type: "drag-end", gesture: { frame } });
      this.eventSink({ type: "geometry-settled", frame });
    }
    const capability: Partial<HTMLElement> = capture;
    if (capability.hasPointerCapture?.(pointer.pointerId))
      capture.releasePointerCapture(pointer.pointerId);
    const insideTitle =
      !!title?.isConnected && documentTitleContainsPoint(title.getBoundingClientRect(), pointer);
    if (capture !== this.element) {
      // The native click on the captured title follows this pointerup. Keep
      // it for a release inside the pill, and discard it after a drag or an
      // off-title release. A document label still needs its own double-click.
      this.suppressNativeTitleClick = !insideTitle;
      if (insideTitle && documentTitleClickDetail(this.lastTitleClick, pointer.timeStamp) > 1) {
        const label = this.titleLabel?.isConnected
          ? this.titleLabel
          : title.querySelector<HTMLElement>(".yore-title-label");
        label?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
      }
      this.lastTitleClick = insideTitle ? { timeStamp: pointer.timeStamp } : null;
      return;
    }
    this.lastTitleClick = null;
  }

  private bindResize(handle: HTMLElement): void {
    this.listen(handle, "pointerdown", (event) => {
      const pointer = event;
      const capabilities: Partial<Pick<PointerEvent, "isPrimary">> = pointer;
      if (
        pointer.button !== 0 ||
        capabilities.isPrimary === false ||
        this.resize ||
        this.drag ||
        this.disposed
      )
        return;
      const gesture = {
        pointerId: pointer.pointerId,
        x: pointer.clientX,
        y: pointer.clientY,
        frame: layoutFrameOf(this.element),
      };
      this.resize = gesture;
      const content = this.measureContentMin();
      let minWidth =
        this.options.minWidth === "content" ? content.width : (this.options.minWidth ?? 220);
      let minHeight =
        this.options.minHeight === "content" ? content.height : (this.options.minHeight ?? 60);
      let maxWidth = Number.POSITIVE_INFINITY;
      let maxHeight = Number.POSITIVE_INFINITY;
      if (this.contentSizeLimits) {
        const limited = withContentSizeLimits(
          { minWidth, minHeight, maxWidth, maxHeight, aspect: null },
          this.contentSizeLimits,
          this.resize.frame.width - (this.bodyHost?.offsetWidth ?? 0),
          this.resize.frame.height - (this.bodyHost?.offsetHeight ?? 0),
        );
        ({ minWidth, minHeight, maxWidth, maxHeight } = limited);
      }
      let aspect: { ratio: number; chromeWidth: number; chromeHeight: number } | null = null;
      if (this.options.aspectBody && !this.options.resizeY) {
        const parts = this.options.aspectBody.split("/");
        const width = Number(parts[0]);
        const height = Number(parts[1]);
        if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0)
          aspect = {
            ratio: height / width,
            chromeWidth: this.resize.frame.width - (this.bodyHost?.offsetWidth ?? 0),
            chromeHeight: this.resize.frame.height - (this.bodyHost?.offsetHeight ?? 0),
          };
      }
      this.resizeMetrics = { minWidth, minHeight, maxWidth, maxHeight, aspect };
      const stillResizing = () => this.resize === gesture && !this.disposed;
      this.eventSink({ type: "resize-start", gesture: { frame: this.resize.frame } });
      const capture: Partial<HTMLElement> = handle;
      if (stillResizing()) capture.setPointerCapture?.(pointer.pointerId);
      event.preventDefault();
    });
    this.listen(handle, "pointermove", (event) => {
      const pointer = event;
      if (!this.resize || this.resize.pointerId !== pointer.pointerId) return;
      if (pointer.pointerType === "mouse" && pointer.buttons === 0) {
        this.releaseResize();
        return;
      }
      const metrics = this.resizeMetrics;
      if (!metrics) throw new TypeError("Window resize metrics are unavailable");
      const { width, height } = windowResizeGeometry(
        this.resize.frame,
        metrics,
        pointer.clientX - this.resize.x,
        pointer.clientY - this.resize.y,
        !!this.options.resizeY,
        !!this.snapSource?.(),
      );
      setGeometry(this.element, { width, height });
      if (this.options.resizeY && this.bodyHost)
        this.bodyHost.style.height = `${String(height - (this.titlebar?.offsetHeight ?? 0))}px`;
      this.eventSink({ type: "resize-move", gesture: { frame: layoutFrameOf(this.element) } });
      event.preventDefault();
    });
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"] as const) {
      this.listen(handle, type, (event) => {
        const pointer = event;
        if (this.resize?.pointerId === pointer.pointerId) this.releaseResize();
      });
    }
  }

  releaseResize(): void {
    const resize = this.resize;
    if (!resize) return;
    this.resize = null;
    this.resizeMetrics = null;
    const failures: unknown[] = [];
    try {
      if (this.resizeHandle?.hasPointerCapture(resize.pointerId))
        this.resizeHandle.releasePointerCapture(resize.pointerId);
    } catch (error) {
      failures.push(error);
    }
    if (!this.disposed) {
      if (this.resizeSettleTimer !== null) clearTimeout(this.resizeSettleTimer);
      this.element.classList.add("settling");
      syncFrameTransition(this.element);
      this.resizeSettleTimer = setTimeout(() => {
        this.resizeSettleTimer = null;
        this.element.classList.remove("settling");
        syncFrameTransition(this.element);
      }, WINDOW_FRAME_MOTION.settleCleanupMs);
      this.element.classList.remove("snapped");
      delete this.element.dataset.snapRegion;
      try {
        this.eventSink({ type: "resize-end", gesture: { frame: layoutFrameOf(this.element) } });
      } catch (error) {
        failures.push(error);
      }
      const canPublishGeometry = () => !this.disposed && !this.resize;
      if (canPublishGeometry()) {
        try {
          this.eventSink({ type: "geometry-settled", frame: layoutFrameOf(this.element) });
        } catch (error) {
          failures.push(error);
        }
      }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, "Window resize release failed");
  }

  private measureContentMin(): { width: number; height: number } {
    const body = this.bodyHost;
    if (!body) return { width: 220, height: 60 };
    const previous = {
      bodyWidth: body.style.width,
      bodyHeight: body.style.height,
      frameWidth: this.element.style.width,
      frameHeight: this.element.style.height,
    };
    body.style.width = "min-content";
    body.style.height = "min-content";
    this.element.style.width = "min-content";
    this.element.style.height = "min-content";
    const result = { width: this.element.offsetWidth, height: this.element.offsetHeight };
    body.style.width = previous.bodyWidth;
    body.style.height = previous.bodyHeight;
    this.element.style.width = previous.frameWidth;
    this.element.style.height = previous.frameHeight;
    return result;
  }

  private sizeBody(width: number, height: number): void {
    validateWindowFrameBodySize(width, height);
    const body = this.bodyHost;
    if (!body || this.bodyAmbiguous) throw new Error("Window frame requires one attached body");
    const resize = () => {
      const frameCssSize = (axis: "width" | "height", borderBoxSize: number): number => {
        const style = getComputedStyle(this.element);
        if (style.boxSizing !== "content-box") return borderBoxSize;
        const edges =
          axis === "width"
            ? (parseFloat(style.paddingLeft) || 0) +
              (parseFloat(style.paddingRight) || 0) +
              (parseFloat(style.borderLeftWidth) || 0) +
              (parseFloat(style.borderRightWidth) || 0)
            : (parseFloat(style.paddingTop) || 0) +
              (parseFloat(style.paddingBottom) || 0) +
              (parseFloat(style.borderTopWidth) || 0) +
              (parseFloat(style.borderBottomWidth) || 0);
        return borderBoxSize - edges;
      };
      for (let pass = 0; pass < 4; pass++) {
        const style = getComputedStyle(body);
        const padX = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
        const padY = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
        const dw = width - (body.clientWidth - padX);
        const dh = height - (body.clientHeight - padY);
        if (Math.abs(dw) <= 0.500_001 && Math.abs(dh) <= 0.500_001) return;
        setGeometry(this.element, {
          width: Math.round(frameCssSize("width", this.element.offsetWidth + dw)),
          height: Math.round(frameCssSize("height", this.element.offsetHeight + dh)),
        });
      }
      const style = getComputedStyle(body);
      const padX = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
      const padY = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
      if (
        Math.abs(width - (body.clientWidth - padX)) > 0.500_001 ||
        Math.abs(height - (body.clientHeight - padY)) > 0.500_001
      )
        throw new Error("Window body size cannot be realized");
    };
    if (!this.element.classList.contains("collapsed")) {
      const widthSnapshot = {
        value: this.element.style.getPropertyValue("width"),
        priority: this.element.style.getPropertyPriority("width"),
      };
      const heightSnapshot = {
        value: this.element.style.getPropertyValue("height"),
        priority: this.element.style.getPropertyPriority("height"),
      };
      try {
        resize();
      } catch (error) {
        if (widthSnapshot.value)
          this.element.style.setProperty("width", widthSnapshot.value, widthSnapshot.priority);
        else this.element.style.removeProperty("width");
        if (heightSnapshot.value)
          this.element.style.setProperty("height", heightSnapshot.value, heightSnapshot.priority);
        else this.element.style.removeProperty("height");
        throw error;
      }
      return;
    }

    const property = (element: HTMLElement, name: string) => ({
      value: element.style.getPropertyValue(name),
      priority: element.style.getPropertyPriority(name),
    });
    const restore = (
      element: HTMLElement,
      name: string,
      snapshot: { readonly value: string; readonly priority: string },
    ) => {
      if (snapshot.value) element.style.setProperty(name, snapshot.value, snapshot.priority);
      else element.style.removeProperty(name);
    };
    const snapshot = {
      frameWidth: property(this.element, "width"),
      frameHeight: property(this.element, "height"),
      frameTransition: property(this.element, "transition"),
      bodyHeight: property(body, "height"),
      bodyTransition: property(body, "transition"),
      bodyInert: body.inert,
      collapsedExpandedHeight: this.collapsedExpandedHeight,
      collapsedFromHeight: this.element.getAttribute("data-collapsed-from-height"),
    };
    let succeeded = false;
    try {
      this.element.style.setProperty("transition", "none", "important");
      body.style.setProperty("transition", "none", "important");
      this.element.classList.remove("collapsed");
      body.inert = false;
      body.style.removeProperty("height");
      if (snapshot.collapsedExpandedHeight)
        this.element.style.height = snapshot.collapsedExpandedHeight;
      else this.element.style.removeProperty("height");
      resize();
      this.collapsedExpandedHeight = this.element.style.height;
      this.element.dataset.collapsedFromHeight = String(this.element.offsetHeight);
      succeeded = true;
    } finally {
      if (succeeded) {
        this.collapseGeneration++;
        this.collapseDispose?.();
        this.collapseDispose = null;
      }
      this.element.classList.add("collapsed");
      body.inert = true;
      restore(body, "height", succeeded ? { value: "0px", priority: "" } : snapshot.bodyHeight);
      restore(body, "transition", snapshot.bodyTransition);
      restore(this.element, "height", snapshot.frameHeight);
      restore(this.element, "transition", snapshot.frameTransition);
      if (!succeeded) {
        restore(this.element, "width", snapshot.frameWidth);
        body.inert = snapshot.bodyInert;
        this.collapsedExpandedHeight = snapshot.collapsedExpandedHeight;
        if (snapshot.collapsedFromHeight === null)
          this.element.removeAttribute("data-collapsed-from-height");
        else this.element.setAttribute("data-collapsed-from-height", snapshot.collapsedFromHeight);
      }
    }
  }

  /** Right-clicks anywhere on the frame, reported as values: where, whether
   *  they landed on the titlebar itself (its title included, not a caption
   *  button), and whether on a document's title icon — shared window policy
   *  decides what that offers. */
  private onContextMenu(handler: WindowFrameContextHandler): () => void {
    const listener = (nativeEvent: Event) => {
      const event = nativeEvent as MouseEvent;
      const target = event.target instanceof Element ? event.target : null;
      const titlebar =
        !!this.titlebar &&
        !!target &&
        this.titlebar.contains(target) &&
        !target.closest(WINDOW_CONTROL_HOST_SELECTOR);
      const titleIcon = titlebar && !!target.closest("[data-window-title-icon]");
      const response = handler({ x: event.clientX, y: event.clientY, titlebar, titleIcon });
      if (response?.type === "consume") {
        event.preventDefault();
        event.stopPropagation();
      } else if (response?.type === "prevent-default") event.preventDefault();
    };
    this.element.addEventListener("contextmenu", listener);
    return () => {
      this.element.removeEventListener("contextmenu", listener);
    };
  }

  private listen<T extends keyof HTMLElementEventMap>(
    target: HTMLElement,
    type: T,
    listener: (event: HTMLElementEventMap[T]) => void,
    capture = false,
  ): void {
    target.addEventListener(type, listener as EventListener, capture);
    this.listeners.push(() => {
      target.removeEventListener(type, listener as EventListener, capture);
    });
  }

  command(command: WindowFrameCommand): WindowFrameCommandResult {
    switch (command.type) {
      case "configure":
        setIdentity(this.element, command.identity);
        return { type: "none" };
      case "set-appearance":
        setAppearance(this.element, command.appearance);
        this.paintBodyEdge();
        if (
          command.appearance.clientDecorated !== undefined ||
          command.appearance.mobileClusterSeparator !== undefined
        )
          this.onChromeChange?.();
        return { type: "none" };
      case "set-owner":
        // Window.owner already published ownership to shared desktop policy.
        // This attachment only accepts the closed frame command.
        return { type: "none" };
      case "detach":
        return { type: "none" };
      case "set-carried":
        // The frame's own drag uses the same two classes (see drag-end).
        this.element.classList.toggle("dragging", command.phase === "carried");
        this.element.classList.toggle("settling", command.phase === "settling");
        syncFrameTransition(this.element);
        return { type: "none" };
      case "begin-drag":
        throw new Error("A page's window is dragged by its own titlebar");
      case "set-geometry": {
        const geometry = normalizeDomGeometry(this.element, command.geometry);
        this.cancelMotion();
        if (this.element.classList.contains("collapsed") && "height" in geometry) {
          this.collapsedExpandedHeight = cssLength(geometry.height);
          const { height: _height, ...rest } = geometry;
          setGeometry(this.element, rest);
        } else {
          setGeometry(this.element, geometry);
        }
        return { type: "none" };
      }
      case "move-to":
        return {
          type: "completion",
          completion: this.moveTo(command.left, command.top, command.durationMs),
        };
      case "read-frame":
        return { type: "frame", frame: layoutFrameOf(this.element) };
      case "read-authored-geometry": {
        const geometry = authoredGeometry(windowHostOf(this.element) ?? this.element);
        return {
          type: "authored-geometry",
          geometry: this.element.classList.contains("collapsed")
            ? { ...geometry, height: authoredLength(this.collapsedExpandedHeight ?? "") }
            : geometry,
        };
      }
      case "on-context-menu":
        return {
          type: "dispose",
          dispose: this.onContextMenu(command.handler),
        };
      case "set-title":
        this.element.setAttribute("label", command.title ?? "");
        if (this.titleLabel) setLeadingLabel(this.titleLabel, command.title ?? "");
        return { type: "none" };
      case "set-body-size": {
        this.sizeBody(command.width, command.height);
        return { type: "none" };
      }
      case "activate":
        this.eventSink({ type: "intent", intent: { type: "activate" } });
        return { type: "none" };
      case "set-pacer":
        if (command.pacer) throw new Error("The DOM renderer does not pace a window's resize");
        return { type: "none" };
      case "set-drag-clamp":
        this.dragClamp = command.clamp;
        return { type: "none" };
      case "set-snap-to-grid":
        this.snapSource = command.source;
        return { type: "none" };
    }
  }

  applyAuthoredLayout(write: () => void, heightChanged: boolean): void {
    if (!heightChanged || !this.element.classList.contains("collapsed")) {
      write();
      return;
    }
    const collapsedHeight = this.element.style.height;
    write();
    this.collapsedExpandedHeight = this.element.style.height;
    this.element.style.height = collapsedHeight;
  }

  acceptsProjectionRevision(revision: number): boolean {
    return !this.disposed && this.frameProjectionAcceptedRevision === revision;
  }

  prepareProjection(
    input: WindowFrameProjectionInput,
    attachmentIsCurrent: () => boolean,
  ): PreparedWindowFrameProjection {
    if (
      !Number.isSafeInteger(input.revision) ||
      input.revision <= this.frameProjectionIssuedRevision ||
      input.expectedAcceptedRevision !== this.frameProjectionAcceptedRevision
    )
      throw new Error("DOM Window frame projection revision is stale");
    const body = this.bodyHost;
    if (!body) throw new Error("DOM Window frame projection requires a realized body");
    const previousRevision = this.frameProjectionAcceptedRevision;
    const previousState = this.frameProjectionAcceptedState;
    const capturedBody = body;
    const capturedFrame = windowHostOf(this.element) ?? this.element;
    const capturedTitlebar = this.titlebar;
    const capturedResize = this.resizeHandle;
    const token = {};
    this.frameProjectionIssuedRevision = input.revision;
    this.frameProjectionToken = token;
    const snapshot = {
      className: this.element.className,
      closed: this.element.getAttribute("data-closed"),
      attention: this.element.getAttribute("attention"),
      noTaskButton: this.element.getAttribute("no-task-button"),
      sticky: this.element.getAttribute("sticky"),
      unsaved: this.element.getAttribute("data-dirty"),
      frameInputExcluded: windowHandle(this.element).frameInputExcluded(),
      bodyInert: body.inert,
      rootStyle: this.element.getAttribute("style"),
      frameStyle: capturedFrame.getAttribute("style"),
      frameBacking:
        capturedFrame instanceof HTMLCanvasElement
          ? { width: capturedFrame.width, height: capturedFrame.height }
          : null,
      bodyStyle: body.getAttribute("style"),
      collapsedFromHeight: this.element.getAttribute("data-collapsed-from-height"),
      collapsedExpandedHeight: this.collapsedExpandedHeight,
    };
    let committed = false;
    let rolledBack = false;
    const valid = (acceptedRevision: number) =>
      !this.disposed &&
      attachmentIsCurrent() &&
      this.bodyHost === capturedBody &&
      (windowHostOf(this.element) ?? this.element) === capturedFrame &&
      this.titlebar === capturedTitlebar &&
      this.resizeHandle === capturedResize &&
      this.frameProjectionToken === token &&
      this.frameProjectionIssuedRevision === input.revision &&
      this.frameProjectionAcceptedRevision === acceptedRevision;
    const validate = (acceptedRevision: number): void => {
      if (!valid(acceptedRevision))
        throw new Error("DOM Window frame projection lifetime is stale");
    };
    const restoreAttribute = (name: string, value: string | null): void => {
      if (value === null) this.element.removeAttribute(name);
      else this.element.setAttribute(name, value);
    };
    return {
      commit: () => {
        if (committed || rolledBack) throw new Error("DOM Window frame projection is settled");
        validate(previousRevision);
        const { state } = input;
        this.element.classList.toggle("visible", state.visible);
        this.element.classList.toggle("minimized", state.minimized);
        this.element.classList.toggle("active", state.active);
        this.element.classList.toggle("maximized", state.maximized);
        this.element.classList.toggle("yore-ws-hidden", state.offDesktop);
        syncWindowDisplay(this.element);
        this.element.toggleAttribute("attention", state.attention);
        this.element.toggleAttribute("sticky", state.pinned);
        this.element.toggleAttribute("no-task-button", state.taskButtonHidden || state.pinned);
        if (state.unsaved) this.element.setAttribute("data-dirty", "1");
        else this.element.removeAttribute("data-dirty");
        // The chrome's look follows the state just written (the titlebar of
        // an inactive paper window hides, an unsaved close turns red).
        this.chromeState = state;
        this.paintPresence(state);
        this.paintResponsiveness(state.notResponding);
        this.onChromeChange?.();
        this.paintBodyEdge();
        // Hiding a focused native title descendant may synchronously dispatch
        // focus observations. Continue only while this exact projection owns
        // the bound chrome and accepted renderer revision.
        validate(previousRevision);
        // Stacking is authored geometry. The window manager assigns a unique
        // z-index on raise; rewriting the band floor here put every regular
        // window back at 100, so focus no longer painted or hit-tested in front.
        if (state.closed) this.element.dataset.closed = "1";
        else delete this.element.dataset.closed;
        this.setCollapsed(state.collapsed);
        validate(previousRevision);
        // Focus exclusion is the final native write. Earlier collapse geometry
        // reads force layout and can otherwise flush the browser's pending
        // inert blur while this projection still holds the prior revision.
        windowHandle(this.element).setFrameInputExcluded(
          !state.visible || state.minimized || state.closed || state.offDesktop,
        );
        validate(previousRevision);
        this.frameProjectionAcceptedRevision = input.revision;
        this.frameProjectionAcceptedState = state;
        committed = true;
      },
      rollback: () => {
        if (rolledBack) return;
        if (!valid(committed ? input.revision : previousRevision)) return;
        this.collapseGeneration++;
        this.collapseDispose?.();
        this.collapseDispose = null;
        this.element.className = snapshot.className;
        restoreAttribute("data-closed", snapshot.closed);
        restoreAttribute("attention", snapshot.attention);
        restoreAttribute("no-task-button", snapshot.noTaskButton);
        restoreAttribute("sticky", snapshot.sticky);
        restoreAttribute("data-dirty", snapshot.unsaved);
        if (snapshot.rootStyle === null) this.element.removeAttribute("style");
        else this.element.setAttribute("style", snapshot.rootStyle);
        if (capturedFrame !== this.element) {
          if (snapshot.frameStyle === null) capturedFrame.removeAttribute("style");
          else capturedFrame.setAttribute("style", snapshot.frameStyle);
          if (capturedFrame instanceof HTMLCanvasElement && snapshot.frameBacking) {
            if (capturedFrame.width !== snapshot.frameBacking.width)
              capturedFrame.width = snapshot.frameBacking.width;
            if (capturedFrame.height !== snapshot.frameBacking.height)
              capturedFrame.height = snapshot.frameBacking.height;
            (capturedFrame as { requestPaint?: () => void }).requestPaint?.();
            const screen = document.getElementById("yore-screen");
            if (screen instanceof HTMLCanvasElement && screen !== capturedFrame)
              (screen as { requestPaint?: () => void }).requestPaint?.();
          }
        }
        if (snapshot.bodyStyle === null) body.removeAttribute("style");
        else body.setAttribute("style", snapshot.bodyStyle);
        restoreAttribute("data-collapsed-from-height", snapshot.collapsedFromHeight);
        this.collapsedExpandedHeight = snapshot.collapsedExpandedHeight;
        windowHandle(this.element).setFrameInputExcluded(snapshot.frameInputExcluded);
        body.inert = snapshot.bodyInert;
        if (previousState) {
          body.style.removeProperty("transition");
          this.element.style.removeProperty("transition");
          if (previousState.collapsed) body.style.height = "0px";
          else body.style.removeProperty("height");
        }
        this.frameProjectionAcceptedRevision = previousRevision;
        this.frameProjectionAcceptedState = previousState;
        this.chromeState = previousState;
        this.paintPresence(previousState ?? { visible: false, active: undefined });
        this.paintResponsiveness(previousState?.notResponding ?? false);
        this.onChromeChange?.();
        this.paintBodyEdge();
        rolledBack = true;
      },
      publish: () => {
        if (!committed || rolledBack || !valid(input.revision)) return;
      },
    };
  }

  private setCollapsed(collapsed: boolean): void {
    const body = this.bodyHost;
    if (!body) return;
    const wasCollapsed = this.element.classList.contains("collapsed");
    if (collapsed === wasCollapsed) {
      body.inert = collapsed;
      return;
    }
    this.collapseDispose?.();
    this.collapseDispose = null;
    const generation = ++this.collapseGeneration;
    const titlebarHeight = this.titlebar?.getBoundingClientRect().height ?? 0;
    const borders = this.element.offsetHeight - this.element.clientHeight;
    const collapsedHeight = titlebarHeight + borders;
    const frame = windowHostOf(this.element) ?? this.element;
    const authoredFrameHeight = authoredGeometry(frame).height;
    const hadHeight = authoredFrameHeight !== null;
    const startHeightTransition = () => {
      // Height lives on the HOST when wrapped. A transition on the window
      // child never moves the composite box — collapse then snaps the
      // backing store to the titlebar on the first setFrame.
      frame.style.transition = `height ${String(WINDOW_FRAME_MOTION.collapseMs)}ms ease`;
      if (frame !== this.element)
        this.element.style.transition = `height ${String(WINDOW_FRAME_MOTION.collapseMs)}ms ease`;
      void frame.offsetHeight;
      void this.element.offsetHeight;
    };
    const clearHeightTransition = () => {
      if (frame !== this.element) frame.style.removeProperty("transition");
      syncFrameTransition(this.element);
    };
    if (wasCollapsed) {
      this.element.classList.remove("collapsed");
      body.inert = false;
      const stored = parseFloat(this.element.dataset.collapsedFromHeight ?? "");
      const expandedHeight = this.collapsedExpandedHeight;
      const authoredHeight = authoredLength(expandedHeight ?? "");
      const containing = frame.offsetParent ?? frame.parentElement;
      const resolvedHeight = resolveWindowFrameLength(
        authoredHeight,
        containing?.clientHeight ?? 0,
      );
      const target =
        typeof resolvedHeight === "number"
          ? Math.max(0, resolvedHeight - collapsedHeight)
          : stored
            ? Math.max(0, stored - collapsedHeight)
            : body.scrollHeight;
      body.style.height = "0px";
      void body.offsetHeight;
      body.style.transition = `height ${String(WINDOW_FRAME_MOTION.collapseMs)}ms ease`;
      body.style.height = `${String(target)}px`;
      if (expandedHeight !== null) {
        startHeightTransition();
        setGeometry(this.element, {
          height: authoredHeight,
        });
        delete this.element.dataset.collapsedFromHeight;
      }
      this.collapsedExpandedHeight = null;
      let dispose: () => void = () => {};
      const finish = () => {
        if (this.collapseGeneration !== generation || this.element.classList.contains("collapsed"))
          return;
        body.style.removeProperty("height");
        body.style.removeProperty("transition");
        dispose();
        this.collapseDispose = null;
        clearHeightTransition();
      };
      const onEnd = (event: TransitionEvent) => {
        if (event.target !== body || event.propertyName !== "height") return;
        finish();
      };
      body.addEventListener("transitionend", onEnd);
      const fallback = window.setTimeout(finish, WINDOW_FRAME_MOTION.collapseCleanupMs);
      dispose = () => {
        body.removeEventListener("transitionend", onEnd);
        window.clearTimeout(fallback);
      };
      this.collapseDispose = dispose;
      return;
    }
    const fullHeight = this.element.offsetHeight;
    const oldHeight = body.offsetHeight;
    body.style.height = `${String(oldHeight)}px`;
    void body.offsetHeight;
    this.element.classList.add("collapsed");
    body.inert = true;
    body.style.transition = `height ${String(WINDOW_FRAME_MOTION.collapseMs)}ms ease`;
    body.style.height = "0px";
    if (hadHeight) {
      this.collapsedExpandedHeight = cssLength(authoredFrameHeight);
      this.element.dataset.collapsedFromHeight = String(fullHeight);
      startHeightTransition();
      setGeometry(this.element, { height: collapsedHeight });
    }
    let dispose: () => void = () => {};
    const finish = () => {
      if (this.collapseGeneration !== generation || !this.element.classList.contains("collapsed"))
        return;
      body.style.removeProperty("transition");
      dispose();
      this.collapseDispose = null;
      clearHeightTransition();
    };
    const onEnd = (event: TransitionEvent) => {
      if (event.target !== body || event.propertyName !== "height") return;
      finish();
    };
    body.addEventListener("transitionend", onEnd);
    const fallback = window.setTimeout(finish, WINDOW_FRAME_MOTION.collapseCleanupMs);
    dispose = () => {
      body.removeEventListener("transitionend", onEnd);
      window.clearTimeout(fallback);
    };
    this.collapseDispose = dispose;
  }

  private moveTo(left: number, top: number, durationMs: number): Promise<void> {
    const duration = Math.max(0, Number.isFinite(durationMs) ? durationMs : 0);
    if (duration === 0) {
      this.cancelMotion();
      setGeometry(this.element, { left, top });
      return Promise.resolve();
    }
    this.cancelMotion();
    const generation = ++this.motionGeneration;
    // Hosted windows write geometry to their canvas, so the transition must
    // live on that same frame box rather than the window inside it.
    const frame = windowHostOf(this.element) ?? this.element;
    const previous = frame.style.getPropertyValue("transition");
    this.motionPreviousTransition = previous;
    const easing = `cubic-bezier(${WINDOW_MOVE_CURVE.join(", ")})`;
    frame.style.setProperty(
      "transition",
      `left ${String(duration)}ms ${easing}, top ${String(duration)}ms ${easing}`,
    );
    requestAnimationFrame(() => {
      if (this.motionGeneration === generation) setGeometry(this.element, { left, top });
    });
    return new Promise((resolve) => {
      setTimeout(() => {
        if (this.motionGeneration !== generation) {
          resolve();
          return;
        }
        frame.style.setProperty("transition", previous);
        this.motionPreviousTransition = null;
        resolve();
      }, duration + 30);
    });
  }

  private cancelMotion(): void {
    this.motionGeneration++;
    if (this.motionPreviousTransition !== null) {
      const frame = windowHostOf(this.element) ?? this.element;
      frame.style.setProperty("transition", this.motionPreviousTransition);
      this.motionPreviousTransition = null;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.presenceAnimation?.cancel();
    this.presenceAnimation = null;
    this.releaseResize();
    if (this.resizeSettleTimer !== null) clearTimeout(this.resizeSettleTimer);
    this.resizeSettleTimer = null;
    this.frameProjectionToken = null;
    this.cancelMotion();
    this.pendingDrag = null;
    this.drag = null;
    this.titleCaptureCleanup?.();
    this.titleCaptureCleanup = null;
    document.documentElement.classList.remove("yore-window-dragging");
    this.collapseGeneration++;
    this.collapseDispose?.();
    this.collapseDispose = null;
    for (const dispose of this.partListeners.splice(0)) dispose();
    for (const dispose of this.listeners.splice(0)) dispose();
  }
}
