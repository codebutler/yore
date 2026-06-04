// The `Window` widget — the pc-ui v2 inert-spec window chrome. HOST REALM: the
// window's INTERACTION (drag/resize/min/max/close, modal scrim, window-manager
// registration) genuinely needs the realized node, but the widget still returns
// an INERT ElementSpec — the renderer's realize() remains the sole
// DOM-creation seam. The node is handed back to the host-side wiring through
// the `_mount` host-callback attr (see primitives-impl.ts); no DOM node ever
// crosses into the app compartment.
//
// SCOPE: identity/geometry/caching/chrome-opts/keyboard prop surface,
// titlebar render, drag (titlebar / dragAnywhere), resize (+resizeY-only),
// minimize/maximize/close, the no* flags, utility/sticky/alwaysOnTop/modal/
// sheet, lifecycle hooks (onClose/onBeforeClose/onFileDrop/onActivate/
// onDeactivate/onScrimDismiss), captureKeyboard wiring, and cluster/dock
// wiring: a CLUSTERED window (props.group set) renders its frame with tag
// `cb-window` (so the carried window-clusters.js selectors find it) and its
// host-side wiring stamps the carried attribute shape via the clusters adapter
// + cascades close through the cluster.
//
// The flag→attr/style RESOLUTION is a pure function (`resolveWindowChrome`) so
// it is bun-testable without a DOM; the DOM-coupled wiring (`wireWindow`) is
// exercised in Playwright.
import { Box, Text } from "/js/ui/primitives.ts";
import { Icon } from "/js/ui/widgets/icon.tsx";
import { resolveIconUrl } from "/js/ui/recipes/icon.ts";
import { setMountHook } from "/js/platform/dom/renderer/host-hooks.ts";
// Reuse the realize seam's event projection so the document-title click handlers
// hand the app the SAME sanitized event shape every other handler gets — never a
// live DOM event (which would leak el.ownerDocument into the compartment).
import { safeInvoke } from "/js/platform/dom/renderer/primitives-impl.ts";
import { projectEvent } from "/js/platform/dom/projection/event.ts";
// The shared host Solid instance — the SAME runtime the app's createSignal/
// createEffect resolve to (pc-ui re-exports it from here). Used for the reactive
// `dirty` flag: a host effect toggles [data-dirty] when the app's dirty accessor
// changes, exactly as a function-child becomes a reactive slot.
import { createEffect } from "solid";
import type { ElementSpec, StyleObject, WidgetTree } from "/js/ui/types.ts";
import {
  registerWindow,
  unregisterWindow,
  activate,
  minimizeWindow,
  toggleMaximize,
  pushModal,
  popModal,
  installDragHandlers,
  reflowCluster,
  type WindowEntry,
} from "/js/runtime/chrome-host/window-manager/index.ts";
import { removeWindowHandler } from "/js/runtime/capabilities/keyboard.ts";
import {
  isClustered,
  applyClusterAttrs,
  closeCascade,
} from "/js/runtime/chrome-host/window-manager/clusters.ts";

// ── Public prop surface (spec §"Window chrome") ──────────────────────────────
export interface WindowRef {
  // The stable instanceKey of the parent window a sheet attaches to.
  instanceKey: string;
}

// Document-window titlebar config (file-backed editors: Text, Page, Sheet,
// Paint). When set, the titlebar trades its uppercase title chip for a
// file-icon | filename | chevron row that doubles as the document-menu click
// target — matching v1's .cb-title-icon / .cb-title-label / .cb-title-chevron.
// The filename is the window `label` (which, in document mode, may be a reactive
// accessor so a followById rename retitles live) and is NOT uppercased (it's a
// user-controlled name, not OS chrome).
export interface WindowDocumentChrome {
  // Leading file glyph — an icon name resolved via recipes/icon.ts (e.g.
  // "file", "file-text"). Drawn 12×12 in currentColor, like v1's .cb-title-icon.
  fileIcon: string;
}

export interface WindowProps {
  // Identity
  title: string;
  // The window's icon — an icon name resolvable by recipes/icon.ts (e.g.
  // "px-calculator" or a bare "calculator"). Forwarded to the WM entry so the
  // taskbar can draw it beside the task-button label. Defaults to the app id
  // (title) when omitted; boot/launchApp can pass the manifest icon.
  icon?: string;
  // The titlebar label. A plain string for ordinary windows (uppercased into the
  // OS-9 chip). For document windows it MAY be an accessor (`() => string`) so the
  // renderer wires it as a reactive slot — a followById rename updates the
  // filename in place without remounting the window.
  label?: string | (() => string);
  labelSuffix?: string;
  group?: string;
  groupLead?: boolean;

  // Geometry
  width: number;
  height: number;
  minWidth?: number;
  minHeight?: number;
  center?: boolean;
  persistPosition?: boolean | string;

  // Caching
  singleton?: boolean;
  instanceKey?: string | number;

  // Chrome opts
  modal?: boolean;
  sheet?: WindowRef;
  utility?: boolean;
  sticky?: boolean;
  alwaysOnTop?: boolean;
  noClose?: boolean;
  noMinimize?: boolean;
  noMaximize?: boolean;
  // Suppress the titlebar roll-up/collapse affordance (dialogs, Butler — a modal
  // shouldn't roll up). Parallel to noMinimize/noMaximize.
  noCollapse?: boolean;
  noTitlebar?: boolean;
  noResize?: boolean;
  resizeY?: boolean;
  dragAnywhere?: boolean;
  noActivate?: boolean;
  noTaskButton?: boolean;
  trayId?: string;
  minimized?: boolean;
  minId?: string;

  // Cluster + dock (forwarded to the WM entry)
  dockTo?: string;
  dockSide?: "top" | "bottom" | "left" | "right";
  dockAlign?: "start" | "center" | "end";
  userClosed?: boolean;

  // Document window
  document?: WindowDocumentChrome;
  // Fired on a SINGLE click of the document title, after a 250ms defer so a
  // double-click (inline rename) can pre-empt it — matching v1's app-mount
  // disambiguation. Document apps open their document menu here. Ignored unless
  // `document` is set.
  onTitleClick?: (e: MouseEvent) => void;
  // Fired IMMEDIATELY on a double-click of the title label; cancels the pending
  // single-click timer so the menu never opens. Document apps begin inline rename
  // here. Ignored unless `document` is set.
  onTitleDoubleClick?: (e: MouseEvent) => void;
  // Unsaved-changes flag → a [data-dirty] attr on the frame → red close-button
  // tint (v1 parity, css/cb-window.css `cb-window[data-dirty] cb-close`). Pass an
  // accessor so the tint tracks edits reactively without remounting the window.
  dirty?: boolean | (() => boolean);

  // Lifecycle
  onClose?: () => void;
  onBeforeClose?: () => boolean | Promise<boolean>;
  onFileDrop?: (files: Array<{ path: string; name: string; blob: Blob }>) => void;
  onActivate?: () => void;
  onDeactivate?: () => void;
  // Called with NO ARGS when the user mousedowns directly on the modal scrim.
  // Desktop modals only (modal: true, no sheet parent). Matches v1 dialog-host.js
  // backdrop-click dismiss. The MouseEvent is intentionally not forwarded.
  onScrimDismiss?: () => void;

  // Keyboard
  captureKeyboard?: boolean;

  // Body inset. Defaults to 8px (6px for utility windows). Set 0 for a full-bleed
  // body — editors (Text/Page) + content views whose own chrome (statusbar,
  // toolbar) should span edge-to-edge, matching v1's padding-less app bodies.
  bodyPadding?: number | string;

  style?: StyleObject;
  class?: string;
  children?: WidgetTree;
}

// Default window size if a caller forgets width/height (spec UI-primitives rule
// — warn + fall back to 600×420, matching v1 mountWindow).
const DEFAULT_W = 600;
const DEFAULT_H = 420;
// Standard titlebar height; utility windows compact it (spec §chrome opts).
const TITLEBAR_H = 20;
const TITLEBAR_H_UTILITY = 14;

// ── Pure chrome resolution (bun-tested) ──────────────────────────────────────
// Resolves the prop flags into the concrete render decisions: titlebar
// presence/height, which chrome buttons exist, resize-handle presence + axis,
// the frame attributes (data-* markers the wiring keys off), the geometry style,
// and the persistence key. Reads no DOM and no `--cb-*` vars (those resolve at
// render via CSS); it only computes structure + the numeric fallbacks the
// layout needs up front.
//
// PURE: the instanceKey is passed IN (not derived here), so this function is
// genuinely referentially transparent — calling it twice with the same args
// yields the same result. Key derivation (which has a fresh-id side effect for
// non-singleton windows) lives in `deriveInstanceKey`, called once by Window().
export interface ResolvedChrome {
  instanceKey: string;
  titlebar: boolean;
  titlebarHeight: number;
  showClose: boolean;
  showMinimize: boolean;
  showMaximize: boolean;
  showCollapse: boolean;
  resize: boolean;
  // "both" | "y" — y is the resizeY-only (vertical) handle.
  resizeAxis: "both" | "y";
  dragAnywhere: boolean;
  utility: boolean;
  sticky: boolean;
  alwaysOnTop: boolean;
  modal: boolean;
  // Whether this window earns a taskbar task button (normal titled window, not
  // utility/modal/noTaskButton, not a non-lead cluster subordinate).
  taskbarEligible: boolean;
  // The taskbar task-button icon — the explicit `icon` prop when provided,
  // undefined when omitted. An icon name resolved by recipes/icon.ts. Carried to
  // the WM entry; the taskbar resolves the final glyph via iconForWindow(), which
  // falls back to the app-registry icon matched by title (never a bare title
  // string that has no matching SVG asset).
  icon?: string;
  width: number;
  height: number;
  minWidth: number;
  minHeight: number;
  center: boolean;
  // localStorage suffix for persisted geometry, or null if not persisting.
  persistKey: string | null;
  // The label rendered in the titlebar (label ?? title, + labelSuffix). For the
  // standard (uppercase) chip only; document mode reads props.label directly so a
  // reactive accessor stays a live binding rather than being flattened to a string.
  displayLabel: string;
  // Document-window mode: render the file-icon | filename | chevron row (a click
  // target for the document menu) instead of the uppercase title chip.
  documentTitle: boolean;
  // The leading file glyph name when documentTitle is set, else null.
  fileIcon: string | null;
  // Frame className (stable hooks for tests/e2e; merged with call-site class).
  className: string;
  // Frame attributes (data-* / aria) the realized root carries.
  attrs: Record<string, string>;
}

// Derive the stable instanceKey for a window. NOT pure: the non-singleton arm
// allocates a fresh module-global id (so each launch is its own window), so this
// must be called EXACTLY ONCE per Window() — never speculatively for inspection,
// or it burns an id and desyncs the key the WM uses from the key a caller saw.
export function deriveInstanceKey(props: WindowProps): string {
  // explicit wins; singleton apps key by title; otherwise a fresh unique key.
  if (props.instanceKey != null) return String(props.instanceKey);
  if (props.singleton) return `singleton:${props.title}`;
  return `win:${props.title}:${freshId()}`;
}

export function resolveWindowChrome(props: WindowProps, instanceKey: string): ResolvedChrome {
  const width = props.width || DEFAULT_W;
  const height = props.height || DEFAULT_H;
  const utility = props.utility === true;
  const titlebar = props.noTitlebar !== true;

  const persistKey =
    props.persistPosition === true
      ? props.title
      : typeof props.persistPosition === "string"
        ? props.persistPosition
        : null;

  // A callable label (document mode) can't be flattened to a string here without
  // losing its reactive binding — fall back to the title for the chip path; doc
  // mode reads props.label directly in renderTitlebar.
  const labelStr = typeof props.label === "string" ? props.label : undefined;
  const displayLabel = (labelStr ?? props.title) + (props.labelSuffix ?? "");

  const attrs: Record<string, string> = {
    "data-wm-key": instanceKey,
    "data-app": props.title,
  };
  if (utility) attrs["data-utility"] = "";
  if (props.sticky) attrs["data-sticky"] = "";
  if (props.alwaysOnTop) attrs["data-always-on-top"] = "";
  if (props.group) attrs["data-group"] = props.group;
  if (props.groupLead) attrs["data-group-lead"] = "";
  if (props.modal) attrs["data-modal"] = "";

  return {
    instanceKey,
    titlebar,
    titlebarHeight: utility ? TITLEBAR_H_UTILITY : TITLEBAR_H,
    // Cluster subordinates (group, non-lead) drop close/min/max — matches v1.
    showClose: titlebar && props.noClose !== true && !isSubordinate(props),
    showMinimize: titlebar && props.noMinimize !== true && !isSubordinate(props),
    showMaximize: titlebar && props.noMaximize !== true && !isSubordinate(props),
    showCollapse: titlebar && props.noCollapse !== true,
    resize: props.noResize !== true,
    resizeAxis: props.resizeY === true ? "y" : "both",
    dragAnywhere: props.dragAnywhere === true,
    utility,
    sticky: props.sticky === true,
    alwaysOnTop: props.alwaysOnTop === true,
    modal: props.modal === true || props.sheet != null,
    taskbarEligible:
      titlebar &&
      !utility &&
      props.modal !== true &&
      props.sheet == null &&
      props.noTaskButton !== true &&
      !isSubordinate(props),
    // Only carry the explicit icon prop; omit the fallback so the taskbar's
    // iconForWindow() uses the app-registry lookup (appForTitle → registry icon)
    // instead of a bare title string that has no matching SVG asset.
    icon: props.icon,
    width,
    height,
    minWidth: props.minWidth ?? 120,
    minHeight: props.minHeight ?? (utility ? 40 : 80),
    center: props.center === true,
    persistKey,
    displayLabel,
    documentTitle: props.document != null,
    fileIcon: props.document?.fileIcon ?? null,
    className: classNameFor(props),
    attrs,
  };
}

// The frame className is JUST the call-site class. Window STATE
// (utility/sticky/modal/group) lives in `data-*` attrs (resolveWindowChrome →
// attrs), not styling classes — the v2 model paints via emotion and queries via
// data-attrs, so there are no `.cb-window-*` modifier classes. (Clustered frames
// additionally realize as the `cb-window` TAG for the carried clusters.ts
// selectors — a tag, not a class; see Window().)
function classNameFor(props: WindowProps): string {
  return props.class ?? "";
}

function isSubordinate(props: WindowProps): boolean {
  return props.group != null && props.groupLead !== true;
}

let _idCounter = 0;
function freshId(): string {
  _idCounter += 1;
  return String(_idCounter);
}

// ── Frame style ──────────────────────────────────────────────────────────────
// All chrome colors come from the `--cb-*` custom properties, which inherit
// through the shadow boundary from :root and are overridable per-app by
// AppRoot. We provide fallbacks via var(--cb-x, <token-default>) so a window
// renders correctly with no AppRoot override.
// Collapse/shade easing (v1 css/cb-window.css `.settling` block).
const SETTLE_EASE = "cubic-bezier(0.2, 0.85, 0.3, 1)";
const SETTLE_DUR = "0.16s";

function frameStyle(c: ResolvedChrome, callSite?: StyleObject): StyleObject {
  return {
    position: "absolute",
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    width: `${c.width}px`,
    height: `${c.height}px`,
    minWidth: `${c.minWidth}px`,
    minHeight: `${c.minHeight}px`,
    background: "var(--cb-body-bg, var(--bg-window))",
    // Window appears from opacity 0 on launch (v1 cb-window: opacity:0; JS adds
    // .fade-in.visible → opacity:1). The initial opacity is set to 0 on the
    // realized element in wireWindow; after the first rAF the frame is forced
    // to opacity:1 through the transition so it fades in smoothly.
    transition: "opacity 0.5s ease",
    // v1 cb-window chrome (css/cb-window.css): 1px accent/0.55 border, NO
    // rounding, a hard 2px offset shadow in accent/0.2. (v1 zeroes the bottom
    // border and redraws it as a cb-body::after pseudo-line so it collapses with
    // the shade animation; the rendered result is the SAME 1px bottom line, so a
    // plain 4-side border is pixel-identical at rest.)
    border: "var(--cb-body-border, 1px solid rgb(var(--c-accent) / 0.55))",
    borderRadius: "var(--cb-window-border-radius, 0)",
    boxShadow: "var(--cb-window-shadow, 2px 2px 0 rgb(var(--c-accent) / 0.2))",
    color: "rgb(var(--c-fg))",
    overflow: "hidden",
    // ── Active vs inactive chrome (v1 css/cb-window.css:72-89) ───────────────
    // The WM stamps `data-active` on the focused window/group's frame (and
    // clears it on the deactivated one — see window-manager setActiveAttr), so
    // every inactive window reactively dims here as focus moves. v1 values:
    //   - the window dims to opacity 0.92
    //   - the titlebar pinstripe gradient blanks to `background: none`
    //   - the title chip bg blanks
    //   - inner buttons go `pointer-events: none` (an activation click on a
    //     background window must NOT flash its button press — the frame itself
    //     stays clickable so pointerdown still activates).
    // Keyed off the FRAME via `&:not([data-active])`, with descendant selectors
    // for the titlebar / title chip / buttons so this whole concern lives in one
    // place (mirrors the [data-dirty] close-tint pattern in chromeGlyph).
    "&:not([data-active])": { opacity: 0.92 },
    "&:not([data-active]) [data-titlebar]": { background: "none" },
    // Standard title chip carries its bg on [data-title-label]; the document
    // title carries it on the [data-document-title] row — blank both.
    "&:not([data-active]) [data-title-label]": { background: "none" },
    "&:not([data-active]) [data-document-title]": { background: "none" },
    "&:not([data-active]) :is(button, [role=\"button\"])": { pointerEvents: "none" },
    ...callSite,
  };
}

function titlebarStyle(c: ResolvedChrome): StyleObject {
  return {
    position: "relative",
    flex: "0 0 auto",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    // v1 chrome runs under a global `* { box-sizing: border-box }`, so the
    // titlebar's `height: 20px` INCLUDES its 1px border-bottom (20px total box;
    // 19px of pinstripe + the 1px line). v2 has no such global reset, so without
    // an explicit border-box the content-box default makes the bar 21px tall —
    // 1px too tall, which pushes the bottom border down a row AND shifts the
    // 0deg pinstripe gradient's phase (it's measured from the box's bottom edge),
    // landing the hatch on the opposite scanlines from v1. Pinning border-box
    // restores both the height and the stripe phase to pixel parity.
    boxSizing: "border-box",
    height: `var(--cb-titlebar-height, ${c.titlebarHeight}px)`,
    padding: "var(--cb-titlebar-padding, 0 6px)",
    // v1 pinstripe: a 1px-on/1px-off horizontal hatch in the accent color.
    background:
      "var(--cb-titlebar-bg, repeating-linear-gradient(0deg, transparent 0px, transparent 1px, rgb(var(--c-accent) / 0.25) 1px, rgb(var(--c-accent) / 0.25) 2px))",
    color: "var(--cb-titlebar-fg, rgb(var(--c-fg)))",
    borderBottom: "var(--cb-titlebar-border, 1px solid rgb(var(--c-accent) / 0.55))",
    font: "var(--cb-titlebar-font, inherit)",
    cursor: "var(--cursor-grab)",
    touchAction: "none",
    userSelect: "none",
    flexShrink: 0,
  };
}

type ChromeKind = "close" | "minimize" | "maximize" | "collapse";

// The glyph for each control, drawn as a `::after` pseudo-element exactly like
// v1: opacity 0 by default, revealed (opacity 1) on the button's :hover. Close +
// maximize are SVG masks; minimize + collapse are 1px lines. The collapse button
// additionally swaps to a two-line "shade down" glyph (via ::before) when it
// carries data-collapsed (set host-side by the collapse handler) — keeping the
// state per-element so it composes in emotion without an ancestor selector.
const CLOSE_SVG = resolveIconUrl("close"); // pixelarticons/close
const EXPAND_SVG = resolveIconUrl("hackernoon/regular:expand"); // v1 maximize glyph
const GLYPH_TRANSITION = "opacity 0.15s ease";
function maskFor(url: string | null): StyleObject {
  const m = url ? `url("${url}") center / contain no-repeat` : undefined;
  return m ? { WebkitMask: m, mask: m } : {};
}
function chromeGlyph(kind: ChromeKind): StyleObject {
  if (kind === "close") {
    return {
      "&::after": {
        content: '""', position: "absolute", inset: 0,
        backgroundColor: "rgb(var(--c-fg))", ...maskFor(CLOSE_SVG),
        opacity: 0, transition: GLYPH_TRANSITION,
      },
      "&:hover::after": { opacity: 1 },
      // Dirty (unsaved-changes) windows tint the close button red so the
      // delete-draft prompt isn't a surprise — v1's cb-window[data-dirty] cb-close.
      // Keyed off the ANCESTOR frame's [data-dirty] attr (emotion compiles
      // "[data-dirty] &" → "[data-dirty] .css-x"), so the button lights up when the
      // frame is marked dirty without needing its own state. The X stays hidden
      // until hover (opacity above) but inherits the red tint.
      "[data-dirty] &": { background: "color-mix(in srgb, rgb(200, 60, 60) 28%, var(--bg-button))" },
      "[data-dirty] &:active": { background: "color-mix(in srgb, rgb(200, 60, 60) 38%, var(--bg-button))" },
      "[data-dirty] &::after": { backgroundColor: "rgb(200, 60, 60)" },
    };
  }
  if (kind === "maximize") {
    return {
      "&::after": {
        content: '""', position: "absolute", inset: "1px",
        backgroundColor: "currentColor", ...maskFor(EXPAND_SVG),
        opacity: 0, transition: GLYPH_TRANSITION,
      },
      "&:hover::after": { opacity: 1 },
    };
  }
  if (kind === "minimize") {
    return {
      "&::after": {
        content: '""', position: "absolute", left: "2px", right: "2px", bottom: "1px",
        height: "1px", background: "currentColor", opacity: 0, transition: GLYPH_TRANSITION,
      },
      "&:hover::after": { opacity: 1 },
    };
  }
  // collapse — single center line; two-line "shade down" when data-collapsed.
  return {
    "&::after": {
      content: '""', position: "absolute", left: "2px", right: "2px", top: "50%",
      height: "1px", background: "currentColor", transform: "translateY(-50%)",
      opacity: 0, transition: GLYPH_TRANSITION,
    },
    "&:hover::after": { opacity: 1 },
    "&[data-collapsed]::after": { display: "none" },
    "&[data-collapsed]::before": {
      content: '""', position: "absolute", left: "2px", right: "2px", top: "50%",
      height: "1px", background: "transparent", transform: "translateY(-50%)",
      boxShadow: "0 -2px 0 currentColor, 0 2px 0 currentColor",
      opacity: 0, transition: GLYPH_TRANSITION,
    },
    "&[data-collapsed]:hover::before": { opacity: 1 },
  };
}

// A square chrome button (close/min/max/collapse), positioned absolutely in the
// titlebar. v1 aesthetic: an empty bordered square over the button bg; the glyph
// only appears on hover (chromeGlyph). The per-kind tint var lets AppRoot recolor
// the square (Stickies pattern). Queried host-side via [data-chrome="<kind>"].
function chromeButton(kind: ChromeKind, pos: StyleObject, size: number): ElementSpec {
  const tintVar = `--cb-${kind}-tint`;
  // Queried host-side via [data-chrome="<kind>"], set directly on the Box JSX.
  return (
    <Box
      role="button"
      data-chrome={kind}
      style={{
        position: "absolute",
        top: "50%",
        transform: "translateY(-50%)",
        width: `${size}px`,
        height: `${size}px`,
        boxSizing: "border-box",
        border: "1px solid rgb(var(--c-fg) / 0.7)",
        background: `var(${tintVar}, var(--bg-button))`,
        color: "rgb(var(--c-fg) / 0.7)",
        cursor: "var(--cursor-pointer)",
        ...pos,
        "&:active": { background: "color-mix(in srgb, rgb(var(--c-fg)) 10%, var(--bg-button))" },
        ...chromeGlyph(kind),
      }}
    />
  );
}

// Merge a dynamic data-* attr record (resolveWindowChrome's `c.attrs`, the
// dragAnywhere stamp, the preview's dirty/active state) onto a Box-based frame
// spec, returning a NEW spec — the inert frame is never mutated. Box forwards
// statically-known data-* on JSX; this seam covers the per-window record whose
// keys aren't known at authoring time.
function withWindowAttrs(spec: ElementSpec, extra: Record<string, string | undefined>): ElementSpec {
  return { ...spec, attrs: { ...spec.attrs, ...extra } };
}

// Build the window BODY spec — the scrollable content host inset by bodyPadding.
// Shared by the live Window() and the static windowPreview(). `bodyStyle` lets
// the static preview match v1's gallery body box (10px 12px padding + fg/0.85
// text) without changing the live window's app-body default inset.
function renderBody(c: ResolvedChrome, props: WindowProps, bodyStyle?: StyleObject): ElementSpec {
  return (
    <Box
      data-window-body=""
      onDragOver={props.onFileDrop ? noopDragOver : undefined}
      onDrop={props.onFileDrop ? makeFileDrop(props.onFileDrop) : undefined}
      style={{
        flex: "1 1 auto",
        minHeight: "0",
        overflow: "auto",
        padding:
          props.bodyPadding != null
            ? typeof props.bodyPadding === "number"
              ? `${props.bodyPadding}px`
              : props.bodyPadding
            : c.utility
              ? "6px"
              : "8px",
        background: "var(--cb-body-bg, var(--bg-window))",
        ...bodyStyle,
      }}
    >
      {props.children}
    </Box>
  );
}

// ── The widget ───────────────────────────────────────────────────────────────
export function Window(props: WindowProps): ElementSpec {
  if (!props.width || !props.height) {
    console.warn(
      `[pc-ui] Window("${props.title}") missing width/height — falling back to ${DEFAULT_W}×${DEFAULT_H}`,
    );
  }
  const c = resolveWindowChrome(props, deriveInstanceKey(props));

  const titlebar = c.titlebar ? renderTitlebar(c, props) : null;
  const body = renderBody(c, props);
  const resize = c.resize ? renderResizeHandle(c) : null;

  // null is a valid WidgetTree leaf — no cast needed; type the array directly.
  const frameChildren: WidgetTree[] = [titlebar, body, resize].filter(
    (x): x is ElementSpec => x !== null,
  );
  const frame = (
    <Box class={c.className} style={frameStyle(c, props.style)}>
      {frameChildren}
    </Box>
  );
  // A clustered window's frame is realized as a `cb-window` element (not the
  // Box default `div`) so the carried window-clusters.js `cb-window[group]`
  // selectors match it. Box hardcodes tag:"div"; we override the inert spec's
  // tag host-side (this widget already lives in the DOM-exempt pc-ui-dom realm).
  if (isClustered(props)) frame.tag = "cb-window";
  // dragAnywhere: stamp data-wm-drag on the FRAME itself (in addition to the
  // titlebar) so the WM's composedPath() drag handler matches a drag started
  // anywhere in the window body — not just the titlebar. Interactive children
  // (form controls, [data-no-drag]) are excluded by the WM handler. The titlebar
  // keeps its own stamp for the normal case.
  const frameDrag = c.dragAnywhere ? { "data-wm-drag": c.instanceKey } : {};
  const frameWithAttrs = withWindowAttrs(frame, { ...c.attrs, ...frameDrag });
  // The host-realm element hook wires interaction once the frame is realized.
  // It is registered in a host-private WeakMap (host-hooks.ts) keyed by the
  // spec OBJECT — NOT on attrs — so an app cannot forge it on a fabricated spec
  // nor inject it by mutating a real one.
  setMountHook(frameWithAttrs, (el: HTMLElement) => wireWindow(el, props, c));
  return frameWithAttrs;
}

// ── Static preview (widget gallery / docs) ───────────────────────────────────
// The live Window() self-registers with the window manager on mount (via the
// `_mount` hook → wireWindow): it sets position:absolute, applies a cascade/
// center geometry, and installs global drag handlers. None of that belongs in a
// gallery CELL — it would yank the frame out of flow and register a phantom
// window. windowPreview() returns the IDENTICAL chrome as a pure inert spec (no
// mount hook, no WM registration), re-positioned `relative` so it lays out in
// the cell, for an apples-to-apples pixel diff against v1's static cb-window.
// It reuses renderTitlebar / renderBody / renderResizeHandle / frameStyle, so
// every titlebar bevel, button square, body inset, and resize grip pixel is the
// same as the real widget.
export function windowPreview(props: WindowProps): ElementSpec {
  const c = resolveWindowChrome(props, `preview:${props.title}`);
  const titlebar = c.titlebar ? renderTitlebar(c, props) : null;
  // v1's static gallery body (scripts/visual/widgets/v1-gallery/boot.js
  // buildWindow): a content div with padding 10px 12px + color fg/0.85, distinct
  // from the live window's 8px app-body inset (which an app fills itself).
  const body = renderBody(c, props, {
    padding: "10px 12px",
    color: "rgb(var(--c-fg) / 0.85)",
  });
  const resize = c.resize ? renderResizeHandle(c) : null;
  const previewChildren: WidgetTree[] = [titlebar, body, resize].filter(
    (x): x is ElementSpec => x !== null,
  );
  const frame = (
    <Box
      class={c.className}
      style={frameStyle(c, {
        // In-flow (the cell positions it), not the live widget's absolute layer.
        position: "relative",
        ...props.style,
      })}
    >
      {previewChildren}
    </Box>
  );
  // Static-only [data-dirty] so the red close-button tint shows in the preview
  // without the reactive host effect (which only runs for an accessor at mount).
  const dirty = props.dirty === true ? { "data-dirty": "" } : {};
  // Static preview renders in the ACTIVE state (full pinstripe, no dim) — there's
  // no WM to stamp data-active in the gallery, and an inactive-looking preview
  // would falsely diff against v1's active cb-window reference.
  return withWindowAttrs(frame, { ...c.attrs, ...dirty, "data-active": "" });
}

function renderTitlebar(c: ResolvedChrome, props: WindowProps): ElementSpec {
  const sz = c.utility ? 8 : 11;
  const buttons: ElementSpec[] = [];
  // v1 layout: close/min/max clustered on the LEFT (6/20/34px; utility 4/14/24),
  // collapse on the RIGHT. The glyph for each is drawn by chromeGlyph().
  if (c.showClose) buttons.push(chromeButton("close", { left: c.utility ? "4px" : "6px" }, sz));
  if (c.showMinimize)
    buttons.push(chromeButton("minimize", { left: c.utility ? "14px" : "20px" }, sz));
  if (c.showMaximize)
    buttons.push(chromeButton("maximize", { left: c.utility ? "24px" : "34px" }, sz));
  if (c.showCollapse)
    buttons.push(chromeButton("collapse", { right: c.utility ? "4px" : "6px" }, sz));

  const label = c.documentTitle ? renderDocumentTitle(c, props) : renderTitleChip(c, props);

  // The drag surface: data-wm-drag (so the WM's composedPath() pointer handler
  // moves this window + its cluster on titlebar drag) + data-titlebar set
  // directly on the Box JSX.
  return (
    <Box style={titlebarStyle(c)} data-wm-drag={c.instanceKey} data-titlebar="">
      {[...buttons, label]}
    </Box>
  );
}

// Standard window title: an uppercase VT323 label on a bg-button chip floating
// over the pinstripe, ellipsized, width-capped so it never overlaps the absolute
// buttons (~50px reserved each side). Queried host-side via [data-title-label].
// A CALLABLE label (e.g. Filer's current-folder name) renders as a reactive child
// so the title retitles live as the app navigates — the v2 equivalent of v1's
// imperative win.setTitle(); a string renders once.
function renderTitleChip(c: ResolvedChrome, props: WindowProps): ElementSpec {
  // typeof guard narrows props.label to () => string without a cast.
  const labelChild: WidgetTree =
    typeof props.label === "function" ? props.label : c.displayLabel;
  // Queried host-side via [data-title-label], set directly on the Text JSX.
  return (
    <Text
      data-title-label=""
      style={{
        fontFamily: '"VT323", monospace',
        fontSize: c.utility ? "11px" : "16px",
        letterSpacing: "0.05em",
        textTransform: "uppercase",
        height: c.utility ? "12px" : "18px",
        lineHeight: c.utility ? "12px" : "18px",
        padding: "0 10px",
        color: "var(--cb-title-fg, rgb(var(--c-fg) / 0.75))",
        background: "var(--cb-title-bg, var(--bg-button))",
        maxWidth: "calc(100% - 100px)",
        whiteSpace: "nowrap",
        overflow: "hidden",
        textOverflow: "ellipsis",
        pointerEvents: "none",
      }}
    >
      {labelChild}
    </Text>
  );
}

// Document-window title: a file-icon | filename | chevron row that doubles as the
// document-menu click target — v1's .cb-title[data-document-title] layout. The
// filename is NON-uppercased (a user-controlled name) and may be a reactive
// accessor (props.label as a function child → the renderer wires it as a reactive
// slot, so a followById rename retitles in place). The whole row is interactive:
// data-no-drag keeps a click here from starting a window drag (so it can open the
// menu instead, matching v1's exclusion of [data-document-title] from drag), and
// the host wiring (wireDocumentTitle) attaches the 250ms-deferred single-click →
// onTitleClick and the dblclick → onTitleDoubleClick.
function renderDocumentTitle(c: ResolvedChrome, props: WindowProps): ElementSpec {
  const icon = c.fileIcon
    ? <Icon name={c.fileIcon} size={12} style={{ flex: "0 0 auto" }} />
    : null;
  // string → static text; function → reactive child (live retitle on rename).
  // typeof guard narrows props.label to () => string; ?? fallback covers undefined.
  const labelChild: WidgetTree =
    typeof props.label === "function"
      ? props.label
      : (props.label ?? props.title);
  // Queried host-side via [data-title-label], set directly on the Text JSX.
  const labelText = (
    <Text
      data-title-label=""
      style={{
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        minWidth: "0",
        textTransform: "none",
        // inline-rename editing state (v1 .cb-title-label[contenteditable]).
        "&[contenteditable]": {
          textTransform: "none",
          cursor: "var(--cursor-text)",
          outline: "none",
          background: "var(--bg-input)",
        },
      }}
    >
      {labelChild}
    </Text>
  );
  // Down chevron — an SVG glyph, NOT the ▾ text char v1 used (v2 rule: glyphs are
  // SVG masks only). Dimmed to match v1's .cb-title-chevron weight.
  const chevron = (
    <Icon
      name="chevron-down"
      size={12}
      style={{ flex: "0 0 auto", color: "rgb(var(--c-fg) / 0.6)" }}
    />
  );
  // [data-document-title] (the menu click target / drag-exclusion marker) +
  // [data-no-drag] set directly on the Box JSX.
  return (
    <Box
      data-document-title=""
      data-no-drag=""
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: "4px",
        cursor: "var(--cursor-pointer)",
        textTransform: "none",
        maxWidth: "calc(100% - 100px)",
        overflow: "visible",
        height: c.utility ? "12px" : "18px",
        lineHeight: c.utility ? "12px" : "18px",
        padding: "0 8px",
        fontFamily: '"VT323", monospace',
        fontSize: c.utility ? "11px" : "16px",
        color: "var(--cb-title-fg, rgb(var(--c-fg) / 0.75))",
        background: "var(--cb-title-bg, var(--bg-button))",
        // hover/active feedback only when NOT renaming (v1 :not(:has([contenteditable]))).
        "&:not(:has([contenteditable])):hover": { background: "rgb(var(--c-accent) / 0.15)" },
        "&:not(:has([contenteditable])):active": { background: "rgb(var(--c-accent) / 0.25)" },
      }}
    >
      {[icon, labelText, chevron].filter(
        (x): x is ElementSpec => x !== null,
      )}
    </Box>
  );
}

// v1's cb-resize glyph: three nested diagonal lines in the bottom-right corner,
// drawn in a 0 0 10 10 viewBox (css/cb-window.css cb-resize background-image).
// v1 hardcodes the stroke per-theme (#284870 light / #a0c8ff dark); we instead
// paint it as a CSS mask tinted with a token color so it flips with the theme
// automatically — the same glyph geometry, token-driven. v1's #284870 is the
// dark ink (low blue), matched by the --c-fg token (40 60 120) at 0.6, NOT the
// bluer --c-accent (40 70 140) — accent renders the grip too saturated against
// v1. The SVG markup is
// percent-encoded (angle-brackets/spaces) so the data: URI parses as a valid
// mask source across browsers (an unencoded `<` silently fails the mask, which
// clips the ::after to nothing). The mask is alpha-driven, so the path color is
// irrelevant — the tint comes from backgroundColor below.
const RESIZE_GLYPH_URL =
  "data:image/svg+xml," +
  encodeURIComponent(
    "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 10'>" +
      "<path stroke='black' stroke-width='1' fill='none' d='M2 9 L9 2 M5 9 L9 5 M8 9 L9 8'/></svg>",
  );

function renderResizeHandle(c: ResolvedChrome): ElementSpec {
  const yOnly = c.resizeAxis === "y";
  // The y-only handle is an edge grip (no diagonal glyph in v1 — clusters get a
  // bare ns-resize edge). The both-axis handle matches v1's 10×10 corner box
  // painting the diagonal-lines glyph.
  const resizeMask = `url("${RESIZE_GLYPH_URL}") center / contain no-repeat`;
  // [data-wm-resize] (the WM's resize-grip hook) + [data-resize-axis] set
  // directly on the Box JSX.
  return (
    <Box
      data-wm-resize={c.instanceKey}
      data-resize-axis={c.resizeAxis}
      style={
        yOnly
          ? {
              position: "absolute",
              left: "0",
              right: "0",
              bottom: "0",
              height: c.utility ? "4px" : "6px",
              cursor: "var(--cursor-ns-resize)",
            }
          : {
              // v1 cb-resize: a 10×10 box pinned bottom-right, z-index 10, painting
              // the three-diagonal-line glyph. The glyph is a ::after mask tinted
              // via --cb-resize-tint (default --c-fg/0.6, matching v1's #284870 ink).
              position: "absolute",
              right: "0",
              bottom: "0",
              width: "10px",
              height: "10px",
              zIndex: 10,
              touchAction: "none",
              cursor: "var(--cursor-nwse-resize)",
              "&::after": {
                content: '""',
                position: "absolute",
                inset: 0,
                backgroundColor: "var(--cb-resize-tint, rgb(var(--c-fg) / 0.6))",
                WebkitMask: resizeMask,
                mask: resizeMask,
              },
            }
      }
    />
  );
}

// onFileDrop plumbing. The dragover handler arms the drop zone; the drop handler
// parses the native payload into the app-safe shape. The DragPayload projection
// carries string/Blob data only — the VFS path parser that turns a dropped file
// record into { path, name, blob } is deferred; the seam fires the hook with an
// empty list until then.
function noopDragOver(): void {
  /* arm the drop zone; actual parse happens on drop */
}
function makeFileDrop(
  cb: (files: Array<{ path: string; name: string; blob: Blob }>) => void,
): () => void {
  return () => cb([]);
}

// ── Host-side wiring (DOM-coupled; Playwright-verified) ──────────────────────
// Runs once when the frame element is realized. Registers the window with the
// window manager, applies center/persisted geometry, installs the resize drag,
// wires the chrome buttons and captureKeyboard, and (for a modal/sheet) calls
// pushModal — which both bumps z AND creates the pointer-blocking scrim
// (scrim DOM is WM-owned, see index.ts). The titlebar MOVE drag is owned by the
// window manager's global composedPath handlers (data-wm-drag), installed here
// idempotently.
function wireWindow(el: HTMLElement, props: WindowProps, c: ResolvedChrome): void {
  installDragHandlers(document);
  applyGeometry(el, c);

  // Window open fade-in (v1: opacity:0 → .fade-in.visible → opacity:1 after
  // fonts load; 0.5s ease). In v2 windows launch any time, so we set opacity:0
  // on the realized element and queue a rAF to flip to 1 (the CSS transition in
  // frameStyle drives the animation). A second rAF ensures the element is in the
  // document and the browser has committed the initial opacity:0 before the
  // transition fires — matching v1's "fonts loaded → trigger" one-frame gap.
  el.style.opacity = "0";
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      el.style.opacity = "1";
    });
  });

  // Reactive dirty flag → [data-dirty] on the frame (drives the red close-button
  // tint, chromeGlyph('close')). A boolean sets it once; an accessor drives a host
  // effect on the shared Solid runtime — the SAME instance the app's signals use —
  // so edits toggle the tint live without remounting. Created synchronously inside
  // this _mount hook, so the effect is owned by the app's render root (and torn
  // down with it); deferring to the queueMicrotask below would orphan it.
  if (typeof props.dirty === "function") {
    const dirtyFn = props.dirty;
    createEffect(() => {
      el.toggleAttribute("data-dirty", dirtyFn() === true);
    });
  } else if (props.dirty === true) {
    el.setAttribute("data-dirty", "");
  }

  // Cluster/dock: stamp the carried-code attribute shape so
  // window-clusters.js can find + place this member, then reflow the group so
  // a freshly-mounted subordinate snaps to its dock target. Cluster moves on
  // drag/activate are driven by the WM's reflowCluster bridge.
  // isClustered guarantees props.group is a non-empty string; capture it here so
  // later references are narrowed without a non-null assertion.
  const clusteredGroup = isClustered(props) ? props.group : undefined;
  if (clusteredGroup !== undefined) {
    applyClusterAttrs(el, props);
    reflowCluster(clusteredGroup);
  }

  let closed = false;
  // Synchronous in-flight guard: close() awaits onBeforeClose, so two triggers
  // that arrive before that await resolves (a fast double-click on the close
  // button, a programmatic close() racing the user click) would BOTH pass a
  // `closed`-only guard while onBeforeClose is pending and run teardown twice —
  // onBeforeClose invoked twice, onClose fired twice (apps do real work there:
  // save / network teardown / tray cleanup). `closing` covers the await window.
  let closing = false;
  const close = async (): Promise<void> => {
    if (closed || closing) return;
    closing = true;
    if (props.onBeforeClose) {
      let ok: boolean | undefined;
      try {
        ok = await props.onBeforeClose();
      } catch (err) {
        // A REJECTED onBeforeClose (an app bug, or a save() that throws) must
        // not become an unhandled promise rejection that leaves the close
        // button silently dead. Surface it (devtools) and abort the close so
        // the window stays open and the user can retry — never swallow.
        console.error(`[pc-ui] Window("${props.title}") onBeforeClose threw — close aborted`, err);
        closing = false;
        return;
      }
      // Contract: only an explicit `false` aborts (matches v1). Any other
      // return (true / undefined / truthy) proceeds with the close.
      if (ok === false) {
        closing = false;
        return;
      }
    }
    closed = true;
    if (c.modal) popModal(c.instanceKey);
    // Fade the frame(s) out (the frame carries `transition: opacity 0.5s`), then
    // run the teardown — unregister, remove, onClose — AFTER the fade. Deferring
    // it means the focus hand-off inside unregisterWindow (activate the previous
    // window) fires when the fade COMPLETES, not at the start, so the next window
    // doesn't light up while this one is still fading (parity with minimize's
    // focus-in-onComplete). pointer-events:none stops a click landing on the
    // fading frame. Cluster close cascade: a lead close takes the whole cluster
    // down; a non-clustered window fades just `el`.
    const CLOSE_FADE_MS = 500;
    const closingEls = clusteredGroup !== undefined ? closeCascade(el) : [el];
    for (const m of closingEls) {
      m.style.opacity = "0";
      m.style.pointerEvents = "none";
    }
    setTimeout(() => {
      if (clusteredGroup !== undefined) {
        for (const member of closingEls) {
          const key = member.dataset.wmKey;
          if (key && key !== c.instanceKey) unregisterWindow(key);
          member.remove();
        }
      }
      unregisterWindow(c.instanceKey);
      // Safety-net cleanup: remove any broker window handler registered under this
      // instanceKey (the app's own off() is the happy path; this catches any window
      // that closes without explicit unregistration).
      removeWindowHandler(c.instanceKey);
      el.remove();
      props.onClose?.();
    }, CLOSE_FADE_MS);
  };

  const entry: WindowEntry = {
    instanceKey: c.instanceKey,
    title: props.title,
    icon: c.icon,
    taskbarEligible: c.taskbarEligible,
    group: props.group ?? null,
    sticky: c.sticky,
    alwaysOnTop: c.alwaysOnTop,
    minimized: props.minimized === true,
    onActivate: props.onActivate,
    onDeactivate: props.onDeactivate,
    // Expose the local close() so window-manager.closeWindow(key) can trigger
    // the full teardown for a caller that only holds the instanceKey (dialog
    // host OK/Cancel, a Quit action).
    close,
  };
  // el goes into the WindowingHost registry (keyed by instanceKey), not onto the
  // agnostic WM entry — see registerWindow / WindowEntry.
  registerWindow(entry, el);
  if (props.minimized) el.style.display = "none";

  // Activate on any pointerdown inside the frame (cheap focus parity; the WM's
  // global handler already activates on titlebar drag, but a body click should
  // raise too).
  el.addEventListener(
    "pointerdown",
    () => {
      if (props.noActivate !== true) activate(c.instanceKey);
    },
    true,
  );

  // The chrome buttons + resize handle are realize()'d as CHILDREN of this
  // frame, appended AFTER this _mount hook fires (realize applies the spec, then
  // appends children). So defer the querySelector-based wiring to a microtask,
  // by which point the synchronous realize pass has attached every descendant.
  queueMicrotask(() => {
    if (closed) return;
    // Activate AFTER realize() has appended the frame to the document. activate()
    // fires the WM change notifier, and chrome (the taskbar) derives the active
    // window by isConnected eligibility — activating pre-connect (synchronously in
    // this _mount hook, before realize appends) would notify while the frame is
    // still detached, leaving a just-launched window un-highlighted in the taskbar
    // until the next interaction.
    if (props.noActivate !== true) activate(c.instanceKey);
    wireChromeButtons(el, c, { close, props });
    if (c.resize) wireResize(el, c, props);
    if (c.documentTitle) wireDocumentTitle(el, props);
  });
  if (c.modal) {
    pushModal({
      id: c.instanceKey,
      parentKey: props.sheet?.instanceKey ?? null,
      onDismiss: props.onScrimDismiss,
    });
  }
  if (props.captureKeyboard) wireCaptureKeyboard(el, c, props);
}

// Apply initial geometry: restore persisted x/y/w/h, else center, else a small
// cascade offset. Geometry lives in inline style (the WM drag handler reads
// style.left/top).
function applyGeometry(el: HTMLElement, c: ResolvedChrome): void {
  const persisted = c.persistKey ? readPersisted(c.persistKey) : null;
  if (persisted) {
    el.style.left = `${persisted.x}px`;
    el.style.top = `${persisted.y}px`;
    if (persisted.w) el.style.width = `${persisted.w}px`;
    if (persisted.h) el.style.height = `${persisted.h}px`;
    return;
  }
  if (c.center) {
    const vw = window.innerWidth || 1024;
    const vh = window.innerHeight || 768;
    el.style.left = `${Math.max(0, Math.round((vw - c.width) / 2))}px`;
    el.style.top = `${Math.max(0, Math.round((vh - c.height) / 2))}px`;
    return;
  }
  // Small cascade so successive windows don't stack exactly.
  const offset = (cascade++ % 8) * 24;
  el.style.left = `${40 + offset}px`;
  el.style.top = `${40 + offset}px`;
}
let cascade = 0;

interface PersistedGeometry {
  x: number;
  y: number;
  w?: number;
  h?: number;
}
function persistKeyFor(suffix: string): string {
  return `cb.window.pos:${suffix}`;
}
function readPersisted(suffix: string): PersistedGeometry | null {
  try {
    const raw = localStorage.getItem(persistKeyFor(suffix));
    if (!raw) return null;
    // JSON.parse returns unknown; narrow to Record before field access so no
    // blind cast silences missing-key errors.
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object") return null;
    // Once narrowed to object, index via Record<string, unknown> — TS narrows
    // further typeof checks on indexed reads (no field-level cast needed).
    // oxlint-disable-next-line typescript/consistent-type-assertions
    const rec: Record<string, unknown> = parsed as Record<string, unknown>;
    if (typeof rec.x !== "number" || typeof rec.y !== "number") return null;
    return {
      x: rec.x,
      y: rec.y,
      w: typeof rec.w === "number" ? rec.w : undefined,
      h: typeof rec.h === "number" ? rec.h : undefined,
    };
  } catch {
    /* corrupt entry → ignore */
  }
  return null;
}
function writePersisted(suffix: string, g: PersistedGeometry): void {
  try {
    localStorage.setItem(persistKeyFor(suffix), JSON.stringify(g));
  } catch {
    /* storage full / disabled → best-effort */
  }
}

// Wire the close / minimize / maximize / collapse chrome buttons by class.
function wireChromeButtons(
  el: HTMLElement,
  c: ResolvedChrome,
  ctx: { close: () => void; props: WindowProps },
): void {
  const closeBtn = el.querySelector('[data-chrome="close"]');
  closeBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    void ctx.close();
  });

  const minBtn = el.querySelector('[data-chrome="minimize"]');
  minBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    minimizeWindow(c.instanceKey);
  });

  // Maximize goes through the WM's single maximize seam (toggleMaximize), so the
  // button and the taskbar task-button context menu share one maximized state.
  // The WM fills the WORKING AREA (viewport minus the taskbar) — v1 parity — not
  // the full viewport, so a maximized window never covers the taskbar.
  const maxBtn = el.querySelector('[data-chrome="maximize"]');
  maxBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleMaximize(c.instanceKey);
  });

  let collapsed = false;
  let preCollapseHeight = "";
  const collapseBtn = el.querySelector('[data-chrome="collapse"]');
  collapseBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    // realize() uses document.createElement → children are HTMLElement; instanceof
    // narrows from Element without a cast.
    const bodyEl = el.querySelector("[data-window-body]");
    const resizeEl = el.querySelector("[data-wm-resize]");
    const body = bodyEl instanceof HTMLElement ? bodyEl : null;
    const resize = resizeEl instanceof HTMLElement ? resizeEl : null;
    // Collapse / shade animation (v1 `.settling` block in css/cb-window.css):
    //   frame: transform + width 0.16s cubic-bezier(0.2, 0.85, 0.3, 1)
    //   body: height 0.16s cubic-bezier(0.2, 0.85, 0.3, 1)
    // The body height collapses from its natural size to 0 (the titlebar
    // covers the full frame height at rest), then on uncollapse expands back.
    const frameTransition = `height ${SETTLE_DUR} ${SETTLE_EASE}, transform ${SETTLE_DUR} ${SETTLE_EASE}, width ${SETTLE_DUR} ${SETTLE_EASE}, opacity 0.5s ease`;
    const bodyTransition = `height ${SETTLE_DUR} ${SETTLE_EASE}`;
    if (!collapsed) {
      preCollapseHeight = el.style.height;
      // Arm transitions before the state change so the browser animates.
      el.style.transition = frameTransition;
      if (body) {
        body.style.transition = bodyTransition;
        body.style.overflow = "hidden";
        body.style.height = body.offsetHeight + "px"; // snap to px before animating
        // Force reflow so transition picks up the px value, then collapse.
        void body.offsetHeight;
        body.style.height = "0";
        // The frame is a flex column with flex:1 1 auto on the body — without
        // pinning flex-grow to 0 the body re-fills the (min-height) frame and
        // height:0 never sticks.
        body.style.flexGrow = "0";
      }
      if (resize) resize.style.display = "none";
      // The frame's emotion min-height (80px) would clamp the collapse to ~80px;
      // override it so the frame rolls up to the titlebar + its 1px bottom border
      // (21px) — at the bare titlebar height the bottom edge line is clipped.
      const collapsedH = `calc(var(--cb-titlebar-height, ${c.titlebarHeight}px) + 1px)`;
      el.style.minHeight = collapsedH;
      el.style.height = collapsedH;
      // data-collapsed swaps the collapse glyph to the two-line "shade down"
      // form (chromeGlyph's &[data-collapsed] branches).
      collapseBtn.setAttribute("data-collapsed", "");
      collapsed = true;
    } else {
      el.style.transition = frameTransition;
      const targetH = preCollapseHeight || `${c.height}px`;
      el.style.minHeight = ""; // restore the emotion class min-height
      el.style.height = targetH;
      if (body) {
        // Measure the target height so height:0→Npx animates correctly.
        body.style.transition = bodyTransition;
        const targetBodyH = parseFloat(targetH) - c.titlebarHeight;
        body.style.height = targetBodyH > 0 ? targetBodyH + "px" : "";
        // After the animation completes, restore natural layout (overflow auto).
        const onEnd = (): void => {
          body.style.height = "";
          body.style.overflow = "";
          body.style.transition = "";
          body.style.flexGrow = ""; // restore so the body fills the frame again
          body.removeEventListener("transitionend", onEnd);
        };
        body.addEventListener("transitionend", onEnd);
      }
      if (resize) resize.style.display = "";
      collapseBtn.removeAttribute("data-collapsed");
      collapsed = false;
    }
  });
}

// Install the resize-handle pointer drag. Honors minWidth/minHeight and the
// resizeY-only axis. Persists the new size when persistPosition is set.
function wireResize(el: HTMLElement, c: ResolvedChrome, props: WindowProps): void {
  // realize() uses document.createElement → children are HTMLElement; instanceof
  // narrows from Element without a cast.
  const handleEl = el.querySelector("[data-wm-resize]");
  const handle = handleEl instanceof HTMLElement ? handleEl : null;
  if (!handle) return;
  let startX = 0;
  let startY = 0;
  let startW = 0;
  let startH = 0;
  let resizing = false;

  const onMove = (e: PointerEvent): void => {
    if (!resizing) return;
    if (c.resizeAxis !== "y") {
      el.style.width = `${Math.max(c.minWidth, startW + (e.clientX - startX))}px`;
    }
    el.style.height = `${Math.max(c.minHeight, startH + (e.clientY - startY))}px`;
  };
  const onUp = (e: PointerEvent): void => {
    if (!resizing) return;
    resizing = false;
    handle.releasePointerCapture?.(e.pointerId);
    window.removeEventListener("pointermove", onMove, true);
    window.removeEventListener("pointerup", onUp, true);
    if (c.persistKey) {
      writePersisted(c.persistKey, {
        x: parseFloat(el.style.left) || 0,
        y: parseFloat(el.style.top) || 0,
        w: el.offsetWidth,
        h: el.offsetHeight,
      });
    }
  };
  handle.addEventListener("pointerdown", (e) => {
    e.stopPropagation();
    resizing = true;
    startX = e.clientX;
    startY = e.clientY;
    startW = el.offsetWidth;
    startH = el.offsetHeight;
    try {
      handle.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic pointer */
    }
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
    void props; // (reserved: future onResize hook)
  });
}

// Wire the document title's click affordances — v1's app-mount single/double
// disambiguation. A single click opens the document menu after a 250ms defer; a
// double-click pre-empts it (cancels the timer) so the menu never appears, and
// fires onTitleDoubleClick (the app begins inline rename there). The click target
// is the [data-document-title] zone; its [data-title-label] child is the rename
// field. Both app callbacks receive a PROJECTED event (no DOM ref crosses the
// membrane), invoked through safeInvoke so an app throw can't poison the dispatch.
function wireDocumentTitle(el: HTMLElement, props: WindowProps): void {
  // realize() uses document.createElement → children are HTMLElement; instanceof
  // narrows from Element without a cast.
  const zoneEl = el.querySelector("[data-document-title]");
  const zone = zoneEl instanceof HTMLElement ? zoneEl : null;
  if (!zone) return;
  let clickTimer: ReturnType<typeof setTimeout> | null = null;
  const clearTimer = (): void => {
    if (clickTimer != null) {
      clearTimeout(clickTimer);
      clickTimer = null;
    }
  };
  zone.addEventListener("click", (e) => {
    // While renaming (the label is contenteditable), a click belongs to the
    // editor, not the menu.
    const labelEl = zone.querySelector("[data-title-label]");
    const label = labelEl instanceof HTMLElement ? labelEl : null;
    if (label?.isContentEditable) return;
    clearTimer();
    const projected = projectEvent(e);
    clickTimer = setTimeout(() => {
      clickTimer = null;
      if (props.onTitleClick) {
        // v1 anchors the document menu to the title element's bottom-left, NOT
        // the cursor (legacy/document-window.js openDocumentMenu →
        // openMenu{x:rect.left,y:rect.bottom}). Override the projected click
        // position with the title zone's live anchor so the app's
        // openMenu({x:e.clientX,y:e.clientY}) lands flush under the title button,
        // regardless of where within the title the click fell.
        const r = zone.getBoundingClientRect();
        const anchored = { ...projected, clientX: Math.round(r.left), clientY: Math.round(r.bottom) };
        // Host-boundary: projectEvent yields SynthEvent; the prop declares
        // (e: MouseEvent) per editor ergonomics (types.ts §Events note). The cast
        // bridges the handler's declared input type to safeInvoke's (...unknown[]).
        // oxlint-disable-next-line typescript/consistent-type-assertions
        safeInvoke("titleClick", props.onTitleClick as (e: unknown) => void, [anchored]);
      }
    }, 250);
  });
  zone.addEventListener("dblclick", (e) => {
    clearTimer();
    e.preventDefault();
    e.stopPropagation();
    if (props.onTitleDoubleClick) {
      // Same host-boundary bridge as onTitleClick above.
      // oxlint-disable-next-line typescript/consistent-type-assertions
      safeInvoke("titleDoubleClick", props.onTitleDoubleClick as (e: unknown) => void, [projectEvent(e)]);
    }
  });
}

// captureKeyboard: when this window is the active one, its key handler runs
// capture-phase and can consume (return true). The broker routes keydown to the
// active window's registered handler (via pc-os/keyboard.pushWindowHandler or
// the WM entry's keyHandler field) before the global stack, satisfying v1's
// "focus-priority: topmost/active handler first" contract.
//
// The window frame is also made focusable (tabindex=-1) so it can receive
// native keydown events — this pairs with the broker's document-level capture
// to ensure the window gets priority even without the broker installed.
//
// Cleanup: when the window closes, any keyHandler registered against this
// instanceKey via pushWindowHandler is removed from the broker so it doesn't
// accumulate as a stale entry. (An app's own off() call is the happy path;
// this is the safety net for windows that close without explicit cleanup.)
function wireCaptureKeyboard(el: HTMLElement, c: ResolvedChrome, _props: WindowProps): void {
  if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "-1");
  // Mark the instanceKey on the frame so the WM entry's keyHandler field
  // can be wired when an app calls pushWindowHandler. The marker is data-only;
  // no live DOM handler is added here (the broker owns dispatch).
  el.setAttribute("data-capture-keyboard", c.instanceKey);
}
