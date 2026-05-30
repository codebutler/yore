// Stack widgets — VStack / HStack / Grid. Each one is a Box with a
// recipe-shaped flex/grid style. No content prop; children come from
// the call arguments and may be a static list OR a function (the
// backend installs an effect that re-reconciles the child list).
//
// `children` is intentionally the LAST argument so call sites read
// like:  VStack({ padding: 8, gap: 4 }, child1, child2, ...)

import { Box } from "../primitives.js";

export function VStack(props, ...children) {
  const style = {
    display: "flex",
    flexDirection: "column",
    padding: props?.padding,
    gap: props?.gap,
    alignItems: props?.alignItems,
    justifyContent: props?.justifyContent,
    width: props?.width,
    height: props?.height,
    flex: props?.flex,
  };
  return Box(style, ...resolveChildren(children));
}

export function HStack(props, ...children) {
  const style = {
    display: "flex",
    flexDirection: "row",
    padding: props?.padding,
    gap: props?.gap,
    alignItems: props?.alignItems,
    justifyContent: props?.justifyContent,
    width: props?.width,
    height: props?.height,
    flex: props?.flex,
  };
  return Box(style, ...resolveChildren(children));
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
