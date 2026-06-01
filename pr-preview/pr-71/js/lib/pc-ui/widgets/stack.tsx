// Layout widgets — VStack / HStack / Grid.
//
// Thin compositions over the Box primitive (spec §Layout). They emit a flex /
// grid `style:{}` and forward `gap`/`align`/`justify` plus every standard Box
// prop (events, controllerRef, class, children) straight through. Numeric `gap`
// is normalized to `px`. Pure data builders — no DOM (live under js/lib/pc-ui/).
//
// Authored in JSX (spec line 187): `<Box .../>` → jsx(Box, props) → Box(props),
// the SAME call the prior direct `Box({...})` made (capitalized tags route
// through the component fn), so the emitted inert spec is identical. The layout
// props are stripped first and the computed layout `style` merged UNDER the
// call-site style; the leftover Box props (`rest`, which carries `children` +
// events + controllerRef + class + tabIndex/…) are spread as JSX attributes
// (`{...rest}`) — `jsx()` assembles `{ ...rest, style }`, byte-for-byte what
// `Box({ ...rest, style })` built. A reactive function child therefore still
// reaches the spec as a function (it rides through `rest.children` untouched).
import { Box } from "../primitives.ts";
import type { BoxProps } from "../primitives.ts";
import type { ElementSpec, StyleObject } from "../types.ts";

// `gap` accepts a number (→ px) or any CSS length string.
type Gap = number | string;

function px(v: Gap | undefined): string | undefined {
  if (v === undefined) return undefined;
  return typeof v === "number" ? `${v}px` : v;
}

export interface StackProps extends BoxProps {
  gap?: Gap;
  // flex cross-axis / main-axis (CSS align-items / justify-content values).
  align?: string;
  justify?: string;
  wrap?: boolean;
}

// Strip the layout-only props off before forwarding the rest to Box, then merge
// the computed layout style UNDER the call-site style (call-site wins, matching
// styled()).
function layoutBox(
  base: StyleObject,
  props: StackProps,
): ElementSpec {
  const { gap, align, justify, wrap, style: callSiteStyle, ...rest } = props;
  const style: StyleObject = {
    ...base,
    ...(px(gap) !== undefined ? { gap: px(gap) } : {}),
    ...(align !== undefined ? { alignItems: align } : {}),
    ...(justify !== undefined ? { justifyContent: justify } : {}),
    ...(wrap ? { flexWrap: "wrap" } : {}),
    ...(callSiteStyle ?? {}),
  };
  return (<Box {...rest} style={style} />) as ElementSpec;
}

export function VStack(props: StackProps = {}): ElementSpec {
  return layoutBox({ display: "flex", flexDirection: "column" }, props);
}

export function HStack(props: StackProps = {}): ElementSpec {
  return layoutBox({ display: "flex", flexDirection: "row" }, props);
}

export interface GridProps extends StackProps {
  // CSS grid-template-columns; a number is shorthand for N equal columns.
  columns?: number | string;
  rows?: number | string;
}

function tracks(v: number | string | undefined): string | undefined {
  if (v === undefined) return undefined;
  return typeof v === "number" ? `repeat(${v}, 1fr)` : v;
}

export function Grid(props: GridProps = {}): ElementSpec {
  const { columns, rows, gap, align, justify, wrap, style: callSiteStyle, ...rest } = props;
  const style: StyleObject = {
    display: "grid",
    ...(tracks(columns) !== undefined ? { gridTemplateColumns: tracks(columns) } : {}),
    ...(tracks(rows) !== undefined ? { gridTemplateRows: tracks(rows) } : {}),
    ...(px(gap) !== undefined ? { gap: px(gap) } : {}),
    ...(align !== undefined ? { alignItems: align } : {}),
    ...(justify !== undefined ? { justifyContent: justify } : {}),
    ...(callSiteStyle ?? {}),
  };
  return (<Box {...rest} style={style} />) as ElementSpec;
}
