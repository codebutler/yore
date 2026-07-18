// sdk/platform/dom.ts — the node-handle primitive (#627 Phase 2, opener).
//
// #627's architecture: `sdk/platform/` is the ONLY layer allowed to touch the
// DOM; `sdk/gui/` (the toolkit) and every program above it compose platform
// primitives through OPAQUE HANDLES and never name a lib-dom type. This module
// is the first and most foundational primitive — the one the whole toolkit
// hangs off, since every widget is ultimately a styled element with children
// and event handlers.
//
// `El` wraps a single DOM element and exposes the exact, closed set of writes
// the toolkit's `Widget` base performs on it (inventoried from toolkit.ts: a
// style setter, class/attr/text mutators, child append, an auto-disposing
// event listener, and adopted-sheet plumbing). The toolkit's ~50 fluent style
// methods all funnel through `Widget.set()`, so routing that one method through
// `El.style()` moves the bulk of the toolkit's DOM writes behind this handle in
// a single move.
//
// TRANSITION NOTE (`raw`): the boundary is not enforced yet. `El.raw` exposes
// the underlying `HTMLElement` for the DOM-boundary code that hasn't migrated —
// the toolkit's own intricate bits (the pointer-drag loop, `getComputedStyle`,
// `getBoundingClientRect`), the widget subclasses that reach the native element
// (`Input`/`Canvas`/…), and the future-platform files (`surface.ts`,
// `window-surface.ts`, `menu.ts`, `gui-app.ts`) that read `widget.el`. Each of
// those is migrated in a later phase; `raw` shrinks to zero and is removed when
// the no-DOM gate flips `sdk/gui/` (Phase 6). Until then, `raw` keeps the tree
// green while the write path is rerouted through the handle.
//
// Named `El` (not `Node`) deliberately: this file compiles with the `dom` lib,
// where `Node` is a global DOM type — a class named `Node` here would shadow it.

export type Dispose = () => void;

// ── adopted micro-sheets ─────────────────────────────────────────────────
// The few CSS-only features inline styles can't express — `@keyframes`,
// pseudo-elements, and rules keyed on classes a DOM-owning module toggles.
// Moved here from toolkit.ts: constructing/adopting a `CSSStyleSheet` is a
// native capability, so it lives in platform. Keyed by css text; each sheet is
// constructed once and adopted at most once per shadow root (or the document,
// for body-mounted floaters).
const microSheets = new Map<string, CSSStyleSheet>();
const microAdopted = new WeakMap<Node, Set<string>>();

// Returns whether the sheet is (now) adopted into the element's root — false
// while the element hasn't landed in a shadow root / the document yet, so the
// caller knows to try again later (see `El.adoptWhenRooted`).
export function adoptMicroSheet(el: Element, css: string): boolean {
  const root = el.getRootNode();
  if (!(root instanceof ShadowRoot) && root !== document) return false;
  let seen = microAdopted.get(root);
  if (!seen) microAdopted.set(root, (seen = new Set()));
  if (seen.has(css)) return true;
  seen.add(css);
  let sheet = microSheets.get(css);
  if (!sheet) {
    sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    microSheets.set(css, sheet);
  }
  const target = root instanceof ShadowRoot ? root : document;
  target.adoptedStyleSheets = [...target.adoptedStyleSheets, sheet];
  return true;
}

// ── the node handle ──────────────────────────────────────────────────────
export class El {
  /** TRANSITIONAL raw element access — see the module header. Not part of the
   *  DOM-free contract; shrinks to zero across the port. New callers should use
   *  the methods below, never `raw`. */
  readonly raw: HTMLElement;

  constructor(tag: string) {
    this.raw = document.createElement(tag);
  }

  // ── styling ──
  /** Set an inline style property (or a `--custom` property — the toolkit's
   *  `--tk-v-*` state-value indirection sets those through here too). */
  style(prop: string, value: string): void {
    this.raw.style.setProperty(prop, value);
  }
  clearStyle(prop: string): void {
    this.raw.style.removeProperty(prop);
  }

  // ── text / classes / attributes ──
  text(s: string): void {
    this.raw.textContent = s;
  }
  addClass(c: string): void {
    this.raw.classList.add(c);
  }
  removeClass(c: string): void {
    this.raw.classList.remove(c);
  }
  toggleClass(c: string, on: boolean): void {
    this.raw.classList.toggle(c, on);
  }
  attr(name: string, value: string): void {
    this.raw.setAttribute(name, value);
  }
  removeAttr(name: string): void {
    this.raw.removeAttribute(name);
  }
  /** The `hidden` DOM property (bindHidden) — distinct from `display:none` so a
   *  later inline `display` can still win, matching the toolkit's intent. */
  setHidden(on: boolean): void {
    this.raw.hidden = on;
  }

  // ── structure ──
  append(child: El): void {
    this.raw.appendChild(child.raw);
  }
  remove(): void {
    this.raw.remove();
  }

  // ── events (caller owns the returned disposer) ──
  on(event: string, handler: (e: Event) => void): Dispose {
    this.raw.addEventListener(event, handler);
    return () => this.raw.removeEventListener(event, handler);
  }

  // ── adopted sheets ──
  /** Adopt a micro-sheet into this element's containing root right now; returns
   *  false if it hasn't landed in a shadow root / the document yet. */
  adopt(css: string): boolean {
    return adoptMicroSheet(this.raw, css);
  }
  /** Adopt a micro-sheet as soon as the element lands in a real root, retrying
   *  until it does (Chromium delivers an initial ResizeObserver callback even
   *  for a detached element, so a one-shot would miss widgets built detached —
   *  e.g. a modal built in a fragment then moved into its host). Owns the
   *  observer; the returned disposer stops it. */
  adoptWhenRooted(css: string): Dispose {
    const ro = new ResizeObserver(() => {
      if (adoptMicroSheet(this.raw, css)) ro.disconnect();
    });
    ro.observe(this.raw);
    return () => ro.disconnect();
  }
}

export function createEl(tag: string): El {
  return new El(tag);
}
