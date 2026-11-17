import type { ControlState } from "../../platform/renderer/types.ts";

function decimal(value: number) {
  const [mantissa, power = "0"] = value.toString().split("e");
  if (mantissa === undefined) throw new Error("Numeric value has no mantissa");
  const fraction = mantissa.includes(".") ? mantissa.length - mantissa.indexOf(".") - 1 : 0;
  return { coefficient: BigInt(mantissa.replace(".", "")), exponent: Number(power) - fraction };
}

/** GUI-owned numeric range semantics for authoritative widget state.
 * Renderers report observations and geometry; the toolkit normalizes them
 * against numeric min/max/step using the HTML range defaults.
 * https://html.spec.whatwg.org/multipage/input.html#range-state-(type=range)
 */
export function sliderState(control: Readonly<ControlState>) {
  const minOption = control.min;
  const maxOption = control.max;
  const stepOption = control.step;
  const min = minOption !== undefined && Number.isFinite(minOption) ? minOption : 0;
  const max = maxOption !== undefined && Number.isFinite(maxOption) ? maxOption : 100;
  const step =
    stepOption !== undefined && Number.isFinite(stepOption) && stepOption > 0 ? stepOption : 1;
  const source = control.value ?? "";
  const parsed = /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(source) ? Number(source) : NaN;
  const initial = Number.isFinite(parsed) ? parsed : min / 2 + max / 2;
  if (max < min) return { min, max, step, value: min };
  const bounded = Math.max(min, Math.min(max, initial));
  // Work on the exact decimal representations supplied through the toolkit.
  // Binary subtraction/division can lose a valid last step (0.1..0.3), while
  // fixed significant-digit rounding corrupts large integral slider values.
  const parts = [min, max, step, bounded].map(decimal);
  const exponent = Math.min(...parts.map((part) => part.exponent));
  const scaled = parts.map((part) => part.coefficient * 10n ** BigInt(part.exponent - exponent));
  const [lo, hi, increment, requested] = scaled;
  if (lo === undefined || hi === undefined || increment === undefined || requested === undefined)
    throw new Error("Slider range did not produce four scaled values");
  const distance = requested - lo;
  const nearest = distance / increment + ((distance % increment) * 2n >= increment ? 1n : 0n);
  const last = (hi - lo) / increment;
  const snapped = lo + (nearest > last ? last : nearest) * increment;
  const value = Number(`${String(snapped)}e${String(exponent)}`);
  return { min, max, step, value };
}
