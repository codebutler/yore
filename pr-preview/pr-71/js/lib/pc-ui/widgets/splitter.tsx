// Splitter — a thin draggable divider bar between two resizable flex panes
// (spec §Layout/chrome; pixel-matched to v1 .mail-splitter, js/apps/mail/
// style.css:100-118 + the wireSplitter helper, js/splitter.js).
//
// The widget renders ONLY the divider surface: a transparent ~4px gutter that
// sits between two sibling panes inside a flex container, advertising the
// resize affordance through its cursor (col-resize for vertical, row-resize for
// horizontal) and an accent-tinted fill on hover / while dragging. The actual
// pointer-drag resize is a host concern (v1's wireSplitter wires
// pointerdown/move/up against the live element); callers drive it via the
// pointer handlers + the `dragging` flag, which flips the [data-dragging] hook
// the recipe tints off.
//
// Orientation is the recipe's variant axis; the dragging state is a data attr
// (the v2 selection/state-as-data-attr rule, replacing v1's `.is-dragging`
// class). Token-only colors (rgb(var(--c-accent) / α)) + var(--cursor-*).
//
// Pure inert-spec builder, no DOM (lives under js/lib/pc-ui/). Authored in JSX:
// the <Box> intrinsic routes through the same Box(props) builder, so the emitted
// spec is identical to a direct call — the [data-splitter] / [data-dragging]
// attrs are set DIRECTLY on the JSX (the data-* passthrough), no spec.attrs
// mutation.
import { Box } from "../primitives.ts";
import { splitterRecipe } from "../recipes/splitter.ts";
import type { BoxProps } from "../primitives.ts";
import type { ElementSpec, StyleObject } from "../types.ts";

export type SplitterOrientation = "vertical" | "horizontal";

export interface SplitterProps extends Pick<BoxProps,
  "onPointerDown" | "onPointerMove" | "onPointerUp" | "onPointerCancel" | "controllerRef"> {
  /** vertical = a bar that moves horizontally between left/right panes (col-resize);
      horizontal = a bar that moves vertically between top/bottom panes (row-resize). */
  orientation?: SplitterOrientation;
  /** When set, applies the accent-tinted active look (the [data-dragging] hook) —
      the caller flips this true for the duration of a pointer drag. */
  dragging?: boolean;
  style?: StyleObject;
}

export function Splitter(props: SplitterProps = {}): ElementSpec {
  const orientation = props.orientation ?? "vertical";
  const style: StyleObject = {
    ...splitterRecipe({ variant: orientation }),
    ...(props.style ?? {}),
  };
  return (
    <Box
      role="separator"
      aria-orientation={orientation}
      data-splitter=""
      data-dragging={props.dragging ? "" : undefined}
      style={style}
      onPointerDown={props.onPointerDown}
      onPointerMove={props.onPointerMove}
      onPointerUp={props.onPointerUp}
      onPointerCancel={props.onPointerCancel}
      controllerRef={props.controllerRef}
    />
  ) as ElementSpec;
}
