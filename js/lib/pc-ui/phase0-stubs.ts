// Phase 0 stubs — replaced by real widgets in Phase 1. Just enough chrome to
// prove a Window renders a titled box containing a Label. Children arrive via
// props.children (automatic JSX runtime); Box/Text return inert spec DATA, so
// composing nested calls yields a nested spec tree the host renderer realizes
// into DOM — no DOM node ever crosses into the app compartment.
import { Box, Text, type ElementSpec } from "./primitives.ts";
import type { StyleObject, WidgetTree } from "./types.ts";

export function Label(props: { style?: StyleObject; children?: WidgetTree } = {}): ElementSpec {
  return Text({
    style: { font: "var(--cb-titlebar-font, inherit)", ...props.style },
    children: props.children,
  });
}

export function Window(
  props: { title?: string; width?: number; height?: number; children?: WidgetTree } = {},
): ElementSpec {
  const titlebar = Box({
    style: { padding: "2px 6px", background: "rgb(var(--c-accent) / 0.2)" },
    children: Text({ children: props.title ?? "" }),
  });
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
