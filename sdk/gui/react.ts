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
  type FunctionComponent,
  type Key,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "../../vendor/react/react.mjs";
import {
  createHostRoot,
  registerHostSpec,
  type HostProps,
  type HostRoot,
  type HostSpec,
} from "./internal/react-host.ts";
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
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "../../vendor/react/react.mjs";
export type {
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
  const spec: HostSpec = {
    name: widgetClass.name,
    // The element's args were typed as the constructor's parameters by the
    // component's props; the host hands them back as a list.
    make: (args) => new widgetClass(...(args as unknown as Args)),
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
