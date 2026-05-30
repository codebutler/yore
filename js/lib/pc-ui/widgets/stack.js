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
// keys can be merged via `style: {...}`.

import { Box } from "../primitives.js";

export function VStack(props, ...children) {
  return Box(stackStyle("column", props), ...resolveChildren(children));
}

export function HStack(props, ...children) {
  return Box(stackStyle("row", props), ...resolveChildren(children));
}

function stackStyle(direction, props) {
  return {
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
  return Box(style, ...resolveChildren(children));
}

// Children may be passed as plain primitive nodes OR as a single
// function returning an array (for reactive lists). When the only
// child is a function, return [function] so the Box flatten-pass
// keeps it as a reactive-children marker.
function resolveChildren(children) {
  if (children.length === 1 && typeof children[0] === "function") return children;
  return children;
}
