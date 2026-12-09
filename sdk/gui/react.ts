// react.ts — React bindings for the toolkit: write a view as React components
// and JSX over the same widgets fluent code builds. TypeScript only: a Wren
// program has the toolkit itself, so this module is not a Wren service.
//
// A host component is a widget class (`host(Button)`); its props are the
// class's own fluent API, typed from the class:
//
//   <Button args={["Add"]} look="standard" enabled={text !== ""} onClick={add} />
//
//   - `args` — the constructor's arguments, read once when the widget is made.
//   - `onX={fn}` — the widget's `onX(fn)` event; a new function each render is
//     fine (the host subscribes once and calls the current one).
//   - any other prop — the fluent setter of that name: `true` calls a
//     no-argument modifier (`grow`, `flexCol`), a tuple is a setter's several
//     arguments (`move={[10, 20]}`), anything else its one argument. A no-
//     argument modifier is a mount-time setting: setting it later applies it,
//     and nothing takes it off again.
//   - `ref` — the widget itself, for the imperative calls a prop cannot say
//     (`focus()`).
//
// A JSX file is a `.tsx` that imports `h` (and `Fragment` to group elements
// with no widget of their own) from here. Write `<Fragment>…</Fragment>`: the
// `<>…</>` shorthand compiles too, but the linter does not count it as a use
// of the `Fragment` import. The transpiler turns JSX into `h(…)` calls
// (classic runtime), and the typecheck gate allows JSX only in files that
// import this module. Render with
// `createRoot(box).render(<App />)` inside a toolkit window's build; the
// widgets are in place when `render` returns.
//
// @example
// ```ts
// import { Box, Button, Text, createRoot, h, useState } from "../../sdk/gui/react.ts";
// import { Box as BoxWidget } from "../../sdk/gui/toolkit.ts";
// function Counter() {
//   const [n, setN] = useState(0);
//   return h(Box, { flexCol: true, gap: 6 },
//     h(Text, null, `${n} clicks`),
//     h(Button, { args: ["Click"], onClick: () => setN(n + 1) }));
// }
// const content = new BoxWidget();
// createRoot(content).render(h(Counter, null));
// ```

import {
  createElement,
  Fragment,
  useLayoutEffect,
  useRef,
  type FunctionComponent,
  type Key,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "../../vendor/react/react.mjs";
import {
  createHostPortal,
  createHostRoot,
  registerHostSpec,
  runAsEvent,
  type HostProps,
  type HostRoot,
  type HostSpec,
} from "./internal/react-host.ts";
import {
  useMergedRef,
  usePulledWidgets,
  useRows,
  useSlots,
  type RowKey,
  type RowsSurface,
} from "./internal/react-pull.ts";
import { Artboard as ArtboardWidget } from "./internal/widgets/artboard.ts";
import {
  DockLayout as DockLayoutWidget,
  type DockPanelSpec,
} from "./internal/widgets/dock-layout.ts";
import { DocumentLayout as DocumentLayoutWidget } from "./internal/widgets/document-layout.ts";
import type { DocumentLayoutTab } from "./internal/widgets/document-tab-row.ts";
import {
  ListDetail as ListDetailWidget,
  type ListDetailOptions,
} from "./internal/widgets/list-detail.ts";
import { ListView as ListViewWidget } from "./internal/widgets/list-view.ts";
import { Repeater as RepeaterWidget } from "./internal/widgets/repeater.ts";
import { Select as SelectWidget } from "./internal/widgets/select.ts";
import {
  SplitView as SplitViewWidget,
  type SplitViewOptions,
} from "./internal/widgets/split-view.ts";
import { TabbedPane as TabbedPaneWidget } from "./internal/widgets/tabbed-pane.ts";
import { Box as BoxWidget } from "./internal/widgets/box.ts";
import { Button as ButtonWidget } from "./internal/widgets/button.ts";
import { Checkbox as CheckboxWidget } from "./internal/widgets/checkbox.ts";
import { Input as InputWidget } from "./internal/widgets/input.ts";
import { Segmented as SegmentedWidget } from "./internal/widgets/segmented.ts";
import { Spacer as SpacerWidget } from "./internal/widgets/spacer.ts";
import { Text as TextWidget } from "./internal/widgets/text.ts";
import type { Widget } from "./internal/widgets/widget.ts";
import { StatusBar as StatusBarWidget } from "./internal/widgets/status-bar.ts";

export {
  createContext,
  Fragment,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "../../vendor/react/react.mjs";
export type { RowKey } from "./internal/react-pull.ts";
export type {
  Context,
  Dispatch,
  FunctionComponent,
  Key,
  ReactElement,
  ReactNode,
  RefObject,
  SetStateAction,
} from "../../vendor/react/react.mjs";

// ── Props, typed from a widget class ──────────────────────────────────────

/** Methods that are not settings: they build, mount or act. */
type NotProps =
  | "child"
  | "children"
  | "addChildren"
  | "replaceChildren"
  | "dispose"
  | "own"
  | "print"
  | "focus"
  | "blur"
  | "measure"
  | "rect"
  | "scrollIntoView"
  | "bringToFront"
  | "sendToBack"
  | `bind${string}`
  | `get${string}`
  | `is${string}`;

/** Names of `W`'s events: `onX(handler)` returning the widget. */
type EventKeys<W> = {
  [K in keyof W]: K extends `on${infer Rest}`
    ? Rest extends Capitalize<Rest>
      ? W[K] extends (handler: infer F) => W
        ? F extends (...args: never[]) => unknown
          ? K
          : never
        : never
      : never
    : never;
}[keyof W];

/** What a setter's prop takes, from its parameters. */
type SetterValue<A extends readonly unknown[]> = A extends readonly []
  ? true
  : A extends readonly [unknown, unknown, ...unknown[]]
    ? A
    : A extends readonly [infer X, ...unknown[]]
      ? X
      : A extends readonly [(infer X)?, ...unknown[]]
        ? X | true
        : never;

/** Names of `W`'s fluent setters: methods returning the widget. */
type SetterKeys<W> = {
  [K in keyof W]: K extends NotProps | EventKeys<W>
    ? never
    : W[K] extends (...args: infer A) => W
      ? A extends readonly unknown[]
        ? K
        : never
      : never;
}[keyof W];

/** The props a widget class's host component takes. */
export type WidgetProps<W> = {
  [K in SetterKeys<W>]?: W[K] extends (...args: infer A) => W ? SetterValue<A> : never;
} & {
  [K in EventKeys<W>]?: W[K] extends (handler: infer F) => W ? F : never;
};

/** What every host element takes besides the widget's own props. */
interface ElementProps<W, Args extends readonly unknown[]> {
  args?: Args;
  key?: Key;
  ref?: RefObject<W | null> | ((widget: W | null) => void);
}

/** A widget that holds child elements. */
type ContainerChildren = { children?: ReactNode };
/** A widget that takes its text as string children. */
type TextChildren = { children?: string | number | readonly (string | number)[] };

/** The JSX component for a widget class. */
export type HostComponent<W, Args extends readonly unknown[], C> = FunctionComponent<
  WidgetProps<W> & ElementProps<W, Args> & C
>;

interface HostOptions {
  /** Child elements become the widget's children (a Box, a StatusBar). */
  container?: boolean;
  /** String children set this prop (a Text's or Button's `text`). */
  textProp?: string;
}

type WidgetClass<W extends Widget, Args extends readonly unknown[]> = new (...args: Args) => W;

/**
 * Makes the JSX component for a widget class: a container takes child
 * elements, a text widget takes string children as its text, any other takes
 * none.
 */
export function host<W extends Widget, Args extends readonly unknown[]>(
  widgetClass: WidgetClass<W, Args>,
  options: HostOptions & { container: true },
): HostComponent<W, Args, ContainerChildren>;
export function host<W extends Widget, Args extends readonly unknown[]>(
  widgetClass: WidgetClass<W, Args>,
  options: HostOptions & { textProp: string },
): HostComponent<W, Args, TextChildren>;
export function host<W extends Widget, Args extends readonly unknown[]>(
  widgetClass: WidgetClass<W, Args>,
  options?: HostOptions,
): HostComponent<W, Args, { children?: never }>;
export function host<W extends Widget, Args extends readonly unknown[]>(
  widgetClass: WidgetClass<W, Args>,
  options: HostOptions = {},
): FunctionComponent<HostProps> {
  // The element's args were typed as the constructor's parameters by the
  // component's props; the host hands them back as a list.
  return hostOf(widgetClass.name, (args) => new widgetClass(...(args as unknown as Args)), options);
}

/** A host component whose widget `make` builds (the facade's own, when a
 *  widget's constructor takes slots the component fills itself). */
function hostOf(
  name: string,
  make: (args: readonly unknown[]) => Widget,
  options: HostOptions = {},
): FunctionComponent<HostProps> {
  const spec: HostSpec = {
    name,
    make,
    container: options.container ?? false,
    textProp: options.textProp ?? null,
  };
  const tag = registerHostSpec(spec);
  const component = (props: HostProps): ReactElement => {
    const children = props["children"];
    // `<Text>{n} items left</Text>` is several children: one string to the widget.
    if (spec.textProp && !spec.container && Array.isArray(children))
      return createElement<HostProps>(tag, { ...props, children: children.join("") });
    return createElement<HostProps>(tag, props);
  };
  Object.defineProperty(component, "name", { value: spec.name });
  return component;
}

// ── The standard widgets ──────────────────────────────────────────────────

export const Box = host(BoxWidget, { container: true });
export const StatusBar = host(StatusBarWidget, { container: true });
export const Text = host(TextWidget, { textProp: "text" });
export const Button = host(ButtonWidget, { textProp: "text" });
export const Checkbox = host(CheckboxWidget, { textProp: "text" });
export const Input = host(InputWidget);
export const Segmented = host(SegmentedWidget);
export const Spacer = host(SpacerWidget);

// ── Pull-style widgets: rows, slots and panes ─────────────────────────────
//
// Some widgets ask the program for content when they need it instead of
// taking children: a list asks for each row as it comes into view, a split
// has a box per pane, a layout asks for a tab's pane the first time it shows.
// Their components take ReactNodes (or a render function) for that content
// and render it into the widget the toolkit hands over through a portal, so
// it is part of the app's tree (its context, its state, its commit). The
// toolkit's widget arrives after the element's widget exists: the content is
// rendered in a second synchronous commit, in place when `render` (or the
// toolkit event that asked) returns.

/** A widget component's own props, less the names the component drives. */
type OwnProps<W, Args extends readonly unknown[], Omitted extends string> = Omit<
  WidgetProps<W>,
  Omitted
> &
  ElementProps<W, Args> & { children?: never };

/** The setters and events a rows component drives itself (`items` is the
 *  list's items here, not a widget's cross-axis alignment). */
type RowsOwned =
  | "items"
  | "rowKeys"
  | "spliceRowKeys"
  | "selectedKey"
  | "selectedIndex"
  | "rowCount"
  | "data"
  | "rows"
  | "keys"
  | "entries"
  | "value"
  | "onRowNeeded"
  | "onRowReleased"
  | "onSelectionChange";

/** The widget a list hands over for one row. */
type RowOf<W> = W extends { onRowNeeded(handler: (request: infer Q) => void): unknown }
  ? Q extends { readonly row: infer R }
    ? R
    : Widget
  : Widget;

/** What a rows component takes besides its widget's own props. */
export interface RowsProps<T, R> {
  /** The items, one row each. */
  items: readonly T[];
  /** Each item's key: what its row stands for. Unique within `items`. */
  getKey: (item: T, index: number) => RowKey;
  /** A row's content, rendered into the row the list hands over. */
  renderRow: (item: T, index: number) => ReactNode;
  /** The picked item's key (null: none). Set when it changes; leave it out
   *  to let the list keep its own pick. */
  selectedKey?: RowKey | null;
  /** The user picked a row (or the picked row's item left). */
  onSelectionChange?: (key: RowKey | null, item: T | null) => void;
  /** Props for each row widget itself (its padding, `plain`). */
  rowProps?: WidgetProps<R>;
}

/** A list component: generic in its items. */
export type RowsComponent<W, Args extends readonly unknown[], R> = <T>(
  props: OwnProps<W, Args, RowsOwned> & RowsProps<T, R>,
) => ReactNode;

/**
 * Makes the component for a list of rows by key (Repeater, ListView,
 * Select: any widget with the rows API). The list builds only the rows it
 * shows; each realized row's content is `renderRow`'s, kept (with its state)
 * while the row stays, so a keyed reorder moves rows rather than rebuilding
 * them. A row that scrolls away and back is a new row.
 */
export function rows<W extends Widget & RowsSurface, Args extends readonly unknown[]>(
  widgetClass: WidgetClass<W, Args>,
): RowsComponent<W, Args, RowOf<W>> {
  const Host = host(widgetClass) as FunctionComponent<HostProps>;
  function Rows<T>(props: OwnProps<W, Args, RowsOwned> & RowsProps<T, RowOf<W>>): ReactNode {
    const { items, getKey, renderRow, selectedKey, onSelectionChange, rowProps, ref, ...rest } =
      props;
    const merged = useMergedRef<W>(ref);
    const keys = items.map(getKey);
    const byKey = new Map<RowKey, { item: T; index: number }>();
    items.forEach((item, index) => {
      byKey.set(keys[index] ?? index, { item, index });
    });
    // What a row showed last: a row whose item just left is shown as it
    // was until the list takes it back.
    const shown = useRef(new WeakMap<Widget, { item: T; index: number }>());
    const store = useRows(merged.inner, {
      keys,
      selectedKey,
      onSelectionChange:
        onSelectionChange &&
        ((key) => {
          onSelectionChange(key, key === null ? null : (byKey.get(key)?.item ?? null));
        }),
      rowProps: rowProps as HostProps | undefined,
    });
    const portals = store.render().map(({ id, widget, key }) => {
      const found = byKey.get(key) ?? shown.current.get(widget);
      if (!found) return null;
      shown.current.set(widget, found);
      return createHostPortal(renderRow(found.item, found.index), widget, id);
    });
    return h(Fragment, null, h(Host, { ...rest, ref: merged.callback } as HostProps), ...portals);
  }
  Object.defineProperty(Rows, "name", { value: widgetClass.name });
  return Rows;
}

/** Named slots, each content for a widget the component resolves. */
type SlotNodes<S extends string> = { readonly [K in S]?: ReactNode };

/** A component whose widget has named slots, each filled with a ReactNode. */
export type SlotComponent<W, Args extends readonly unknown[], S extends string> = FunctionComponent<
  OwnProps<W, Args, S> & SlotNodes<S>
>;

/**
 * Makes the component for a widget with named slots: `make` builds the
 * widget from the element's `args`, and each slot's resolver returns (once
 * per widget) the widget that slot's content renders into.
 */
function slotted<W extends Widget, Args extends readonly unknown[], S extends string>(
  name: string,
  make: (...args: Args) => W,
  resolvers: Readonly<Record<S, (widget: W) => Widget>>,
): SlotComponent<W, Args, S> {
  // The element's args were typed as the maker's parameters by the
  // component's props; the host hands them back as a list.
  const Host = hostOf(name, (args) => make(...(args as unknown as Args)));
  const names = Object.keys(resolvers) as S[];
  const slotNames = new Set<string>(names);
  const component = (props: OwnProps<W, Args, S> & SlotNodes<S>): ReactNode => {
    const nodes: SlotNodes<S> = props;
    const merged = useMergedRef<W>(props.ref);
    const wanted = names.filter((slot) => nodes[slot] !== undefined);
    const slots = useSlots(merged.inner, resolvers, wanted);
    const hostProps: HostProps = {
      ...Object.fromEntries(Object.entries(props).filter(([prop]) => !slotNames.has(prop))),
      ref: merged.callback,
    };
    const portals = wanted.map((slot) => {
      const widget = slots.get(slot);
      return widget ? createHostPortal(nodes[slot], widget, slot) : null;
    });
    return h(Fragment, null, h(Host, hostProps), ...portals);
  };
  Object.defineProperty(component, "name", { value: name });
  return component;
}

/** A pane box: a column its content can grow in. */
function paneBox(): BoxWidget {
  return new BoxWidget().flexCol().minW(0).minH(0);
}

/** Two panes and a divider: `a` and `b` are the panes' content; `args` is
 *  the split's options. */
export const SplitView = slotted(
  "SplitView",
  (options?: SplitViewOptions) => new SplitViewWidget(paneBox(), paneBox(), options),
  { a: (split) => split.paneA, b: (split) => split.paneB },
);

/** A master/detail split: `list` and `detail` are the panes' content;
 *  `args` is its options. */
export const ListDetail = slotted(
  "ListDetail",
  (options?: ListDetailOptions) => new ListDetailWidget(paneBox(), paneBox(), options),
  { list: (split) => split.list, detail: (split) => split.detail },
);

/** A fixed-size work surface: `surface` is its content. */
export const Artboard = slotted("Artboard", () => new ArtboardWidget(), {
  surface: (board) => {
    const box = new BoxWidget();
    board.surface(box);
    return box;
  },
});

/** A list of the program's own rows, built as they show. */
export const Repeater = rows(RepeaterWidget);
/** The list of rows: `renderRow` fills each row (a ListViewRow). */
export const ListView = rows(ListViewWidget);
/** A drop-down whose face and open list show `renderRow`'s rows. */
export const Select = rows(SelectWidget);

const TabbedPaneHost = host(TabbedPaneWidget) as FunctionComponent<HostProps>;

/** What TabbedPane takes besides its widget's own props. */
export interface TabbedPaneProps {
  /** Each tab's page, by tab value. A page stays mounted (and keeps its
   *  state) while its tab is hidden; a value that leaves disposes its page. */
  pages?: Readonly<Record<string, ReactNode>>;
}

/** Tabs over pages: `pages` is each tab's content, by tab value. */
export function TabbedPane(
  props: OwnProps<TabbedPaneWidget, ConstructorParameters<typeof TabbedPaneWidget>, "pane"> &
    TabbedPaneProps,
): ReactNode {
  const { pages, ref, ...rest } = props;
  const merged = useMergedRef<TabbedPaneWidget>(ref);
  const store = usePulledWidgets();
  const latest = useRef(pages);
  latest.current = pages;
  useLayoutEffect(() => {
    const pane = merged.inner.current;
    if (!pane) return;
    const wanted = latest.current ?? {};
    for (const entry of store.live())
      if (!Object.hasOwn(wanted, String(entry.key))) store.remove(entry.widget, true);
    for (const value of Object.keys(wanted)) {
      if (store.byKey(value)) continue;
      const box = paneBox().grow();
      pane.pane(value, box);
      store.add(box, value);
    }
  });
  const portals = store.render().map(({ id, widget, key }) => {
    const node = pages?.[String(key)];
    return node === undefined ? null : createHostPortal(node, widget, id);
  });
  return h(Fragment, null, h(TabbedPaneHost, { ...rest, ref: merged.callback }), ...portals);
}

const DocumentLayoutHost = host(DocumentLayoutWidget) as FunctionComponent<HostProps>;

/** The setters and events DocumentLayout's component drives itself. */
type DocumentLayoutOwned = "tabs" | "onPaneNeeded" | "paneContent" | "emptyState" | "trailing";

const DOCUMENT_SLOTS: Readonly<Record<string, (layout: DocumentLayoutWidget) => Widget>> = {
  emptyState: (layout) => {
    const box = paneBox();
    layout.emptyState(box);
    return box;
  },
  trailing: (layout) => {
    const box = new BoxWidget().flexRow();
    layout.trailing(box);
    return box;
  },
};

/** What DocumentLayout takes besides its widget's own props. */
export interface DocumentLayoutProps<T extends DocumentLayoutTab> {
  /** The tab records (the layout keeps where each sits). */
  tabs: readonly T[];
  /** A tab's pane: rendered the first time the tab shows, and kept, with
   *  its state, while the tab is hidden or moves between groups. */
  renderPane: (tab: T) => ReactNode;
  /** Shown while there are no tabs. */
  emptyState?: ReactNode;
  /** Pinned at the end of the focused group's strip (a "+" button). */
  trailing?: ReactNode;
}

/**
 * Document tabs in groups the user splits: each tab's pane is
 * `renderPane(tab)`. A pane moved to another window's layout (a keyed
 * layout's tear-off) keeps its content only while this tree is mounted.
 */
export function DocumentLayout<T extends DocumentLayoutTab>(
  props: OwnProps<
    DocumentLayoutWidget<T>,
    ConstructorParameters<typeof DocumentLayoutWidget>,
    DocumentLayoutOwned
  > &
    DocumentLayoutProps<T>,
): ReactNode {
  const { renderPane, emptyState, trailing, ref, ...rest } = props;
  const merged = useMergedRef<DocumentLayoutWidget<T>>(ref);
  const layoutRef = merged.inner as RefObject<DocumentLayoutWidget | null>;
  const store = usePulledWidgets();
  const own = useRef<{ subscribed: Widget | null; alive: boolean }>({
    subscribed: null,
    alive: true,
  });
  const latestTabs = useRef(props.tabs);
  latestTabs.current = props.tabs;
  const wanted: string[] = [];
  if (emptyState !== undefined) wanted.push("emptyState");
  if (trailing !== undefined) wanted.push("trailing");
  const slots = useSlots(layoutRef, DOCUMENT_SLOTS, wanted);
  useLayoutEffect(() => {
    const layout = layoutRef.current;
    if (!layout) return;
    const state = own.current;
    if (state.subscribed !== layout) {
      state.subscribed = layout;
      layout.onPaneNeeded((id) => {
        if (!state.alive) return;
        const box = paneBox();
        layout.paneContent(id, box);
        runAsEvent(() => {
          store.add(box, id);
        });
      });
    }
    // A closed tab's pane went with it (the layout disposed it).
    const ids = new Set(latestTabs.current.map((tab) => tab.id));
    for (const entry of store.live())
      if (!ids.has(String(entry.key)) || entry.widget.lifecycle === "disposed")
        store.remove(entry.widget, false);
  });
  useLayoutEffect(
    () => () => {
      own.current.alive = false;
    },
    [],
  );
  const byId = new Map(props.tabs.map((tab) => [tab.id, tab]));
  const panes = store.render().map(({ id, widget, key }) => {
    const tab = byId.get(String(key));
    return tab ? createHostPortal(renderPane(tab), widget, id) : null;
  });
  const extras = [
    ["emptyState", emptyState],
    ["trailing", trailing],
  ] as const;
  const filled = extras.map(([name, node]) => {
    const widget = slots.get(name);
    return widget && node !== undefined ? createHostPortal(node, widget, name) : null;
  });
  return h(
    Fragment,
    null,
    h(DocumentLayoutHost, { ...rest, ref: merged.callback }),
    ...panes,
    ...filled,
  );
}

const DockLayoutHost = host(DockLayoutWidget) as FunctionComponent<HostProps>;

/** A dock panel whose content is React's. */
export interface DockPanel extends Omit<DockPanelSpec, "content" | "headerTools"> {
  /** The panel's content: rendered the first time the panel shows, and kept
   *  (moved, never rebuilt) as the panel docks, floats or auto-hides. */
  readonly content: ReactNode;
}

/** The setters and events DockLayout's component drives itself. */
type DockLayoutOwned =
  | "panel"
  | "panelNames"
  | "configurePanel"
  | "panelSlot"
  | "center"
  | "panelContent"
  | "onPanelNeeded";

/** What DockLayout takes besides its widget's own props. */
export interface DockLayoutProps {
  /** The panels it can show. A panel is declared the first time it appears
   *  here, and a changed header is applied. A DockLayout cannot take a panel
   *  away again: one left out stays declared, showing its last content. */
  panels?: readonly DockPanel[];
  /** The work area in the middle. */
  center?: ReactNode;
}

const DOCK_SLOTS: Readonly<Record<string, (dock: DockLayoutWidget) => Widget>> = {
  center: (dock) => {
    const box = paneBox().grow();
    dock.center(box);
    return box;
  },
};

/** Panels the user docks, tabs, floats and auto-hides around a center. */
export function DockLayout(
  props: OwnProps<
    DockLayoutWidget,
    ConstructorParameters<typeof DockLayoutWidget>,
    DockLayoutOwned
  > &
    DockLayoutProps,
): ReactNode {
  const { panels, center, ref, ...rest } = props;
  const merged = useMergedRef<DockLayoutWidget>(ref);
  const store = usePulledWidgets();
  const own = useRef<{
    subscribed: Widget | null;
    alive: boolean;
    headers: Map<string, string>;
  }>({ subscribed: null, alive: true, headers: new Map() });
  const latest = useRef(panels);
  latest.current = panels;
  // Content of a panel no longer listed: its last, since it stays declared.
  const shown = useRef(new Map<string, ReactNode>());
  const slots = useSlots(merged.inner, DOCK_SLOTS, center === undefined ? [] : ["center"]);
  useLayoutEffect(() => {
    const dock = merged.inner.current;
    if (!dock) return;
    const state = own.current;
    if (state.subscribed !== dock) {
      state.subscribed = dock;
      state.headers.clear();
      dock.onPanelNeeded((id) => {
        if (!state.alive) return;
        const box = paneBox().grow();
        dock.panelContent(id, box);
        runAsEvent(() => {
          store.add(box, id);
        });
      });
    }
    for (const panel of latest.current ?? []) {
      const { content: _content, ...spec } = panel;
      const header = JSON.stringify([
        spec.title,
        spec.icon ?? null,
        spec.closable ?? null,
        spec.minWidth ?? null,
        spec.minHeight ?? null,
      ]);
      const was = state.headers.get(spec.id);
      if (was === header) continue;
      state.headers.set(spec.id, header);
      if (was === undefined) dock.panel(spec);
      else dock.configurePanel(spec);
    }
  });
  useLayoutEffect(
    () => () => {
      own.current.alive = false;
    },
    [],
  );
  for (const panel of panels ?? []) shown.current.set(panel.id, panel.content);
  const contents = store.render().map(({ id, widget, key }) => {
    const content = shown.current.get(String(key));
    return content === undefined ? null : createHostPortal(content, widget, id);
  });
  const centerBox = slots.get("center");
  return h(
    Fragment,
    null,
    h(DockLayoutHost, { ...rest, ref: merged.callback }),
    ...contents,
    centerBox && center !== undefined ? createHostPortal(center, centerBox, "center") : null,
  );
}

// ── JSX ───────────────────────────────────────────────────────────────────

/** The JSX factory (classic runtime): what `<Box>…</Box>` compiles to. */
export function h<P>(
  type: FunctionComponent<P> | typeof Fragment,
  props: P | null,
  ...children: ReactNode[]
): ReactElement {
  return createElement(type, props, ...children);
}

/** A React root rendering into one widget (usually a Box in a window). */
export type Root = HostRoot;

/**
 * Makes a root that renders into `container`, replacing its children.
 * `render` is synchronous: the widgets are built when it returns.
 */
export function createRoot(container: Widget): Root {
  return createHostRoot(container);
}
