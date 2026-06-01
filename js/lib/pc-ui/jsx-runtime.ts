// JSX automatic-runtime endpoint resolved by sucrase's jsxImportSource.
//
// CUSTOM inert-spec runtime — NOT Solid's jsx. We build INERT widget specs by
// calling the widget function with its props (exactly like a direct
// `Box({...})` call). Solid's own jsx is wrong here: it RESOLVES function
// children at build time (a `<Label>{() => "x:"+n()}</Label>` accessor gets
// called once → a static string), which destroys the reactive binding the
// renderer relies on. By contrast a widget's `children` must survive verbatim —
// a FUNCTION child reaches the spec as a function, and the renderer's realize()
// wires it as a reactive slot (insert + marker). Reactivity still comes from
// Solid's createSignal/createEffect (host realm) + that realize-time wiring; jsx
// only needs to assemble the spec tree.
//
// `<Box>` (a capitalized identifier) → jsx(Box, props) → Box(props) → ElementSpec.
// `<div>` (a lowercase intrinsic; apps use widgets, not raw tags, but support it)
// → a minimal inert ElementSpec carrying tag/style/class/children. The future
// canvas backend swaps its own jsx-runtime via the SES module map.
import type { ElementSpec, StyleObject, WidgetTree } from "./types.ts";

type Props = Record<string, unknown> & {
  children?: WidgetTree;
  style?: StyleObject;
  class?: string;
};

export function jsx(type: unknown, props?: Props): unknown {
  // Widget / component: call it with its props; it returns an inert spec (or
  // whatever the component returns — e.g. Fragment returns its children).
  if (typeof type === "function") {
    return (type as (p: Props) => unknown)(props ?? {});
  }
  // Intrinsic tag (string): a minimal inert ElementSpec. Non-style/class props
  // become attrs. (Apps compose from widgets; raw tags are the rare escape.)
  const { children, style, class: cls, ...rest } = props ?? {};
  const attrKeys = Object.keys(rest);
  return {
    _pcui: "el",
    tag: String(type),
    style,
    class: cls,
    attrs: attrKeys.length ? (rest as Record<string, unknown>) : undefined,
    children,
  } satisfies ElementSpec;
}

// jsxs (static-children variant) is identical for our purposes — the children
// array is already assembled in props.children.
export const jsxs = jsx;

// <>…</> — a Fragment returns its children verbatim (the renderer flattens
// arrays). No wrapper element.
export function Fragment(props?: Props): unknown {
  return props?.children;
}
