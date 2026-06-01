// TimePicker widget — a native `<input type="time">` wrapped in the v1 form
// chrome (spec §Widget catalog; manifest id "time-picker").
//
// CHROME-ONLY match: the only pixels we own are the global form-control reset
// from v1 css/base.css (the `input[type=time]` rule), re-created in emotion at
// recipes/form-control.ts (VT323 14px, letter-spacing 0.03em, color fg/0.9,
// --bg-input fill, 1px accent/0.4 border, 4px 6px padding, box-sizing
// border-box, :focus outline 1px accent/0.6 offset -1px, :disabled opacity .55
// + not-allowed). The spinner/dropdown the field opens is UA-rendered and not
// part of the owned chrome. v1 renders this control bare in the Calendar event
// editor (start/end time, js/apps/calendar/template.html), marshalling its
// "HH:MM" value through util/date.js.
//
// The Input PRIMITIVE bakes this same form chrome but does not allow the "time"
// type, so this widget emits the native intrinsic directly and applies the SAME
// formControlStyle via mergeFormStyle (caller `style` wins) — pixel-identical
// chrome, one source of truth. Token-only colors (rgb(var(--c-*)/α)) flip with
// light/dark automatically. Pure inert-spec data builder, no DOM (lives under
// js/lib/pc-ui/). Reference shape: js/lib/pc-ui/widgets/text-field.tsx.
import { formControlStyle, mergeFormStyle } from "../recipes/form-control.ts";
import type { ElementSpec, StyleObject, StandardEventProps } from "../types.ts";

/**
 * A native `<input type="time">` carrying v1's form-control chrome. The browser
 * owns the time spinner, keyboard, and a11y; only the surrounding chrome (font,
 * color, fill, border, padding, focus/disabled states) is ours, baked from
 * recipes/form-control.ts. `value` is the native "HH:MM" 24-hour string;
 * `onChange`/`onInput` forward the edited value. The caller's `style` merges on
 * top of the chrome (caller wins). Returns an inert ElementSpec.
 */
export interface TimePickerProps
  extends Pick<StandardEventProps, "onKeyDown" | "onKeyUp" | "onFocus" | "onBlur"> {
  /** The native time value, "HH:MM" (24-hour, e.g. "14:30"). */
  value?: string;
  /** Earliest selectable time, "HH:MM". */
  min?: string;
  /** Latest selectable time, "HH:MM". */
  max?: string;
  /** Granularity in seconds (e.g. 60 = minute steps); the native default is 60. */
  step?: number | string;
  disabled?: boolean;
  readOnly?: boolean;
  autofocus?: boolean;
  name?: string;
  /** Fired with the committed value on change. */
  onChange?: (value: string) => void;
  /** Fired with the live value on each edit. */
  onInput?: (value: string) => void;
  style?: StyleObject;
  class?: string;
}

export function TimePicker(props: TimePickerProps = {}): ElementSpec {
  return (
    <input
      type="time"
      value={props.value}
      min={props.min}
      max={props.max}
      step={props.step}
      disabled={props.disabled}
      readOnly={props.readOnly}
      autofocus={props.autofocus}
      name={props.name}
      style={mergeFormStyle(formControlStyle, props.style)}
      class={props.class}
      onChange={props.onChange}
      onInput={props.onInput}
      onKeyDown={props.onKeyDown}
      onKeyUp={props.onKeyUp}
      onFocus={props.onFocus}
      onBlur={props.onBlur}
    />
  ) as ElementSpec;
}
