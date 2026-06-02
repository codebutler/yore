// Type surface for the vendored Solid bundle (/vendor/solid/solid.mjs), which
// ships as plain JS with no declarations. A tsconfig `paths` entry maps the
// bundle specifier here, so every consumer gets real generics — `createSignal`
// is `<T>(value: T) => Signal<T>`, not `any`. This removes the need for the
// per-file `Signal<T>` re-typing wrappers (and the bogus `pc-ui` re-export that
// existed only to hand Solid to SES compartments). Mirrors the export list of
// vendor/solid/entry.mjs; keep in sync if the vendored surface changes.

export type Accessor<T> = () => T;
export type Setter<T> = (value: T | ((prev: T) => T)) => T;
export type Signal<T> = [get: Accessor<T>, set: Setter<T>];

export interface SignalOptions<T> {
  equals?: false | ((prev: T, next: T) => boolean);
  name?: string;
}

export function createSignal<T>(): Signal<T | undefined>;
export function createSignal<T>(value: T, options?: SignalOptions<T>): Signal<T>;

export function createEffect<T>(fn: (prev: T | undefined) => T, value?: T): void;
export function createMemo<T>(
  fn: (prev: T | undefined) => T,
  value?: T,
  options?: SignalOptions<T>,
): Accessor<T>;
export function createRoot<T>(fn: (dispose: () => void) => T): T;
export function onCleanup(fn: () => void): void;
export function onMount(fn: () => void): void;
export function untrack<T>(fn: () => T): T;
export function batch<T>(fn: () => T): T;

export interface Context<T> {
  id: symbol;
  defaultValue: T;
}
export function createContext<T>(defaultValue?: T): Context<T | undefined>;
export function useContext<T>(context: Context<T>): T;

// Control-flow components. They return the renderer's opaque output (in this
// codebase, the inert spec tree the universal renderer produces); props are
// typed structurally so call sites stay checked.
export function For<T>(props: {
  each: readonly T[] | undefined | null | false;
  fallback?: unknown;
  children: (item: T, index: Accessor<number>) => unknown;
}): unknown;
export function Show<T>(props: {
  when: T | undefined | null | false;
  fallback?: unknown;
  keyed?: boolean;
  children: unknown | ((item: T) => unknown);
}): unknown;
export function Index<T>(props: {
  each: readonly T[] | undefined | null | false;
  fallback?: unknown;
  children: (item: Accessor<T>, index: number) => unknown;
}): unknown;
export function Switch(props: { fallback?: unknown; children: unknown }): unknown;
export function Match<T>(props: { when: T | undefined | null | false; children: unknown }): unknown;
export function ErrorBoundary(props: {
  fallback: unknown | ((err: unknown, reset: () => void) => unknown);
  children: unknown;
}): unknown;
export const Fragment: (props: { children?: unknown }) => unknown;

// Universal renderer factory (solid-js/universal). The host DOM renderer
// (js/lib/pc-ui-dom/renderer.ts) supplies the node operations and consumes the
// returned render/insert/effect API; a canvas backend would supply its own ops.
export interface RendererOptions<Node> {
  createElement(tag: string): Node;
  createTextNode(value: string): Node;
  replaceText(textNode: Node, value: string): void;
  insertNode(parent: Node, node: Node, anchor?: Node): void;
  removeNode(parent: Node, node: Node): void;
  setProperty(node: Node, name: string, value: unknown, prev?: unknown): void;
  isTextNode(node: Node): boolean;
  getParentNode(node: Node): Node | undefined;
  getFirstChild(node: Node): Node | undefined;
  getNextSibling(node: Node): Node | undefined;
}
export interface Renderer<Node> {
  render(code: () => unknown, element: Node): () => void;
  effect<T>(fn: (prev?: T) => T, init?: T): void;
  memo<T>(fn: () => T, equal?: boolean): Accessor<T>;
  createComponent<T>(Comp: (props: T) => unknown, props: T): unknown;
  createElement(tag: string): Node;
  createTextNode(value: string): Node;
  insertNode(parent: Node, node: Node, anchor?: Node): void;
  insert(parent: Node, accessor: unknown, marker?: Node | null): unknown;
  spread(node: Node, accessor: unknown, skipChildren?: boolean): void;
  setProp(node: Node, name: string, value: unknown, prev?: unknown): unknown;
  mergeProps(...sources: unknown[]): unknown;
  use(fn: (el: Node, arg: unknown) => unknown, element: Node, arg: unknown): unknown;
}
export function createRenderer<Node>(options: RendererOptions<Node>): Renderer<Node>;
