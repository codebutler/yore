// Phase 0 stubs — replaced by real widgets in Phase 1. Just enough chrome to
// prove a Window renders a titled box containing a Label. Children arrive via
// props.children (automatic JSX runtime); Box/Text build host DOM. Composing
// nested calls returns nested DOM nodes the renderer's `insert` stitches in.
import { Box, Text } from "./primitives.ts";

export function Label(props: { style?: object; children?: unknown } = {}): Node {
  return Text({
    style: { font: "var(--cb-titlebar-font, inherit)", ...(props.style ?? {}) },
    children: props.children,
  });
}

export function Window(
  props: { title?: string; width?: number; height?: number; children?: unknown } = {},
): Node {
  const titlebar = Box(
    { style: { padding: "2px 6px", background: "rgb(var(--c-accent) / 0.2)" }, children: Text({ children: props.title ?? "" }) },
  );
  const body = Box({ style: { padding: "8px" }, children: props.children });
  return Box({
    style: {
      border: "1px solid rgb(var(--c-fg) / 0.3)",
      width: `${props.width ?? 320}px`,
      minHeight: `${props.height ?? 200}px`,
    },
    children: [titlebar, body],
  });
}
