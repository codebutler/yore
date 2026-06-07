// Window CHROME — the inert spec/style builders for the pc-ui v2 window frame.
// Pure (no DOM): given WindowProps, resolveWindowChrome computes the render
// decisions (ResolvedChrome) and the render* builders emit the titlebar / body /
// resize-handle / frame ElementSpecs. The Window widget (js/platform/dom/renderer/
// widgets/window.tsx) consumes these to build its spec and adds the host-side
// `_mount` wiring (wireWindow); windowPreview here is the wiring-free static
// chrome for the gallery. Lives in js/ui so the chrome builders are realm-agnostic
// (a non-DOM backend builds the same spec); only the interaction wiring is DOM.
import { Box, Text } from "/js/ui/primitives.ts";
import { Icon } from "/js/ui/widgets/icon.tsx";
import { resolveIconUrl } from "/js/ui/recipes/icon.ts";
import type { ElementSpec, StyleObject, WidgetTree } from "/js/ui/types.ts";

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

/** A window's geometry as plain px numbers — the inert payload of onGeometryChange. */
export interface WindowGeometry {
  x: number;
  y: number;
  w: number;
  h: number;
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
  // Initial top-left position (px). Honored when both are set, ahead of center /
  // cascade — for an app restoring a window's saved position from its own store
  // (e.g. stickies' VFS record), symmetric with the onGeometryChange {x,y} payload.
  // localStorage-backed geometry uses persistPosition instead.
  x?: number;
  y?: number;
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
  // A per-window accent override as an `R G B` triplet (e.g. "200 168 0"), set on
  // the frame as `--c-accent` so the border, drop shadow, titlebar pinstripe, and
  // close button all pick up that tone (every chrome callsite reads
  // `rgb(var(--c-accent) / α)`). Pass an accessor for a live recolor without
  // remounting — stickies drives it from the note's paper color, the v2 emotion
  // equivalent of v1's per-color `cb-window[app="stickies"] { --c-accent: … }`.
  accent?: string | (() => string);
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
  /** Active-only titlebar (v1 sticky note): while INACTIVE the window rolls its
   *  titlebar up by this many px — the WM shifts `top += N, height -= N` on
   *  deactivate (bottom edge pinned) and reverses it on activate, so the compact
   *  titlebar only shows while focused. Inert (a px number); the WM applies the
   *  geometry shift via the window handle. Omit for normal always-on titlebars. */
  inactiveRollupTop?: number;
  // Fired when the user COMMITS a drag (pointerup) or resize, with the window's
  // final geometry as plain numbers (px). The realm-safe replacement for an app
  // watching its own window's style — an app persists geometry from here (v1
  // stickies used a MutationObserver on style; impossible in a compartment).
  onGeometryChange?: (geo: WindowGeometry) => void;
  // Called with NO ARGS when the user mousedowns directly on the modal scrim.
  // Desktop modals only (modal: true, no sheet parent). Matches v1 dialog-host.js
  // backdrop-click dismiss. The MouseEvent is intentionally not forwarded.
  onScrimDismiss?: () => void;

  // Keyboard
  captureKeyboard?: boolean;
  /** Receives this window's resolved instanceKey once realized. An app registers
   *  its keyboard shortcuts via pc-os/keyboard `pushWindowHandler(key, fn)` using
   *  THIS key — the broker routes by the active window's instanceKey, never the
   *  appId, so a non-singleton window (whose key is auto-generated) needs it. */
  onInstanceKey?: (key: string) => void;

  // Body inset. Defaults to 8px (6px for utility windows). Set 0 for a full-bleed
  // body — editors (Text/Page) + content views whose own chrome (statusbar,
  // toolbar) should span edge-to-edge, matching v1's padding-less app bodies.
  bodyPadding?: number | string;

  style?: StyleObject;
  class?: string;
  children?: WidgetTree;
}

// Default window size if a caller forgets width/height (spec UI-primitives rule
// — warn + fall back to 600×420, matching v1 mountWindow). DEFAULT_W/H are
// re-exported for the widget's missing-dims warning.
export const DEFAULT_W = 600;
export const DEFAULT_H = 420;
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
  // Initial top-left position (px) from props.x/props.y, or null when unset.
  x: number | null;
  y: number | null;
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

let _idCounter = 0;
function freshId(): string {
  _idCounter += 1;
  return String(_idCounter);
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
  const sticky = props.sticky === true;
  // Sticky notes + utility windows share the compact 14px titlebar; a sticky is
  // additionally close-only — v1 hides minimize/maximize/collapse on a note, so
  // its only chrome control is the close button.
  const compact = utility || sticky;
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
    titlebarHeight: compact ? TITLEBAR_H_UTILITY : TITLEBAR_H,
    // Cluster subordinates (group, non-lead) drop close/min/max — matches v1.
    // Stickies are close-only (no minimize/maximize/collapse), like v1's note chrome.
    showClose: titlebar && props.noClose !== true && !isSubordinate(props),
    showMinimize: titlebar && props.noMinimize !== true && !isSubordinate(props) && !sticky,
    showMaximize: titlebar && props.noMaximize !== true && !isSubordinate(props) && !sticky,
    showCollapse: titlebar && props.noCollapse !== true && !sticky,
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
    x: typeof props.x === "number" ? props.x : null,
    y: typeof props.y === "number" ? props.y : null,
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

// ── Frame style ──────────────────────────────────────────────────────────────
// All chrome colors come from the `--cb-*` custom properties, which inherit
// through the shadow boundary from :root and are overridable per-app by
// AppRoot. We provide fallbacks via var(--cb-x, <token-default>) so a window
// renders correctly with no AppRoot override.
export function frameStyle(c: ResolvedChrome, callSite?: StyleObject): StyleObject {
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
    // ── Sticky notes (v1 stickies) ───────────────────────────────────────────
    // The compact titlebar shows ONLY while the note is focused — an inactive
    // sticky reads as quiet paper with no chrome (v1 `cb-window[app="stickies"]:
    // not(.active) cb-titlebar { display: none }`), its resize grip hides, and it
    // keeps full opacity (a background-band note must stay readable, so it skips
    // the generic inactive 0.92 dim above). Each rule out-specifies the plain
    // `&:not([data-active])` ones, so a sticky picks these instead.
    "&[data-sticky]:not([data-active])": { opacity: 1 },
    "&[data-sticky]:not([data-active]) [data-titlebar]": { display: "none" },
    "&[data-sticky]:not([data-active]) [data-wm-resize]": { opacity: 0, pointerEvents: "none" },
    // v1 punches the active note's pinstripe to 0.5 (vs the system 0.25) so the
    // paper accent reads as a clearly coloured header strip, not a faint wash
    // (style.css cb-window[app="stickies"].active cb-titlebar).
    "&[data-sticky] [data-titlebar]": {
      background:
        "repeating-linear-gradient(0deg, transparent 0px, transparent 1px, rgb(var(--c-accent) / 0.5) 1px, rgb(var(--c-accent) / 0.5) 2px)",
      // v1 deepens the sticky titlebar's bottom border (0.75 vs the system 0.55).
      borderBottomColor: "rgb(var(--c-accent) / 0.75)",
    },
    // Title pill — a SOLID light tint of the note's accent with full-strength accent
    // text, so the header sits inside the paper's colour family (v1 css/cb-window.css
    // cb-window[app="stickies"] .cb-title). Solid (not alpha) so the striped bar behind
    // doesn't bleed through and chew the title's contrast.
    "&[data-sticky] [data-title-label]": {
      background: "color-mix(in srgb, rgb(var(--c-accent)) 22%, white)",
      color: "rgb(var(--c-accent))",
    },
    // Close button — accent-tinted border + bg + X glyph (v1 cb-window[app="stickies"]
    // cb-close), so it reads as part of the note's colour family, not default chrome.
    "&[data-sticky] [data-chrome=\"close\"]": {
      borderColor: "rgb(var(--c-accent) / 0.75)",
      background: "color-mix(in srgb, rgb(var(--c-accent)) 18%, white)",
    },
    "&[data-sticky] [data-chrome=\"close\"]::after": { backgroundColor: "rgb(var(--c-accent))" },
    // Resize grip tinted to the note's accent (v1 --sticky-thumb = the full-strength
    // accent, e.g. #c8a800 for yellow). The grip's ::after reads var(--cb-resize-tint).
    "&[data-sticky]": { "--cb-resize-tint": "rgb(var(--c-accent))" },
    // Dark-mode colour-mix variants (v1 @media (prefers-color-scheme: dark) blocks).
    "@media (prefers-color-scheme: dark)": {
      "&[data-sticky] [data-title-label]": {
        background: "color-mix(in srgb, rgb(var(--c-accent)) 28%, black)",
        color: "color-mix(in srgb, rgb(var(--c-accent)) 60%, white)",
      },
      "&[data-sticky] [data-chrome=\"close\"]": {
        background: "color-mix(in srgb, rgb(var(--c-accent)) 28%, black)",
      },
    },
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
export function withWindowAttrs(spec: ElementSpec, extra: Record<string, string | undefined>): ElementSpec {
  return { ...spec, attrs: { ...spec.attrs, ...extra } };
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

// Build the window BODY spec — the scrollable content host inset by bodyPadding.
// Shared by the live Window() and the static windowPreview(). `bodyStyle` lets
// the static preview match v1's gallery body box (10px 12px padding + fg/0.85
// text) without changing the live window's app-body default inset.
export function renderBody(c: ResolvedChrome, props: WindowProps, bodyStyle?: StyleObject): ElementSpec {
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
  // Sticky notes share the utility window's compact 11px/12px chip.
  const compact = c.utility || c.sticky;
  // Queried host-side via [data-title-label], set directly on the Text JSX.
  return (
    <Text
      data-title-label=""
      style={{
        fontFamily: '"VT323", monospace',
        fontSize: compact ? "11px" : "16px",
        letterSpacing: "0.05em",
        textTransform: "uppercase",
        height: compact ? "12px" : "18px",
        lineHeight: compact ? "12px" : "18px",
        // Compact (sticky/utility) chip uses v1's tighter 0 6px (the 0 10px below was
        // 8px too wide on a note's title pill — v1 .cb-title sticky is 0 6px).
        padding: compact ? "0 6px" : "0 10px",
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

export function renderTitlebar(c: ResolvedChrome, props: WindowProps): ElementSpec {
  // Sticky notes share the utility window's compact button size + tight layout.
  const compact = c.utility || c.sticky;
  const sz = compact ? 8 : 11;
  const buttons: ElementSpec[] = [];
  // v1 layout: close/min/max clustered on the LEFT (6/20/34px; compact 4/14/24),
  // collapse on the RIGHT. The glyph for each is drawn by chromeGlyph().
  // Sticky's close sits at the normal 6px (v1 measured), not the utility 4px.
  if (c.showClose) buttons.push(chromeButton("close", { left: compact && !c.sticky ? "4px" : "6px" }, sz));
  if (c.showMinimize)
    buttons.push(chromeButton("minimize", { left: compact ? "14px" : "20px" }, sz));
  if (c.showMaximize)
    buttons.push(chromeButton("maximize", { left: compact ? "24px" : "34px" }, sz));
  if (c.showCollapse)
    buttons.push(chromeButton("collapse", { right: compact ? "4px" : "6px" }, sz));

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

export function renderResizeHandle(c: ResolvedChrome): ElementSpec {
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
