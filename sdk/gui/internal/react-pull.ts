// react-pull.ts — the React side of the toolkit's pull-style APIs: a widget
// that asks its program for content when it needs it (a list's rows as they
// come into view, a layout's panes as they first show) instead of taking
// children. sdk/gui/react.ts builds its components on these hooks.
//
// The widget hands over an empty widget (a row, a pane box); the tree keeps
// it in a `PulledWidgets` store and renders that widget's content into it
// with a portal (react-host.ts `createHostPortal`), so the content is part of
// the app's tree: its context, its state, its commit. When the widget takes
// it back (a row scrolled away, a key left the list), the store forgets it,
// the next render drops its portal, and the commit after that disposes it
// (when it is the tree's to dispose).
//
// Timing: a pull API is driven from a layout effect, never from the render
// (a widget answers `rowKeys` by asking for rows at once, and the render
// phase must not set state). Content the widget asks for then arrives in a
// second synchronous commit: it is in place when `root.render`, or the
// toolkit event that asked, returns.

import { useLayoutEffect, useRef, useState, type RefObject } from "../../../vendor/react/react.mjs";
import { applyWidgetProps, runAsEvent, type HostProps } from "./react-host.ts";
import type { Widget } from "./widgets/widget.ts";

/** What a list row stands for: its item's key. */
export type RowKey = string | number;

/** A row a list asks for or gives back. */
export interface RowRequest {
  readonly key: RowKey;
  readonly index: number;
  readonly row: Widget;
}

/**
 * The rows-by-key API Repeater, ListView and Select share: the list holds
 * keys, asks for a row whenever one comes into view and gives it back when
 * it leaves, and keeps its pick by key.
 */
export interface RowsSurface {
  rowKeys(keys: readonly RowKey[]): unknown;
  spliceRowKeys(at: number, removed: number, keys: readonly RowKey[], expected: number): unknown;
  getRowKeys(): readonly RowKey[];
  onRowNeeded(handler: (request: RowRequest) => void): unknown;
  onRowReleased(handler: (request: RowRequest) => void): unknown;
  selectedKey(key: RowKey | null): unknown;
  getSelectedKey(): RowKey | null;
  onSelectionChange(handler: (index: number | null) => void): unknown;
}

/** One widget a pull API handed over, and the key it stands for. */
export interface PulledWidget {
  /** The portal's key: one per hand-over, so a widget asked for again is a
   *  new portal with fresh state. */
  readonly id: string;
  readonly widget: Widget;
  readonly key: RowKey;
}

interface Retired {
  readonly widget: Widget;
  /** The render count when it left: the first render after it no longer
   *  shows it, so the commit of any later render has removed its portal. */
  readonly after: number;
}

/** The widgets a pull API has handed the tree, until it takes them back. */
export class PulledWidgets {
  readonly #live = new Map<Widget, PulledWidget>();
  readonly #retired: Retired[] = [];
  readonly #changed: () => void;
  #next = 0;
  #renders = 0;

  constructor(changed: () => void) {
    this.#changed = changed;
  }

  /** A widget handed over for `key`. */
  add(widget: Widget, key: RowKey): void {
    this.#live.set(widget, { id: String(this.#next++), widget, key });
    this.#changed();
  }

  /** The widget went back. `dispose`: it is the tree's to dispose, once
   *  its portal is gone. */
  remove(widget: Widget, dispose: boolean): void {
    if (!this.#live.delete(widget)) return;
    if (dispose) this.#retired.push({ widget, after: this.#renders });
    this.#changed();
  }

  /** The widget handed over for `key`, if one is live. */
  byKey(key: RowKey): Widget | null {
    for (const entry of this.#live.values()) if (entry.key === key) return entry.widget;
    return null;
  }

  /** What the render shows: every live widget, in hand-over order. */
  render(): readonly PulledWidget[] {
    this.#renders++;
    return [...this.#live.values()];
  }

  /** The live hand-overs (for an effect). */
  live(): readonly PulledWidget[] {
    return [...this.#live.values()];
  }

  /** After a commit: disposes the retired widgets no portal shows any more. */
  sweep(): void {
    for (let i = this.#retired.length - 1; i >= 0; i--) {
      const retired = this.#retired[i];
      if (!retired || retired.after >= this.#renders) continue;
      this.#retired.splice(i, 1);
      retired.widget.dispose();
    }
  }

  /** The tree is going: disposes every retired widget now. */
  disposeRetired(): void {
    for (const { widget } of this.#retired.splice(0)) widget.dispose();
  }
}

/** A store of pulled widgets whose changes re-render the component. */
export function usePulledWidgets(): PulledWidgets {
  const [, setTick] = useState(0);
  const [store] = useState(
    () =>
      new PulledWidgets(() => {
        setTick((n) => n + 1);
      }),
  );
  useLayoutEffect(() => {
    store.sweep();
  });
  useLayoutEffect(
    () => () => {
      store.disposeRetired();
    },
    [store],
  );
  return store;
}

/** A ref the caller's own `ref` prop (object or callback) also gets. */
export function useMergedRef<W>(
  outer: RefObject<W | null> | ((widget: W | null) => void) | undefined,
): { readonly inner: RefObject<W | null>; readonly callback: (widget: W | null) => void } {
  const inner = useRef<W | null>(null);
  const outerRef = useRef(outer);
  outerRef.current = outer;
  const [callback] = useState(() => (widget: W | null) => {
    inner.current = widget;
    const target = outerRef.current;
    if (typeof target === "function") target(widget);
    else if (target) target.current = widget;
  });
  return { inner, callback };
}

/** The one splice that turns `old` into `next`: what lies between their
 *  common start and common end. */
export function keySplice(
  old: readonly RowKey[],
  next: readonly RowKey[],
): { at: number; removed: number; keys: readonly RowKey[] } | null {
  let start = 0;
  const shortest = Math.min(old.length, next.length);
  while (start < shortest && old[start] === next[start]) start++;
  if (start === old.length && start === next.length) return null;
  let end = 0;
  while (end < shortest - start && old[old.length - 1 - end] === next[next.length - 1 - end]) end++;
  return {
    at: start,
    removed: old.length - start - end,
    keys: next.slice(start, next.length - end),
  };
}

/** What `useRows` drives a list with, each render. */
export interface RowsInput {
  readonly keys: readonly RowKey[];
  /** The pick (undefined: the list's own). Applied when it changes. */
  readonly selectedKey: RowKey | null | undefined;
  readonly onSelectionChange: ((key: RowKey | null) => void) | undefined;
  /** Props for each row widget itself. */
  readonly rowProps: HostProps | undefined;
}

/**
 * Drives a list's rows by key from React: sends the keys (one splice for a
 * change in one place), applies the pick, and keeps every row the list hands
 * over in the returned store until the list takes it back.
 */
export function useRows(
  list: RefObject<(Widget & RowsSurface) | null>,
  input: RowsInput,
): PulledWidgets {
  const store = usePulledWidgets();
  const state = useRef<{
    subscribed: Widget | null;
    alive: boolean;
    sent: readonly RowKey[] | null;
    selected: RowKey | null | undefined;
  }>({ subscribed: null, alive: true, sent: null, selected: undefined });
  const latest = useRef(input);
  latest.current = input;

  useLayoutEffect(() => {
    const widget = list.current;
    if (!widget) return;
    const own = state.current;
    if (own.subscribed !== widget) {
      own.subscribed = widget;
      widget.onRowNeeded(({ key, row }) => {
        if (!own.alive) return;
        runAsEvent(() => {
          store.add(row, key);
        });
      });
      widget.onRowReleased(({ row }) => {
        if (!own.alive) return;
        runAsEvent(() => {
          store.remove(row, true);
        });
      });
      widget.onSelectionChange(() => {
        if (!own.alive) return;
        const key = widget.getSelectedKey();
        runAsEvent(() => {
          latest.current.onSelectionChange?.(key);
        });
      });
    }
    const { keys, selectedKey, rowProps } = latest.current;
    const sent = own.sent;
    if (!sent || sent.length !== keys.length || keys.some((key, i) => key !== sent[i])) {
      own.sent = [...keys];
      const splice =
        sent && widget.getRowKeys().length === sent.length ? keySplice(sent, keys) : null;
      if (!splice) widget.rowKeys(keys);
      else
        try {
          widget.spliceRowKeys(splice.at, splice.removed, splice.keys, sent?.length ?? 0);
        } catch {
          // Someone else changed the list's keys since: send them whole.
          widget.rowKeys(keys);
        }
    }
    if (selectedKey !== undefined && !Object.is(selectedKey, own.selected)) {
      own.selected = selectedKey;
      if (!Object.is(widget.getSelectedKey(), selectedKey)) widget.selectedKey(selectedKey);
    }
    if (rowProps) for (const { widget: row } of store.live()) applyWidgetProps(row, rowProps);
  });
  useLayoutEffect(
    () => () => {
      state.current.alive = false;
    },
    [],
  );
  return store;
}

/**
 * Resolves a widget's named slots once it exists: each resolver runs once
 * per widget, the first time its name is `wanted`, and returns the widget
 * that slot's content renders into.
 */
export function useSlots<W extends Widget>(
  ref: RefObject<W | null>,
  resolvers: Readonly<Record<string, (widget: W) => Widget>>,
  wanted: readonly string[],
): ReadonlyMap<string, Widget> {
  const [slots, setSlots] = useState<{ owner: W | null; map: ReadonlyMap<string, Widget> }>({
    owner: null,
    map: new Map(),
  });
  useLayoutEffect(() => {
    const widget = ref.current;
    if (!widget) return;
    const map = new Map(slots.owner === widget ? slots.map : []);
    let changed = slots.owner !== widget;
    for (const name of wanted) {
      const resolve = resolvers[name];
      if (map.has(name) || !resolve) continue;
      map.set(name, resolve(widget));
      changed = true;
    }
    if (changed) setSlots({ owner: widget, map });
  });
  return slots.map;
}
