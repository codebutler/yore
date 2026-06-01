// Slider widget — a labeled horizontal range slider (spec §Widget catalog, Form
// group). A thin composition over the Range primitive (which bakes v1's
// pixel-art track + square accent thumb chrome, recipes/range.ts) wrapped in the
// row chrome from sliderRecipe (recipes/slider.ts) — matched to v1's
// `.cam-density` label-plus-slider pattern (origin/main js/apps/cam): an
// inline-flex VT323 accent-tinted row hosting an optional leading `label`, the
// native range input, and an optional trailing value readout (`showValue`).
//
// v1 sliders are BARE `input[type=range]` (amp volume / cam DETAIL / slide paint
// size) with their labels supplied by the surrounding template; this widget folds
// that label + an optional live value readout into one reusable piece. The only
// state v1 expresses is enabled vs disabled (the recipe's `disabled` variant
// fades the row text to match the Range primitive's own :disabled dim).
//
// Token-only colors (rgb(var(--c-*) / α)); cursor via the Range primitive's
// var(--cursor-*). Pure data builder, no DOM (lives under js/lib/pc-ui/). Returns
// an inert ElementSpec.
import { Box, Range, Text } from "../primitives.ts";
import { sliderRecipe, sliderValueStyle } from "../recipes/slider.ts";
import type { ElementSpec, StyleObject, WidgetTree } from "../types.ts";

export interface SliderProps {
  /** Current value. Clamped by the native range input to [min, max]. */
  value?: number;
  /** Range minimum (default 0). */
  min?: number;
  /** Range maximum (default 100). */
  max?: number;
  /** Step increment (default 1). */
  step?: number;
  /** Leading label rendered to the left of the track (e.g. "DETAIL"). */
  label?: WidgetTree;
  /**
   * Render a trailing value readout. `true` shows the numeric `value`; a function
   * formats it (e.g. `v => v + "%"`). The readout is a tabular-numeric span so the
   * number doesn't jitter as the slider moves.
   */
  showValue?: boolean | ((value: number) => WidgetTree);
  /** Track width (number → px, or any CSS length). Sized on the input, not the row. */
  width?: number | string;
  /** Disabled state — dims the row and locks the input. */
  disabled?: boolean;
  /** Fires on commit (native change). */
  onChange?: (value: number) => void;
  /** Fires continuously while dragging (native input). */
  onInput?: (value: number) => void;
  /** Form field name forwarded to the underlying input. */
  name?: string;
  style?: StyleObject;
  class?: string;
}

function widthStyle(w: number | string | undefined): StyleObject {
  if (w === undefined) return {};
  return { width: typeof w === "number" ? `${w}px` : w };
}

/**
 * Builds the trailing value readout from `showValue`: `true` → the numeric value,
 * a function → its formatted return. Returns null when no readout is requested.
 */
function valueReadout(props: SliderProps): WidgetTree {
  const sv = props.showValue;
  if (!sv) return null;
  const v = props.value ?? props.min ?? 0;
  const content: WidgetTree = typeof sv === "function" ? sv(v) : String(v);
  return (<Text style={sliderValueStyle}>{content}</Text>) as ElementSpec;
}

export function Slider(props: SliderProps = {}): ElementSpec {
  const disabled = props.disabled === true;
  const rowStyle: StyleObject = {
    ...sliderRecipe({ variant: disabled ? "disabled" : "default" }),
    ...(props.style ?? {}),
  };

  const labelNode: WidgetTree =
    props.label == null ? null : (<Text>{props.label}</Text> as ElementSpec);

  const slider = (
    <Range
      value={props.value}
      min={props.min}
      max={props.max}
      step={props.step}
      disabled={disabled}
      name={props.name}
      onChange={props.onChange}
      onInput={props.onInput}
      style={widthStyle(props.width)}
    />
  ) as ElementSpec;

  // Row: [label?] [slider] [value?]. Composed over the Box primitive (the v2
  // widget convention) carrying the slider's row chrome. Function children (a
  // reactive label / formatted value) ride through verbatim, never invoked here.
  return (
    <Box role="group" style={rowStyle} class={props.class}>
      {labelNode}
      {slider}
      {valueReadout(props)}
    </Box>
  ) as ElementSpec;
}
