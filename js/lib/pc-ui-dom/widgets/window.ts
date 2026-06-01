// The real `Window` widget (Phase 1 Task 8, Steps 3-5) — a full rewrite of v1's
// cb-window + app-mount + window-actions chrome, expressed in the pc-ui v2
// inert-spec model.
//
// HOST REALM: lives under js/lib/pc-ui-dom/** (the one DOM-exempt seam besides
// js/system/**), because the window's INTERACTION (drag/resize/min/max/close,
// modal scrim, window-manager registration) genuinely needs the realized node.
// But the widget still returns an INERT ElementSpec — the renderer's realize()
// remains the sole DOM-creation seam. The node is handed back to the host-side
// wiring through the `_mount` host-callback attr (see primitives-impl.ts); no
// DOM node ever crosses into the app compartment.
//
// SCOPE: identity/geometry/caching/chrome-opts/keyboard prop surface (spec
// §"Window chrome"), titlebar render, drag (titlebar / dragAnywhere), resize
// (+resizeY-only), minimize/maximize/close, the no* flags,
// utility/sticky/alwaysOnTop/modal/sheet, lifecycle hooks (onClose/
// onBeforeClose/onFileDrop/onActivate/onDeactivate), captureKeyboard wiring, and
// (Step 6) cluster/dock wiring: a CLUSTERED window (props.group set) renders its
// frame with tag `cb-window` (so the carried window-clusters.js selectors find
// it) and its host-side wiring stamps the carried attribute shape via the
// clusters adapter + cascades close through the cluster. AppRoot is its own
// widget (js/lib/pc-ui/widgets/app-root.ts, Step 7).
//
// The flag→attr/style RESOLUTION is a pure function (`resolveWindowChrome`) so
// it is bun-testable without a DOM; the DOM-coupled wiring (`wireWindow`) is
// exercised in Playwright.
import { Box, Text } from "/js/lib/pc-ui/primitives.ts";
import { resolveIconUrl } from "/js/lib/pc-ui/recipes/icon.ts";
import { setMountHook } from "/js/lib/pc-ui-dom/host-hooks.ts";
import type { ElementSpec, StyleObject, WidgetTree } from "/js/lib/pc-ui/types.ts";
import {
  registerWindow,
  unregisterWindow,
  activate,
  setMinimized,
  pushModal,
  popModal,
  installDragHandlers,
  reflowCluster,
  type WindowEntry,
} from "/js/system/window-manager/index.ts";
import {
  isClustered,
  applyClusterAttrs,
  closeCascade,
} from "/js/system/window-manager/clusters.ts";

// ── Public prop surface (spec §"Window chrome") ──────────────────────────────
export interface WindowRef {
  // The stable instanceKey of the parent window a sheet attaches to.
  instanceKey: string;
}

export interface WindowProps {
  // Identity
  title: string;
  label?: string;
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

  // Cluster + dock (forwarded to the WM entry; full adapter is Step 6)
  dockTo?: string;
  dockSide?: "top" | "bottom" | "left" | "right";
  dockAlign?: "start" | "center" | "end";
  userClosed?: boolean;

  // Lifecycle
  onClose?: () => void;
  onBeforeClose?: () => boolean | Promise<boolean>;
  onFileDrop?: (files: Array<{ path: string; name: string; blob: Blob }>) => void;
  onActivate?: () => void;
  onDeactivate?: () => void;

  // Keyboard
  captureKeyboard?: boolean;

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
  width: number;
  height: number;
  minWidth: number;
  minHeight: number;
  center: boolean;
  // localStorage suffix for persisted geometry, or null if not persisting.
  persistKey: string | null;
  // The label rendered in the titlebar (label ?? title, + labelSuffix).
  displayLabel: string;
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

  const displayLabel = (props.label ?? props.title) + (props.labelSuffix ?? "");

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
    width,
    height,
    minWidth: props.minWidth ?? 120,
    minHeight: props.minHeight ?? (utility ? 40 : 80),
    center: props.center === true,
    persistKey,
    displayLabel,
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
// All chrome colors come from the `--cb-*` custom properties (spec §AppRoot
// chrome props), which inherit through the shadow boundary from :root and are
// overridable per-app by AppRoot (Step 7). We provide fallbacks via var(--cb-x,
// <token-default>) so a window renders correctly with no AppRoot override.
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
    border: "var(--cb-body-border, 1px solid rgb(var(--c-accent) / 0.55))",
    borderRadius: "var(--cb-window-border-radius, 4px)",
    boxShadow: "var(--cb-window-shadow, 2px 2px 0 rgb(var(--c-fg) / 0.25))",
    color: "rgb(var(--c-fg))",
    overflow: "hidden",
    ...(callSite ?? {}),
  };
}

function titlebarStyle(c: ResolvedChrome): StyleObject {
  return {
    position: "relative",
    flex: "0 0 auto",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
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
  return withAttrs(
    Box({
      role: "button",
      style: {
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
      },
    }),
    { "data-chrome": kind },
  );
}

// Merge extra native/host attrs onto an already-built spec. Box's spec builder
// only carries the BOX_ATTRS allowlist, so window-specific markers
// (data-wm-key/drag/resize) and the host-realm `_mount` hook are attached here.
function withAttrs(spec: ElementSpec, extra: Record<string, unknown>): ElementSpec {
  spec.attrs = { ...(spec.attrs ?? {}), ...extra };
  return spec;
}

// ── The widget ───────────────────────────────────────────────────────────────
export function Window(props: WindowProps): ElementSpec {
  if (!props.width || !props.height) {
    console.warn(
      `[pc-ui] Window("${props.title}") missing width/height — falling back to ${DEFAULT_W}×${DEFAULT_H}`,
    );
  }
  const c = resolveWindowChrome(props, deriveInstanceKey(props));

  const titlebar = c.titlebar ? renderTitlebar(c) : null;

  const body = withAttrs(
    Box({
      onDragOver: props.onFileDrop ? noopDragOver : undefined,
      onDrop: props.onFileDrop ? makeFileDrop(props.onFileDrop) : undefined,
      style: {
        flex: "1 1 auto",
        minHeight: "0",
        overflow: "auto",
        padding: c.utility ? "6px" : "8px",
        background: "var(--cb-body-bg, var(--bg-window))",
      },
      children: props.children,
    }),
    { "data-window-body": "" },
  );

  const resize = c.resize ? renderResizeHandle(c) : null;

  const frame = Box({
    class: c.className,
    style: frameStyle(c, props.style),
    children: [titlebar, body, resize].filter(Boolean) as WidgetTree,
  });
  // A clustered window's frame is realized as a `cb-window` element (not the
  // Box default `div`) so the carried window-clusters.js `cb-window[group]`
  // selectors match it. Box hardcodes tag:"div"; we override the inert spec's
  // tag host-side (this widget already lives in the DOM-exempt pc-ui-dom realm).
  if (isClustered(props)) frame.tag = "cb-window";
  // dragAnywhere: stamp data-wm-drag on the FRAME itself (in addition to the
  // titlebar) so the WM's composedPath() drag handler matches a drag started
  // anywhere in the window body — not just the titlebar. Without this the flag
  // was resolved (c.dragAnywhere) but never wired; a noTitlebar+dragAnywhere
  // window had no drag surface at all. Interactive children (form controls,
  // [data-no-drag]) are still excluded by the WM handler. The titlebar keeps its
  // own stamp for the normal case.
  const frameDrag = c.dragAnywhere ? { "data-wm-drag": c.instanceKey } : {};
  const frameWithAttrs = withAttrs(frame, { ...c.attrs, ...frameDrag });
  // The host-realm element hook wires interaction once the frame is realized.
  // It is registered in a host-private WeakMap (host-hooks.ts) keyed by the
  // spec OBJECT — NOT on attrs — so an app cannot forge it on a fabricated spec
  // nor inject it by mutating a real one (Phase 1 code-review CRITICAL #1).
  setMountHook(frameWithAttrs, (el: HTMLElement) => wireWindow(el, props, c));
  return frameWithAttrs;
}

function renderTitlebar(c: ResolvedChrome): ElementSpec {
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

  // v1 title: an uppercase VT323 label on a bg-button chip floating over the
  // pinstripe, ellipsized, width-capped so it never overlaps the absolute
  // buttons (~50px reserved each side). Queried host-side via [data-title-label].
  const label = withAttrs(
    Text({
      style: {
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
      },
      children: c.displayLabel,
    }),
    { "data-title-label": "" },
  );

  // The drag surface: stamped data-wm-drag so the WM's composedPath() pointer
  // handler moves this window (and its cluster) on titlebar drag.
  return withAttrs(Box({ style: titlebarStyle(c), children: [...buttons, label] }), {
    "data-wm-drag": c.instanceKey,
    "data-titlebar": "",
  });
}

function renderResizeHandle(c: ResolvedChrome): ElementSpec {
  const yOnly = c.resizeAxis === "y";
  const handle = Box({
    style: yOnly
      ? {
          position: "absolute",
          left: "0",
          right: "0",
          bottom: "0",
          height: c.utility ? "4px" : "6px",
          cursor: "var(--cursor-ns-resize)",
          color: "var(--cb-resize-tint, transparent)",
        }
      : {
          position: "absolute",
          right: "0",
          bottom: "0",
          width: c.utility ? "10px" : "14px",
          height: c.utility ? "10px" : "14px",
          cursor: "var(--cursor-nwse-resize)",
          color: "var(--cb-resize-tint, rgb(var(--c-accent) / 0.5))",
        },
  });
  return withAttrs(handle, {
    "data-wm-resize": c.instanceKey,
    "data-resize-axis": c.resizeAxis,
  });
}

// onFileDrop plumbing. The dragover handler arms the drop zone; the drop handler
// parses the native payload into the app-safe shape. The DragPayload projection
// carries string/Blob data only — the VFS path parser that turns a dropped file
// record into { path, name, blob } lands in Phase 2; Phase 1 wires the live
// seam (the app's hook fires on drop) with an empty list until then.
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

  // Cluster/dock (Step 6): stamp the carried-code attribute shape so
  // window-clusters.js can find + place this member, then reflow the group so
  // a freshly-mounted subordinate snaps to its dock target. Cluster moves on
  // drag/activate are driven by the WM's reflowCluster bridge.
  const clustered = isClustered(props);
  if (clustered) {
    applyClusterAttrs(el, props);
    reflowCluster(props.group!);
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
    // Cluster close cascade: a lead close takes the whole cluster down; a
    // subordinate close just removes itself (stamping userClosed). For a
    // non-clustered window this is a no-op past `el`.
    if (clustered) {
      for (const member of closeCascade(el)) {
        const key = member.dataset.wmKey;
        if (key && key !== c.instanceKey) unregisterWindow(key);
        member.remove();
      }
    }
    unregisterWindow(c.instanceKey);
    el.remove();
    props.onClose?.();
  };

  const entry: WindowEntry = {
    instanceKey: c.instanceKey,
    el,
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
  registerWindow(entry);
  if (props.minimized) el.style.display = "none";
  if (props.noActivate !== true) activate(c.instanceKey);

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
    wireChromeButtons(el, c, { close, props });
    if (c.resize) wireResize(el, c, props);
  });
  if (c.modal) {
    pushModal({ id: c.instanceKey, parentKey: props.sheet?.instanceKey ?? null, el });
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
    const v = JSON.parse(raw) as PersistedGeometry;
    if (typeof v.x === "number" && typeof v.y === "number") return v;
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
    el.style.display = "none";
    setMinimized(c.instanceKey, true);
  });

  let maximized = false;
  let preMax: { left: string; top: string; width: string; height: string } | null = null;
  const maxBtn = el.querySelector('[data-chrome="maximize"]');
  maxBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    if (!maximized) {
      preMax = {
        left: el.style.left,
        top: el.style.top,
        width: el.style.width,
        height: el.style.height,
      };
      el.style.left = "0px";
      el.style.top = "0px";
      el.style.width = `${window.innerWidth || 1024}px`;
      el.style.height = `${window.innerHeight || 768}px`;
      maximized = true;
    } else {
      if (preMax) Object.assign(el.style, preMax);
      maximized = false;
    }
  });

  let collapsed = false;
  let preCollapseHeight = "";
  const collapseBtn = el.querySelector('[data-chrome="collapse"]');
  collapseBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    const body = el.querySelector("[data-window-body]") as HTMLElement | null;
    const resize = el.querySelector("[data-wm-resize]") as HTMLElement | null;
    if (!collapsed) {
      preCollapseHeight = el.style.height;
      if (body) body.style.display = "none";
      if (resize) resize.style.display = "none";
      el.style.height = `var(--cb-titlebar-height, ${c.titlebarHeight}px)`;
      // data-collapsed swaps the collapse glyph to the two-line "shade down"
      // form (chromeGlyph's &[data-collapsed] branches).
      collapseBtn.setAttribute("data-collapsed", "");
      collapsed = true;
    } else {
      if (body) body.style.display = "";
      if (resize) resize.style.display = "";
      el.style.height = preCollapseHeight || `${c.height}px`;
      collapseBtn.removeAttribute("data-collapsed");
      collapsed = false;
    }
  });
}

// Install the resize-handle pointer drag. Honors minWidth/minHeight and the
// resizeY-only axis. Persists the new size when persistPosition is set.
function wireResize(el: HTMLElement, c: ResolvedChrome, props: WindowProps): void {
  const handle = el.querySelector("[data-wm-resize]") as HTMLElement | null;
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

// captureKeyboard: when this window is the active one, its key handler runs
// capture-phase and can consume (return true). The full KeyboardShortcuts model
// arrives in Phase 4/7; here we wire the flag so a focused captureKeyboard
// window receives keydown before the browser default, matching the spec intent.
function wireCaptureKeyboard(el: HTMLElement, _c: ResolvedChrome, _props: WindowProps): void {
  // Phase 1 wires the seam: a focusable frame so keydown lands here first. The
  // per-app shortcut routing lands with the editor phases.
  if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "-1");
}
