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
// → an inert ElementSpec built by the SAME buildSpec() every primitive uses, so
// events/controllerRef/style/class/children are projected IDENTICALLY (an
// intrinsic must not silently drop event wiring or controllerRef — that
// divergence would bite anyone converting a primitive to a JSX intrinsic). The
// future canvas backend swaps its own jsx-runtime via the SES module map.
import type { ElementSpec, StyleObject, WidgetTree } from "./types.ts";
import { buildSpec, EVENT_PROP_TO_KEY } from "./primitives/spec.ts";

type Props = Record<string, unknown> & {
  children?: WidgetTree;
  style?: StyleObject;
  class?: string;
};

// A spec's `_pcui:"el"` discriminant — so the reconcile `key` is stamped only on
// an element spec, never a Fragment's WidgetTree value.
function isElementSpec(v: unknown): v is ElementSpec {
  // oxlint-disable-next-line typescript/consistent-type-assertions
  return typeof v === "object" && v !== null && (v as { _pcui?: string })._pcui === "el";
}

export function jsx(
  // The JSX transform supplies `type` as either a string (intrinsic tag) or any
  // component function; no single constraint covers all component prop shapes,
  // so `unknown` is the correct host-boundary input type here.
  type: unknown,
  props?: Props,
  // The automatic runtime hoists a JSX `key` out of props into this third arg
  // (it is NOT a component prop). We stamp it onto the returned spec as the
  // renderer's list-reconcile identity (ElementSpec.key).
  key?: unknown,
): ElementSpec | WidgetTree {
  // Widget / component: call it with its props; it returns an inert spec (or
  // whatever the component returns — e.g. Fragment returns its children).
  if (typeof type === "function") {
    // The JSX transform passes a component function of any props shape; after
    // the typeof guard we know it's callable. Cast to the narrowest correct
    // return type: widgets return ElementSpec, Fragment returns WidgetTree.
    // oxlint-disable-next-line typescript/consistent-type-assertions
    const result = (type as (p: Props) => ElementSpec | WidgetTree)(props ?? {});
    if (key !== undefined && isElementSpec(result)) result.key = String(key);
    return result;
  }
  // Intrinsic tag (string): delegate to buildSpec so events/controllerRef/
  // style/class/children are handled exactly as for a primitive. attrKeys = all
  // own-enumerable props EXCEPT the ones buildSpec handles itself (style, class,
  // children, controllerRef, key, and every event prop) — everything else
  // becomes a native attr. (Apps compose from widgets; raw tags are the rare escape.)
  const p = props ?? {};
  const restKeys = Object.keys(p).filter(
    (k) =>
      k !== "style" &&
      k !== "class" &&
      k !== "children" &&
      k !== "controllerRef" &&
      k !== "key" &&
      !(k in EVENT_PROP_TO_KEY),
  );
  const spec = buildSpec(String(type), p, restKeys);
  if (key !== undefined) spec.key = String(key);
  return spec;
}

// jsxs (static-children variant) is identical for our purposes — the children
// array is already assembled in props.children.
export const jsxs = jsx;

// <>…</> — a Fragment returns its children verbatim (the renderer flattens
// arrays). No wrapper element — so it returns WidgetTree, NOT an ElementSpec.
export function Fragment(props?: Props): WidgetTree {
  return props?.children;
}

// JSX type surface for the automatic runtime (resolved via `jsxImportSource`).
// These are this project's CUSTOM inert-spec tags — NOT React/DOM JSX. A JSX
// expression is the inert tree jsx() returns; `Element = ElementSpec` types
// every `<Foo/>` expression as the inert spec it actually produces, so widget
// return sites no longer need an `as ElementSpec` cast on a JSX expression, and
// widget-composition files still pass JSX children straight into other widgets'
// `children: WidgetTree` (ElementSpec is a member of that union). We declare
// `IntrinsicElements` so a lowercase tag typechecks: at runtime it delegates to
// buildSpec(), which projects style/class/controllerRef/children/events plus
// every other key as a native attr (see jsx() above). The permissive index
// signature mirrors that — there is no fixed DOM attribute schema here; apps
// compose from Capitalized widgets, raw intrinsics are the rare escape hatch.
//
// NOTE: `Element = ElementSpec` removes the NEED to cast a JSX expression at a
// widget return site, but it does NOT make a fragment ill-typed there: a
// fragment expression (`<>…</>`) is also typed `JSX.Element` = `ElementSpec`, so
// returning one where an `ElementSpec` is expected typechecks — even though its
// runtime value is `WidgetTree` (a string/array/thunk), since `Fragment()`'s
// `WidgetTree` annotation only fires on a direct `Fragment(...)` call, which no
// one writes. "No widget returns a bare fragment" is a CONVENTION, not a type
// guarantee; the renderer flattens one if it appears. Wrap a fragment's children
// in a real element at a return site by convention, not because the type forces
// it.
export namespace JSX {
  export type Element = ElementSpec;
  export interface ElementChildrenAttribute {
    children: Props["children"];
  }
  // Merged by TS into EVERY JSX element's accepted props (component + intrinsic),
  // so `<Foo key={id}/>` typechecks without `key` being a declared prop. At
  // runtime the automatic transform hoists `key` out of props into jsx()'s third
  // arg, where it's stamped onto the spec as ElementSpec.key (list reconcile id).
  export interface IntrinsicAttributes {
    key?: string | number;
  }
  export interface IntrinsicElements {
    [tag: string]: Props;
  }
}
