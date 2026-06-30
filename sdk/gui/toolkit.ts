// toolkit.ts — a GPUI-style typed fluent widget toolkit that builds real DOM.
//
// There is NO CSS in app or widget code: styling is expressed as typed fluent
// methods (`.bg(accent(.12))`, `.padX(12)`, `.rounded()`), GPUI-style. The
// toolkit resolves them:
//   • static props      → inline (el.style)
//   • pseudo-state look  → a tiny curated class from TK_CSS, because inline
//     styles can't express :hover/:active/:focus. TK_CSS is the ONLY CSS in the
//     system, adopted once per window into its shadow root.
// Reactivity is the TC39-shaped signal seam (reactive.ts), re-exported so apps
// import only the toolkit. Model: Solid-style fine-grained + retained tree.
//
// The toolkit talks to the DOM directly — widgets own their element. The single
// seam to the host window is `WindowChrome` (mount root + title + key routing),
// which the app fills from its cb-window; the toolkit never imports app chrome.

import { effect, type ReadSignal } from "./reactive.ts";

export { signal, computed, effect } from "./reactive.ts";
export type { Signal, ReadSignal } from "./reactive.ts";

type Dispose = () => void;

// Typed token colors → CSS values. Theme-driven, so dark mode flips for free.
export const accent = (a = 1): string => `rgb(var(--c-accent) / ${a})`;
export const fg = (a = 1): string => `rgb(var(--c-fg) / ${a})`;
export const bgButton = (): string => "var(--bg-button)";

export interface KeyInfo {
  readonly key: string;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly alt: boolean;
}

// The seam between the toolkit and the host window. The app builds one from its
// cb-window: `root` is where the widget tree mounts (a shadow-root element),
// `setTitle` retitles the window, `onKey` registers a window-level key handler.
export interface WindowChrome {
  readonly root: HTMLElement;
  setTitle(title: string): void;
  onKey(handler: (e: KeyInfo) => boolean | void): void;
}

// The only CSS in the system: pseudo-state *behaviour* and the reactive active
// flag — the things inline styles can't reach. Curated, token-based, adopted
// once per window. Everything else is inline.
const TK_CSS = `
.tk-interactive:hover { background: rgb(var(--c-accent) / 0.12); }
.tk-interactive:active { background: rgb(var(--c-accent) / 0.22); }
.tk-interactive:focus-visible { outline: 2px solid rgb(var(--c-accent)); outline-offset: -2px; }
.tk-active { background: rgb(var(--c-accent) / 0.45) !important; }
`;

let tkSheet: CSSStyleSheet | null = null;
function installToolkitCss(root: HTMLElement): void {
  if (!tkSheet) {
    tkSheet = new CSSStyleSheet();
    tkSheet.replaceSync(TK_CSS);
  }
  // adoptedStyleSheets lives on the ShadowRoot/Document, not the element.
  const target = root.getRootNode() as ShadowRoot | Document;
  if (!target.adoptedStyleSheets.includes(tkSheet)) {
    target.adoptedStyleSheets = [...target.adoptedStyleSheets, tkSheet];
  }
}

class Widget {
  readonly el: HTMLElement;
  protected disposers: Dispose[] = [];

  constructor(tag: string) {
    this.el = document.createElement(tag);
  }

  // ── structure ──
  text(s: string): this {
    this.el.textContent = s;
    return this;
  }
  // Append a child and KEEP THE CHAIN (returns the parent, GPUI-style) so a
  // whole subtree is one declarative expression — no imperative `parent.add(x)`
  // statements. `children` maps a list inline (the keypad is `.children(...)`).
  child(w: Widget): this {
    this.el.appendChild(w.el);
    this.disposers.push(() => w.dispose());
    return this;
  }
  children(ws: Widget[]): this {
    for (const w of ws) this.child(w);
    return this;
  }
  cls(name: string): this {
    this.el.classList.add(name);
    return this;
  }

  // ── conditional builder steps (GPUI's Styled::when / when_some) ──
  // Keep declarative chains in one expression instead of breaking out into
  // imperative `if (cond) widget.foo()` statements.
  when(cond: boolean, fn: (w: this) => void): this {
    if (cond) fn(this);
    return this;
  }
  whenSome<T>(value: T | null | undefined, fn: (w: this, value: T) => void): this {
    if (value != null) fn(this, value);
    return this;
  }

  // ── GPUI-style styling → inline ──
  private set(prop: string, value: string): this {
    this.el.style.setProperty(prop, value);
    return this;
  }
  bg(v: string): this {
    return this.set("background", v);
  }
  color(v: string): this {
    return this.set("color", v);
  }
  border(v: string): this {
    return this.set("border", `1px solid ${v}`);
  }
  rounded(px = 2): this {
    return this.set("border-radius", `${px}px`);
  }
  p(px: number): this {
    return this.set("padding", `${px}px`);
  }
  padX(px: number): this {
    return this.set("padding-inline", `${px}px`);
  }
  padY(px: number): this {
    return this.set("padding-block", `${px}px`);
  }
  gap(px: number): this {
    return this.set("gap", `${px}px`);
  }
  w(px: number): this {
    return this.set("width", `${px}px`);
  }
  size(px: number): this {
    return this.set("font-size", `${px}px`);
  }
  weight(n: number): this {
    return this.set("font-weight", `${n}`);
  }
  align(a: "left" | "right" | "center"): this {
    return this.set("text-align", a);
  }
  font(family: string): this {
    return this.set("font-family", family);
  }
  cursor(name: string): this {
    return this.set("cursor", `var(--cursor-${name})`);
  }
  flexCol(): this {
    this.set("display", "flex");
    return this.set("flex-direction", "column");
  }
  cols(n: number): this {
    this.set("display", "grid");
    return this.set("grid-template-columns", `repeat(${n}, 1fr)`);
  }
  colSpan(n: number): this {
    return this.set("grid-column", `span ${n}`);
  }
  boxBorder(): this {
    return this.set("box-sizing", "border-box");
  }
  nowrap(): this {
    this.set("white-space", "nowrap");
    return this.set("overflow", "hidden");
  }

  // ── pseudo-state behaviour (curated class — inline can't do :hover) ──
  interactive(): this {
    return this.cls("tk-interactive");
  }

  // ── reactivity (Solid model: fine-grained, retained) ──
  bindText(src: ReadSignal<string>): this {
    this.disposers.push(
      effect(() => {
        this.el.textContent = src.get();
      }),
    );
    return this;
  }
  bindClass(name: string, src: ReadSignal<boolean>): this {
    this.disposers.push(
      effect(() => {
        this.el.classList.toggle(name, src.get());
      }),
    );
    return this;
  }

  dispose(): void {
    for (const d of this.disposers) d();
    this.disposers = [];
    this.el.remove();
  }
}

export class Window extends Widget {
  constructor(private chrome: WindowChrome) {
    super("div");
    installToolkitCss(chrome.root); // TK_CSS once per window root
    chrome.root.appendChild(this.el);
  }
  title(t: string): this {
    this.chrome.setTitle(t);
    return this;
  }
  onKey(handler: (e: KeyInfo) => boolean | void): this {
    this.chrome.onKey(handler);
    return this;
  }
}

export class Label extends Widget {
  constructor() {
    super("div");
  }
}

export class Grid extends Widget {
  constructor() {
    super("div");
  }
}

export class Button extends Widget {
  constructor(label?: string) {
    super("button");
    // Built-in look — typed methods only, no CSS in this widget.
    this.font("inherit")
      .bg(bgButton())
      .color(fg(0.9))
      .border(accent(0.4))
      .rounded(2)
      .padX(12)
      .padY(8)
      .cursor("pointer")
      .interactive(); // hover / active / focus behaviour
    if (label != null) this.text(label);
  }
  primary(): this {
    return this.bg(accent(0.16)).weight(600);
  }
  onClick(fn: () => void): this {
    const handler = (): void => fn();
    this.el.addEventListener("click", handler);
    this.disposers.push(() => this.el.removeEventListener("click", handler));
    return this;
  }
  /** Reactive pressed highlight (e.g. the pending operator). */
  active(src: ReadSignal<boolean>): this {
    return this.bindClass("tk-active", src);
  }
}
