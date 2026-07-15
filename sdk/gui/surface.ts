// surface.ts — the toolkit's floating-layer primitive.
//
// A `Surface` is a `position: fixed` host element that lives in
// `document.body` (the existing floater convention — menus, dialogs, the
// slide-present overlay all mount there so they escape a window's stacking
// context / overflow clip) — UNLESS a native modal `<dialog>` is currently
// open, in which case it mounts INTO that dialog instead, matching
// js/menu.js's top-layer parenting (see the "Native-modal top-layer
// parenting" note below for the full rationale). `Popover` + `openPopover()`
// build a positioned, self-dismissing, animated floater ON that base, and
// `openMenu()` is a thin menu-shaped wrapper over it. This is the primitive
// that (Phase 4) is meant to absorb js/menu.js / js/dialog.js / js/tooltip.js
// — but this PR only ADDS the top-layer parenting (matching js/menu.js's
// existing behavior) and re-backs the toolkit `Select` dropdown onto it; it
// does NOT change those three modules' behavior.
//
// ── The document-level cascade problem (and the fix) ──
// A body-mounted floater built from toolkit widgets would lose the cascade:
// the toolkit's compiled `styleRule()` classes (hover/press/focus states,
// transitions) are wrapped in named `@layer`s, and pc's base.css arrives at
// the DOCUMENT level as UNLAYERED CSS — an unlayered rule beats every named
// `@layer` regardless of source order. So `base.css button:hover` would win
// over a Button's compiled `.tk-*` hover class, and the popover's content
// would render wrong. This is the SAME problem PR 1.0b solved for toolkit
// WINDOWS (`layeredBaseSheets()` / `LEGACY_BASE_LAYER` in js/app-styles.js):
// wrap base.css in `@layer legacy-base` (declared lowest-priority) so even the
// toolkit's lowest "base" layer outranks it.
//
// We reuse that exact fix by giving the popover content its OWN shadow root
// (on the fixed host) and adopting `layeredBaseSheets()` — the layered base
// files + the toolkit's shared styleRule sheet — into it, mirroring how a
// cb-window body adopts sheets. This has a second, deliberate benefit: the
// shadow root also SEALS the popover's content from page CSS, exactly like a
// cb-window shadow seals an app body. Theme tokens + cursor vars + the UI font
// inherit through the shadow for free (custom properties on :root inherit),
// so accent()/fg()/etc. resolve with no extra plumbing.
//
// sdk/gui stays decoupled from js/: the two js/ services this needs
// (layeredBaseSheets, the keyboard broker) are reached via runtime dynamic
// import() — the same seam CodeEditor uses for js/code-editor.js — so the
// static module graph has no sdk→js edge and pure bun tests import cleanly.

import { Box, Widget, Span, type ClickInfo } from "./toolkit.ts";

// Structural shapes for the two js/ services, so this file needs no DOM/js
// types statically (loaded via dynamic import at open time).
interface AppStylesModule {
  layeredBaseSheets(): Promise<CSSStyleSheet[]>;
}
interface KeyboardModule {
  pushHandler(name: string, handler: (e: KeyboardEvent) => boolean | void): () => void;
}

let appStylesPromise: Promise<AppStylesModule> | null = null;
function loadAppStyles(): Promise<AppStylesModule> {
  return (appStylesPromise ??= import("../../js/app-styles.js") as Promise<AppStylesModule>);
}
let keyboardPromise: Promise<KeyboardModule> | null = null;
function loadKeyboard(): Promise<KeyboardModule> {
  return (keyboardPromise ??= import("../../js/keyboard.js") as Promise<KeyboardModule>);
}

// ── Z-bands ──
// The cb-window z-index scheme (js/components/cb-window.js): desktop 10,
// sticky 50, windowBase 100, alwaysOnTop 700, modal 800, taskbar 1000.
// Popovers default to `modal` — the band js/window-manager/index.js documents
// as "start menu, context menus, toasts". That puts them above windowBase (the
// spec's floor) AND above always-on-top windows: an always-on-top window's
// live z counter runs ABOVE 700 (nextAlwaysOnTopZ), so an `alwaysOnTop`-band
// popover opened FROM one (Butler's model Select) would paint behind its own
// trigger window.
export type ZBand = "desktop" | "sticky" | "windowBase" | "alwaysOnTop" | "modal" | "taskbar";
export const Z_BANDS: Record<ZBand, number> = {
  desktop: 10,
  sticky: 50,
  windowBase: 100,
  alwaysOnTop: 700,
  modal: 800,
  taskbar: 1000,
};

// Min gap between the surface and any viewport edge after a flip/clamp —
// matches js/menu.js's EDGE_MARGIN so popovers and menus sit the same way.
export const EDGE_MARGIN = 8;

// ── Native-modal top-layer parenting ──
// A native `<dialog>` shown via `showModal()` (js/window-manager/dialog-host.js's
// `.cb-modal-host`, used for alert/confirm/prompt and every `modal: true`
// mountWindow window) promotes itself to the browser's TOP LAYER — a stacking
// context that sits above the entire rest of the page, z-index notwithstanding.
// A Surface mounted into `document.body` (the cb-window z-index scheme's own
// stacking context) can NEVER out-paint that, however high `z()` is set: the
// top layer wins unconditionally. Worse, `showModal()` makes everything
// OUTSIDE the topmost open dialog `inert` — a body-mounted popover wouldn't
// just render behind the modal, its rows would be unclickable too.
//
// js/menu.js solves this by parenting the menu INTO that same `<dialog>`
// (see its "Mount into the topmost open native <dialog>" comment) so the menu
// shares the dialog's own stacking context/top-layer promotion instead of
// competing with it from outside. Same fix here: `pickMountParent()` mirrors
// menu.js's exact selection — `document.querySelectorAll("dialog[open]")`
// (the plain `[open]` attribute, NOT `:modal` — a non-modal `<dialog>` also
// lives in normal flow with no top-layer promotion, but matching `[open]`
// is what menu.js does and there is no known caller that opens a non-modal
// `<dialog>` in this codebase, so matching it exactly preserves parity
// rather than second-guessing it), topmost = LAST in document order (a
// later dialog can only have opened after — and nested/stacked on top of —
// an earlier one).
//
// Inside a dialog the z-band constants are meaningless (the top layer is its
// own stacking context, unrelated to the document's), so a dialog-parented
// surface gets an explicit high z-index instead — 110000, the same constant
// js/menu.js / css/cb-menu.css use for a dialog-parented menu, so a popover
// and a menu opened from the same modal never fight each other.
//
// `position: fixed` still resolves viewport coordinates correctly once
// parented into the dialog: `.cb-modal-host` (css/cb-dialog.css) is
// `position: fixed; inset: 0` with NO `transform` — a `transform` on an
// ancestor is what would turn `position: fixed` into a self-relative
// containing block, and `.cb-modal-host` deliberately carries none (its
// child `cb-window` owns the fade-in `transform`, not the dialog itself) —
// so `computePlacement`'s viewport-relative math is unaffected by which
// element the surface is parented into.
//
// Dismiss-on-outside and Escape both keep working unmodified when parented:
// `showModal()`'s inertness applies to elements OUTSIDE the topmost dialog,
// not to the dialog or its descendants, so a click/keydown on our
// dialog-parented host still dispatches and bubbles/captures through
// `document` exactly as it would from `document.body` — `dismissOn`'s
// capture-phase `document` listeners see it either way. (Escape additionally
// interacts with the dialog's OWN native Esc-to-close: the keyboard broker's
// capture-phase `window` listener runs first and calls `preventDefault()`
// when a handler consumes the key, which suppresses the browser's dialog-close
// algorithm — the same mechanism js/menu.js already relies on for e.g. the
// Log Off panel's cb-select dropdown, so this is proven behavior, not new.)
//
// Reparenting is NOT wired to react to stacking changes after a surface
// opens (no MutationObserver on `dialog[open]`) — DELIBERATELY. A menu/popover
// is transient: it opens in response to a user gesture, and by that point
// whatever dialog is going to be open already is. There's no scenario where a
// dialog opens or closes WHILE an already-open popover needs to jump between
// body and a dialog — the popover closes (Escape/outside-click) well before
// any such churn could occur. js/menu.js makes the identical assumption.
const NATIVE_DIALOG_Z = 110000;

/** Pick the topmost element from a live `dialog[open]` collection — last in
 *  document order, mirroring js/menu.js. Generic + pure (no DOM types) so
 *  it's bun-testable with a plain array standing in for a NodeList. */
export function pickTopmostOpen<T>(openDialogs: ArrayLike<T>): T | undefined {
  return openDialogs.length ? openDialogs[openDialogs.length - 1] : undefined;
}

/** The element a floating layer should mount into right now: the topmost
 *  open native `<dialog>` if one exists (so the surface shares its top-layer
 *  promotion and escapes its inertness), else `document.body`. */
function pickMountParent(): Element {
  const openDialogs = document.querySelectorAll("dialog[open]");
  return pickTopmostOpen(openDialogs) ?? document.body;
}

export interface DismissOpts {
  /** Dismiss on a capture-phase pointerdown that lands OUTSIDE the surface
   *  (walking `composedPath()` so a click inside the shadow content, which
   *  retargets to the host, is correctly recognized as "inside"). */
  outside?: boolean;
  /** Dismiss on Escape, via the same capture-phase keyboard broker
   *  js/menu.js uses — so it closes the surface without also cancelling an
   *  active game/app (CLAUDE.md's focus-priority rule: the broker stack's
   *  top handler wins, and returning true consumes the key). */
  escape?: boolean;
}

// A floating layer host: a `position: fixed` element mounted in document.body,
// with a z-band, front-raise, and self-dismissal wiring. Popover builds on it;
// dialogs/tooltips can later too (Phase 4).
export class Surface extends Box {
  private _mounted = false;

  constructor() {
    super();
    this.el.style.position = "fixed";
    this.z(Z_BANDS.modal);
  }

  /** Set the surface's z-band (cb-window scheme). */
  band(b: ZBand): this {
    return this.z(Z_BANDS[b]);
  }

  /** Bring the surface to the front of its z-band by making it the last
   *  child of its current mount parent — same z-index resolves to DOM order,
   *  so a re-append paints it over earlier same-band siblings. Works whether
   *  that parent is `document.body` or a top-layer `<dialog>` (see the
   *  native-modal parenting note above). */
  raise(): this {
    const parent = this.el.parentNode;
    if (parent) parent.appendChild(this.el);
    return this;
  }

  /** Append the host to `document.body`, OR — if a native modal `<dialog>`
   *  is currently open — into that dialog instead, so the surface shares its
   *  top-layer stacking and isn't left inert outside it. See the
   *  native-modal top-layer parenting note above for the full rationale.
   *  Idempotent. Chosen once, at mount time — not re-evaluated later (the
   *  "no reparenting after open" assumption documented above). */
  mountToBody(): this {
    if (!this._mounted) {
      const parent = pickMountParent();
      parent.appendChild(this.el);
      if (parent !== document.body) {
        // Inside a dialog's own stacking context the cb-window z-index bands
        // are meaningless (see the note above) — force the same elevated
        // z-index js/menu.js/css/cb-menu.css use for a dialog-parented menu.
        this.el.style.zIndex = String(NATIVE_DIALOG_Z);
      }
      this._mounted = true;
    }
    return this;
  }

  /** Wire dismissal. `cb` runs on each requested trigger. All listeners are
   *  auto-removed when the surface is disposed (tracked via `own`). The
   *  outside-pointerdown listener is registered on the NEXT tick so the very
   *  click that opened the surface can't immediately dismiss it (js/menu.js
   *  does the same). */
  dismissOn(opts: DismissOpts, cb: () => void): this {
    if (opts.outside) {
      const onDown = (ev: Event) => {
        const path = (ev as PointerEvent).composedPath?.() ?? [];
        if (path.includes(this.el)) return; // inside the surface (through the shadow)
        cb();
      };
      const timer = setTimeout(() => {
        document.addEventListener("pointerdown", onDown, true);
      }, 0);
      this.own(() => {
        clearTimeout(timer);
        document.removeEventListener("pointerdown", onDown, true);
      });
    }
    if (opts.escape) {
      // The broker import resolves from cache (gui-app.ts statically imports
      // keyboard.js) — practically a microtask, so Escape is wired
      // immediately in every real run.
      let unregister: (() => void) | null = null;
      let cancelled = false;
      void loadKeyboard().then((kb) => {
        if (cancelled) return;
        unregister = kb.pushHandler("popover", (e) => {
          if (e.key === "Escape") {
            cb();
            return true; // consume — don't let the app's own Escape also fire
          }
        });
      });
      this.own(() => {
        cancelled = true;
        unregister?.();
      });
    }
    return this;
  }
}

// ── Positioning (pure) ──

export interface Bounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
export type Placement =
  | "bottom-start"
  | "bottom-end"
  | "top-start"
  | "right-start"
  | "left-start"
  | "center";

export interface Viewport {
  width: number;
  height: number;
}

/** Compute a surface's final `{ left, top }` given the anchor bounds, the
 *  measured surface size, and the viewport. Flips a vertical placement at the
 *  edge it would overflow (bottom-* ⇄ top-*), flips a horizontal placement
 *  (right-start ⇄ left-start), then clamps both axes to an `EDGE_MARGIN`
 *  gutter. Pure data in, pure data out — bun-testable, no DOM. */
export function computePlacement(
  anchor: Bounds,
  popW: number,
  popH: number,
  placement: Placement,
  vp: Viewport,
  margin = EDGE_MARGIN,
): { left: number; top: number } {
  let left: number;
  let top: number;

  const anchorW = anchor.right - anchor.left;

  switch (placement) {
    case "center":
      left = (vp.width - popW) / 2;
      top = (vp.height - popH) / 2;
      break;
    case "right-start":
      left = anchor.right;
      top = anchor.top;
      // Flip to the anchor's left if it would overflow the right edge.
      if (left + popW > vp.width - margin && anchor.left - popW >= margin) left = anchor.left - popW;
      break;
    case "left-start":
      left = anchor.left - popW;
      top = anchor.top;
      if (left < margin && anchor.right + popW <= vp.width - margin) left = anchor.right;
      break;
    case "top-start":
      left = anchor.left;
      top = anchor.top - popH;
      // Flip below if it would overflow the top edge and there's room below.
      if (top < margin && anchor.bottom + popH <= vp.height - margin) top = anchor.bottom;
      break;
    case "bottom-end":
    case "bottom-start":
    default:
      left = placement === "bottom-end" ? anchor.right - popW : anchor.left;
      top = anchor.bottom;
      // Flip above if it would overflow the bottom edge and there's room above.
      if (top + popH > vp.height - margin && anchor.top - popH >= margin) top = anchor.top - popH;
      break;
  }

  // For the horizontally-anchored placements keep left aligned to the anchor's
  // start; matchWidth callers rely on `anchorW` implicitly via popW.
  void anchorW;

  // Final clamp to the viewport gutter (a popup wider/taller than the viewport
  // pins to the top-left margin rather than centering off-screen).
  if (popW <= vp.width - 2 * margin) {
    left = Math.min(Math.max(left, margin), vp.width - popW - margin);
  } else {
    left = margin;
  }
  if (popH <= vp.height - 2 * margin) {
    top = Math.min(Math.max(top, margin), vp.height - popH - margin);
  } else {
    top = margin;
  }

  return { left, top };
}

// ── Popover ──

export interface PopoverOpts {
  /** Where to anchor from — plain data (a `ClickInfo` from an event, or a
   *  `Bounds`), never a held element reference. */
  anchor: ClickInfo | Bounds;
  /** The widget rendered inside the popover's sealed shadow content. */
  content: Widget;
  /** Placement, flipped at the viewport edge (default "bottom-start"). */
  placement?: Placement;
  /** Dropdown case: the popover's min-width is set to the anchor's width so
   *  it never renders narrower than its trigger. */
  matchWidth?: boolean;
  /** Z-band override (default "modal" — see the Z-bands note above). */
  band?: ZBand;
  /** Called once, when the popover is dismissed (outside click, Escape, or a
   *  programmatic `close()`). */
  onDismiss?: () => void;
}

export interface PopoverHandle {
  close(): void;
}

function toBounds(a: ClickInfo | Bounds): Bounds {
  return { left: a.left, top: a.top, right: a.right, bottom: a.bottom };
}

/** Open a positioned, self-dismissing, animated popover. Returns a handle
 *  whose `close()` runs the exit animation and tears everything down. */
export function openPopover(opts: PopoverOpts): PopoverHandle {
  const surface = new Surface();
  if (opts.band) surface.band(opts.band);
  const host = surface.el;
  host.style.transformOrigin = "top left";
  // Hidden (not opacity:0 — under prefers-reduced-motion `enter()` is a no-op
  // and an inline opacity would never be cleared, leaving the popover
  // permanently invisible) until sheets adopt + we position.
  host.style.visibility = "hidden";
  surface.mountToBody();

  // Content lives in a shadow root so the layered base + toolkit styleRule
  // sheets win the cascade over document-level unlayered base.css (see the
  // header comment), and so page CSS can't leak in.
  const shadow = host.attachShadow({ mode: "open" });
  shadow.appendChild(opts.content.el);
  // The surface owns the content's lifecycle: disposing the surface (close)
  // must cascade into the content widget so its effects/listeners — incl.
  // openMenu's broker-registered keyboard nav — are released, exactly like
  // Widget.child() would have wired it (appendChild alone doesn't).
  surface.own(() => opts.content.dispose());

  const anchor = toBounds(opts.anchor);
  let closed = false;

  const finalize = () => {
    surface.dispose(); // removes listeners (dismissOn) + the host element
  };

  const close = () => {
    if (closed) return;
    closed = true;
    // Exit motion (reduced-motion → jumps to the end state) then teardown.
    void surface.exit({ opacity: "0", transform: "scale(0.94)" }, 100).then(finalize);
    opts.onDismiss?.();
  };

  surface.dismissOn({ outside: true, escape: true }, close);

  void loadAppStyles().then((m) => m.layeredBaseSheets()).then((sheets) => {
    if (closed) return;
    shadow.adoptedStyleSheets = sheets;
    if (opts.matchWidth) host.style.minWidth = `${anchor.right - anchor.left}px`;
    // Transform-free measurement: the host may sit inside a scaled ancestor
    // stacking context, and it starts at scale(0.94) for the enter animation,
    // so getBoundingClientRect would report the wrong (pre-animation) size —
    // offsetWidth/Height are layout-based (see js/menu.js's identical note,
    // and adaptShadowCanvas's transform-free precedent).
    const popW = host.offsetWidth;
    const popH = host.offsetHeight;
    const placement = opts.placement ?? "bottom-start";
    const { left, top } = computePlacement(anchor, popW, popH, placement, {
      width: window.innerWidth,
      height: window.innerHeight,
    });
    host.style.left = `${left}px`;
    host.style.top = `${top}px`;
    host.style.visibility = "";
    // Match js/menu.js's open feel: scale(0.94)+fade → resting, ~100ms.
    surface.enter({ opacity: "0", transform: "scale(0.94)" }, 100);
  });

  return { close };
}

// ── Menu (thin wrapper over openPopover) ──

export interface MenuItem {
  label?: string;
  /** px- class rendered in the icon slot. */
  icon?: string;
  /** Activated on click. `run` is accepted as an alias (some callers name it
   *  that); `action` matches js/menu.js's field. */
  action?: () => void;
  run?: () => void;
  disabled?: boolean;
  separator?: boolean;
  /** A non-selectable section header row. */
  header?: string;
  /** Marks the row as the current selection (a subtle tint + check styling,
   *  matching cb-menu.css's `.is-current`). */
  current?: boolean;
  /** px- class rendered right-aligned in the row. */
  trailingIcon?: string;
}

export interface MenuOpts {
  anchor: ClickInfo | Bounds;
  items: MenuItem[];
  placement?: Placement;
  /** Dropdown case (Select): min-width = anchor width. Beyond js/menu.js's
   *  API, added so the toolkit Select — the mandatory first consumer — can
   *  size its dropdown to its trigger. */
  matchWidth?: boolean;
  band?: ZBand;
  onDismiss?: () => void;
}

// Glyph mask URLs resolved against THIS module (not the document base) so they
// work under the /pc/ subpath, mirroring css-import's url() absolutization.
const CHECK_ICON = new URL("../../img/icons/pixelarticons/check.svg", import.meta.url).href;

// Build the menu container widget (the cb-menu.css look, reproduced with
// toolkit fluent styling since the popover content is sealed in its own shadow
// and the OS menu chrome is Phase-4's to unify — this PR only needs it to look
// native/consistent). `activate(item)` is called on a leaf-row click.
function buildMenuContent(
  items: MenuItem[],
  activate: (item: MenuItem) => void,
): { container: Box; rows: { el: Box; item: MenuItem }[] } {
  const container = new Box()
    .flexCol()
    .minW(120)
    .boxBorder()
    .border(accentColor(0.55))
    .bg("var(--bg-window)")
    .shadow(`2px 2px 0 ${accentColor(0.2)}`)
    .font("'VT323', monospace")
    .size(14)
    .padY(2);

  const rows: { el: Box; item: MenuItem }[] = [];
  for (const item of items) {
    if (item.separator) {
      container.child(new Box().h(1).mY(2).bg(accentColor(0.35)));
      continue;
    }
    if (item.header != null) {
      container.child(
        new Box()
          .text(item.header)
          .padX(10)
          .padY(4)
          .size(11)
          .letterSpacing(0.05)
          .color(fgColor(0.55))
          .borderBottom(accentColor(0.4)),
      );
      continue;
    }
    const row = new Box().flexRow().gap(8).padX(10).padY(6).cursor("pointer").color(fgColor(0.85));
    if (item.icon) row.child(new Glyphish(item.icon).w(14).h(14).flexNone());
    row.child(new Span(item.label ?? "").grow());
    if (item.current) {
      row.bg(accentColor(0.18));
      row.child(new Glyphish(null, CHECK_ICON).w(14).h(14).flexNone().opacity(0.7));
    }
    if (item.trailingIcon) row.child(new Glyphish(item.trailingIcon).w(14).h(14).flexNone().opacity(0.55));
    if (item.disabled) {
      row.color(fgColor(0.35)).noPointer();
    } else {
      row.hover((s) => s.bg(accentColor(0.1)));
      row.on("pointerdown", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        activate(item);
      });
    }
    container.child(row);
    rows.push({ el: row, item });
  }
  return { container, rows };
}

// Local token/glyph helpers — kept here (not imported from toolkit's `accent`
// etc.) to avoid widening surface.ts's toolkit import surface; identical CSS.
function accentColor(a: number): string {
  return `rgb(var(--c-accent) / ${a})`;
}
function fgColor(a: number): string {
  return `rgb(var(--c-fg) / ${a})`;
}

// A tiny masked-glyph box: paints `pxClass` (a px- icon, via the css/icons.css
// mask classes adopted into the popover shadow) OR a direct mask `url`.
class Glyphish extends Box {
  constructor(pxClass: string | null, url?: string) {
    super();
    if (pxClass) this.cls("px-icon").cls(pxClass);
    if (url) {
      this.set("background-color", "currentColor");
      this.set("-webkit-mask", `url(${url}) center/contain no-repeat`);
      this.set("mask", `url(${url}) center/contain no-repeat`);
    }
  }
}

/** A menu-shaped popover: rows built from `items`, a leaf click fires its
 *  `action`/`run` and closes. Keyboard nav (arrows/Home/End/Enter/Space/Tab,
 *  Escape via dismissOn, hover-synced highlight) mirrors js/menu.js's
 *  context-menu-keyboard.js; typeahead and submenus are NOT ported (Phase 4). */
export function openMenu(opts: MenuOpts): PopoverHandle {
  let handle: PopoverHandle;
  const activate = (item: MenuItem) => {
    handle.close();
    (item.action ?? item.run)?.();
  };
  const { container, rows } = buildMenuContent(opts.items, activate);
  handle = openPopover({
    anchor: opts.anchor,
    content: container,
    placement: opts.placement,
    matchWidth: opts.matchWidth,
    band: opts.band,
    onDismiss: opts.onDismiss,
  });

  // Keyboard nav over the enabled leaf rows, mirroring js/menu.js's
  // context-menu-keyboard.js: arrows wrap, Home/End jump, Enter/Space
  // activate, Tab closes, hover syncs the highlight so pointer and keyboard
  // never disagree. (Escape rides dismissOn's broker handler, registered
  // below this one on the stack, so unhandled keys fall through to it.
  // Typeahead + submenus are NOT ported — deferred to Phase 4.) The
  // highlight paints via inline background (inline beats the compiled hover
  // class), matching cb-menu.css's `.is-highlighted` tint.
  const navRows = rows.filter((r) => !r.item.disabled && r.item.header == null);
  if (navRows.length) {
    // Start on the current item if any (menu.js's initial highlight), else
    // the first row.
    let idx = Math.max(0, navRows.findIndex((r) => r.item.current));
    const paint = () => {
      navRows.forEach((r, i) => {
        r.el.el.style.background =
          i === idx ? accentColor(0.32) : r.item.current ? accentColor(0.18) : "";
      });
    };
    paint();
    navRows.forEach((r, i) => {
      r.el.on("mousemove", () => {
        if (idx !== i) {
          idx = i;
          paint();
        }
      });
    });
    void loadKeyboard().then((kb) => {
      const off = kb.pushHandler("popover-nav", (e) => {
        if (e.key === "ArrowDown") {
          idx = (idx + 1) % navRows.length;
          paint();
          return true;
        }
        if (e.key === "ArrowUp") {
          idx = (idx - 1 + navRows.length) % navRows.length;
          paint();
          return true;
        }
        if (e.key === "Home") {
          idx = 0;
          paint();
          return true;
        }
        if (e.key === "End") {
          idx = navRows.length - 1;
          paint();
          return true;
        }
        if (e.key === "Enter" || e.key === " ") {
          activate(navRows[idx].item);
          return true;
        }
        if (e.key === "Tab") {
          handle.close();
          return true;
        }
      });
      container.own(off);
    });
  }

  return handle;
}
