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

// Host-provided tooltip wiring. The toolkit can't import the host's tooltip
// module without coupling sdk/gui to the js/ tree, so the host registers one
// at boot (gui-app.ts) and `Widget.tooltip(text)` routes through it.
let tooltipProvider: ((el: HTMLElement, text: string) => void) | null = null;
export function setTooltipProvider(fn: (el: HTMLElement, text: string) => void): void {
  tooltipProvider = fn;
}

// Typed token colors → CSS values. Theme-driven, so dark mode flips for free.
export const accent = (a = 1): string => `rgb(var(--c-accent) / ${a})`;
export const fg = (a = 1): string => `rgb(var(--c-fg) / ${a})`;
export const warn = (a = 1): string => `rgb(var(--c-warn) / ${a})`;
export const bgButton = (): string => "var(--bg-button)";
export const bgInput = (): string => "var(--bg-input)";
export const bgWindow = (): string => "var(--bg-window)";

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
/* list row with a soft hover wash */
.tk-row:hover { background: rgb(var(--c-accent) / 0.06); }
/* an affordance that stays faint until its row is hovered (delete/due icons) */
.tk-row .tk-reveal { opacity: 0.35; }
.tk-row:hover .tk-reveal { opacity: 0.6; }
.tk-reveal:hover, .tk-reveal:focus-visible { opacity: 1 !important; }
/* text input focus ring (!important: the base border is set inline) */
.tk-input:focus { outline: none; border-color: rgb(var(--c-accent) / 0.8) !important; }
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
  borderTop(v: string): this {
    return this.set("border-top", `1px solid ${v}`);
  }
  borderBottom(v: string): this {
    return this.set("border-bottom", `1px solid ${v}`);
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
  flexRow(): this {
    this.set("display", "flex");
    return this.set("align-items", "center");
  }
  grow(n = 1): this {
    return this.set("flex", `${n} 1 0`);
  }
  h(px: number): this {
    return this.set("height", `${px}px`);
  }
  minW(px: number): this {
    return this.set("min-width", `${px}px`);
  }
  minH(px: number): this {
    return this.set("min-height", `${px}px`);
  }
  items(v: "start" | "center" | "end" | "stretch"): this {
    return this.set("align-items", v);
  }
  justify(v: "start" | "center" | "end" | "between"): this {
    return this.set("justify-content", v === "between" ? "space-between" : v);
  }
  opacity(n: number): this {
    return this.set("opacity", `${n}`);
  }
  scrollY(): this {
    this.set("overflow-y", "auto");
    return this.set("min-height", "0");
  }
  relative(): this {
    return this.set("position", "relative");
  }
  absolute(): this {
    return this.set("position", "absolute");
  }
  inset(px = 0): this {
    return this.set("inset", `${px}px`);
  }
  fill(): this {
    this.set("width", "100%");
    return this.set("height", "100%");
  }
  strike(): this {
    return this.set("text-decoration", "line-through");
  }
  italic(): this {
    return this.set("font-style", "italic");
  }
  noPointer(): this {
    return this.set("pointer-events", "none");
  }
  wrapAnywhere(): this {
    return this.set("overflow-wrap", "anywhere");
  }
  lineHeight(n: number): this {
    return this.set("line-height", `${n}`);
  }

  // ── events (auto-disposed) ──
  on(event: string, handler: (e: Event) => void): this {
    this.el.addEventListener(event, handler);
    this.disposers.push(() => this.el.removeEventListener(event, handler));
    return this;
  }
  onClick(fn: (e: MouseEvent) => void): this {
    return this.on("click", (e) => fn(e as MouseEvent));
  }
  /** Tie an external disposer (an effect, a subscription) to this widget's
   *  lifecycle — run when the widget is disposed. */
  own(d: Dispose): this {
    this.disposers.push(d);
    return this;
  }

  /** Set a DOM attribute (ARIA roles/labels, autocomplete, …). */
  attr(name: string, value: string): this {
    this.el.setAttribute(name, value);
    return this;
  }
  /** Attach a hover tooltip via the host-registered provider (see
   *  `setTooltipProvider`). No-op until a provider is registered, so the
   *  toolkit stays decoupled from any host tooltip implementation. */
  tooltip(text: string): this {
    tooltipProvider?.(this.el, text);
    return this;
  }
  /** Viewport coordinates to anchor a popup (menu/dialog) under this widget.
   *  The toolkit owns the DOM read so apps stay DOM-free. */
  anchor(): { x: number; y: number } {
    const r = this.el.getBoundingClientRect();
    return { x: r.left, y: r.bottom };
  }

  // ── pseudo-state behaviour (curated class — inline can't do :hover) ──
  interactive(): this {
    return this.cls("tk-interactive");
  }
  /** A list row: soft hover wash + the group for `.reveal()` children. */
  row(): this {
    return this.cls("tk-row");
  }
  /** An affordance that stays faint until its `.row()` ancestor is hovered. */
  reveal(): this {
    return this.cls("tk-reveal");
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
  /** Reactively drive one inline style property (e.g. a bespoke highlight the
   *  shared pseudo-state classes don't cover). */
  bindStyle(prop: string, src: ReadSignal<string>): this {
    this.disposers.push(
      effect(() => {
        this.el.style.setProperty(prop, src.get());
      }),
    );
    return this;
  }
  /** Show/hide reactively (toggles `display: none`). */
  bindVisible(src: ReadSignal<boolean>): this {
    this.disposers.push(
      effect(() => {
        this.el.style.display = src.get() ? "" : "none";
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

// A plain container (`<div>`) — layout via the fluent methods (flexRow/flexCol/…).
export class Box extends Widget {
  constructor() {
    super("div");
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
  /** Reactive pressed highlight (e.g. the pending operator). */
  active(src: ReadSignal<boolean>): this {
    return this.bindClass("tk-active", src);
  }
  disabled(on = true): this {
    (this.el as HTMLButtonElement).disabled = on;
    return this;
  }
  bindDisabled(src: ReadSignal<boolean>): this {
    return this.own(
      effect(() => {
        (this.el as HTMLButtonElement).disabled = src.get();
      }),
    );
  }
}

// A px-icon glyph (`<span class="px-icon px-NAME">`). icons.css is auto-adopted
// into every cb-window shadow root, so the glyph resolves without the app
// importing it.
export class Icon extends Widget {
  constructor(name: string) {
    super("span");
    this.el.classList.add("px-icon", `px-${name}`);
  }
  name(n: string): this {
    for (const c of [...this.el.classList]) {
      if (c.startsWith("px-") && c !== "px-icon") this.el.classList.remove(c);
    }
    this.el.classList.add(`px-${n}`);
    return this;
  }
  bindName(src: ReadSignal<string>): this {
    return this.own(effect(() => this.name(src.get())));
  }
}

export class Input extends Widget {
  constructor() {
    super("input");
    this.field.type = "text";
    this.cls("tk-input")
      .grow()
      .minW(0)
      .h(26)
      .boxBorder()
      .padX(8)
      .bg("var(--bg-input)")
      .color(fg())
      .border(accent(0.4))
      .size(16);
  }
  private get field(): HTMLInputElement {
    return this.el as HTMLInputElement;
  }
  placeholder(s: string): this {
    this.field.placeholder = s;
    return this;
  }
  value(s: string): this {
    this.field.value = s;
    return this;
  }
  getValue(): string {
    return this.field.value;
  }
  clear(): this {
    this.field.value = "";
    return this;
  }
  maxLen(n: number): this {
    this.field.maxLength = n;
    return this;
  }
  onInput(fn: (value: string) => void): this {
    return this.on("input", () => fn(this.field.value));
  }
  onEnter(fn: () => void): this {
    return this.on("keydown", (e) => {
      if ((e as KeyboardEvent).key === "Enter") {
        e.preventDefault();
        fn();
      }
    });
  }
  onEscape(fn: () => void): this {
    return this.on("keydown", (e) => {
      if ((e as KeyboardEvent).key === "Escape") {
        e.preventDefault();
        fn();
      }
    });
  }
  onBlur(fn: () => void): this {
    return this.on("blur", () => fn());
  }
  focus(): this {
    this.field.focus();
    return this;
  }
  /** Focus + caret-to-end on the next microtask (after the element mounts). */
  autofocus(): this {
    queueMicrotask(() => {
      this.field.focus();
      const v = this.field.value;
      this.field.setSelectionRange(v.length, v.length);
    });
    return this;
  }
}

// A reactive list: rebuilds its children whenever `items` changes. Simple
// rebuild-all (dispose old → render new) — fine for retained trees where the
// model is the source of truth; render() returns a fresh Widget per item.
export function each<T>(items: ReadSignal<T[]>, render: (item: T) => Widget): Box {
  const box = new Box();
  let current: Widget[] = [];
  box.own(
    effect(() => {
      const list = items.get();
      for (const w of current) w.dispose();
      current = list.map(render);
      for (const w of current) box.el.appendChild(w.el);
    }),
  );
  box.own(() => {
    for (const w of current) w.dispose();
  });
  return box;
}
