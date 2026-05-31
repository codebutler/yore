// Stack widgets — VStack / HStack / Grid. Each is a Box with a
// flex/grid layout style. No content prop; children come from the
// call arguments and may be a static list OR a function (the backend
// installs an effect that re-reconciles the child list).
//
// `children` is intentionally the LAST argument so call sites read
// like:  VStack({ padding: 8, gap: 4 }, child1, child2, ...)
//
// Common layout props pulled off the props bag explicitly so apps
// can pass them ergonomically:  padding, gap, alignItems,
// justifyContent, width, height, flex, className. Any other style
// keys can be merged via `style: {...}`. Attribute-shaped props the
// Box primitive forwards (`ref`, `hidden`, `title`, data-*, aria-*)
// pass through unchanged so a Stack can grab its DOM ref or toggle
// visibility just like a Box.

import { Box } from "../primitives.js";

export function VStack(props, ...children) {
  return Box(stackProps("column", props), ...resolveChildren(children));
}

export function HStack(props, ...children) {
  return Box(stackProps("row", props), ...resolveChildren(children));
}

function stackProps(direction, props) {
  const out = {
    display: "flex",
    flexDirection: direction,
    padding: props?.padding,
    gap: props?.gap,
    alignItems: props?.alignItems,
    justifyContent: props?.justifyContent,
    width: props?.width,
    height: props?.height,
    flex: props?.flex,
    className: props?.className,
    ...(props?.style || null),
  };
  forwardOuterProps(props, out);
  return out;
}

export function Grid(props, ...children) {
  // `cols` / `rows` pass through as-is (number, string, array of
  // track helpers); each backend's track converter handles the
  // shape — pc-ui-canvas's yoga-bind parses them for Yoga,
  // pc-ui-dom serializes via tracksToCss.
  const style = {
    display: "grid",
    gridTemplateColumns: props?.cols,
    gridTemplateRows: props?.rows,
    gap: props?.gap,
    padding: props?.padding,
    width: props?.width,
    height: props?.height,
    className: props?.className,
    ...(props?.style || null),
  };
  forwardOuterProps(props, style);
  return Box(style, ...resolveChildren(children));
}

// Copy attribute-shaped props (`ref`, `hidden`, `title`, data-*,
// aria-*) from the stack's props into the merged bag handed to Box;
// Box itself splits them back out into h()'s outer prop bag.
function forwardOuterProps(props, out) {
  if (!props) return;
  if (props.ref != null) out.ref = props.ref;
  if (props.hidden != null) out.hidden = props.hidden;
  if (props.title != null) out.title = props.title;
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith("data-") || k.startsWith("aria-")) out[k] = v;
  }
}

// Children may be passed as plain primitive nodes OR as a single
// function returning an array (for reactive lists). When the only
// child is a function, return [function] so the Box flatten-pass
// keeps it as a reactive-children marker.
function resolveChildren(children) {
  if (children.length === 1 && typeof children[0] === "function") return children;
  return children;
}
