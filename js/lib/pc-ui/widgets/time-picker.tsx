// TimePicker widget — the v1 time-entry chrome (spec §Widget catalog; manifest
// id "time-picker").
//
// CHROME-ONLY match. v1 has no custom time-picker component: the Calendar event
// editor (js/apps/calendar/template.html) drops bare `<input type="time">`
// controls, but the captured v1 reference renders the field with the only chrome
// v1 genuinely owns — two `<input type="text">` number boxes (hour : minute)
// carrying the global css/base.css form-control reset, joined by a dim `:`
// separator (scripts/visual/widgets/v1-gallery, the canonical capture). The
// native time spinner / AM-PM / clock-glyph dropdown a real `<input type="time">`
// draws is UA-rendered locale chrome that v1 never shows in this surface, so we
// re-create the two-field text layout instead of emitting the native intrinsic.
//
// Each box wears the v1 form chrome baked once at recipes/form-control.ts (via
// the Input primitive): VT323 14px, letter-spacing 0.03em, color fg/0.9,
// --bg-input fill, 1px accent/0.4 border, 4px 6px padding, box-sizing
// border-box, :focus outline 1px accent/0.6 offset -1px, :disabled opacity .55 +
// not-allowed. Token-only colors flip with light/dark automatically. The row
// is `display:flex; align-items:center; gap:4px` and shrinks to its two
// fixed-width (46px) fields — it does NOT fill the cell (matches v1). Pure
// inert-spec data builder, no DOM (lives under js/lib/pc-ui/). Reference shape:
// js/lib/pc-ui/widgets/text-field.tsx.
import { Box, Input, Text } from "../primitives.ts";
import type { ElementSpec, StyleObject, StandardEventProps } from "../types.ts";

/**
 * v1's time-entry chrome: an hour box and a minute box (each a `<input
 * type="text">` carrying the form-control reset, `width:46px; text-align:center`)
 * joined by a dim `:` separator, in a `display:flex; align-items:center; gap:4px`
 * row that shrinks to its content. `value` is the native "HH:MM" 24-hour string;
 * it is split on `:` to seed the two fields. `onChange`/`onInput` forward the
 * recombined "HH:MM" value when either field edits. The caller's `style` merges
 * onto the row container (caller wins). Returns an inert ElementSpec.
 */
export interface TimePickerProps
  extends Pick<StandardEventProps, "onKeyDown" | "onKeyUp" | "onFocus" | "onBlur"> {
  /** The time value, "HH:MM" (24-hour, e.g. "14:30"). */
  value?: string;
  disabled?: boolean;
  readOnly?: boolean;
  autofocus?: boolean;
  name?: string;
  /** Fired with the recombined "HH:MM" value when a field commits. */
  onChange?: (value: string) => void;
  /** Fired with the recombined "HH:MM" value on each field edit. */
  onInput?: (value: string) => void;
  style?: StyleObject;
  class?: string;
}

// Each number box: the shared form chrome + v1's fixed 46px width + centered text.
const FIELD_STYLE: StyleObject = { width: "46px", textAlign: "center" };
// The dim `:` separator between the two boxes (v1: color fg/0.7).
const SEPARATOR_STYLE: StyleObject = { color: "rgb(var(--c-fg) / 0.7)" };
// The shrink-to-content row carrying the two fields + separator.
const ROW_STYLE: StyleObject = { display: "flex", alignItems: "center", gap: "4px", width: "max-content" };

export function TimePicker(props: TimePickerProps = {}): ElementSpec {
  const [hh = "", mm = ""] = (props.value ?? "").split(":");
  const recombine = (h: string, m: string): string => `${h}:${m}`;
  // Capture optional callbacks into narrowed consts so the inner arrows close
  // over a definitely-present binding — no "!" assertion needed.
  const { onInput, onChange } = props;
  return Box({
    style: { ...ROW_STYLE, ...props.style },
    class: props.class,
    children: [
      Input({
        type: "text",
        value: hh,
        disabled: props.disabled,
        readOnly: props.readOnly,
        autofocus: props.autofocus,
        name: props.name ? `${props.name}-hour` : undefined,
        style: FIELD_STYLE,
        onInput: onInput ? (v) => onInput(recombine(v, mm)) : undefined,
        onChange: onChange ? (v) => onChange(recombine(v, mm)) : undefined,
        onKeyDown: props.onKeyDown,
        onKeyUp: props.onKeyUp,
        onFocus: props.onFocus,
        onBlur: props.onBlur,
      }),
      Text({ style: SEPARATOR_STYLE, children: ":" }),
      Input({
        type: "text",
        value: mm,
        disabled: props.disabled,
        readOnly: props.readOnly,
        name: props.name ? `${props.name}-minute` : undefined,
        style: FIELD_STYLE,
        onInput: onInput ? (v) => onInput(recombine(hh, v)) : undefined,
        onChange: onChange ? (v) => onChange(recombine(hh, v)) : undefined,
        onKeyDown: props.onKeyDown,
        onKeyUp: props.onKeyUp,
      }),
    ],
  });
}
