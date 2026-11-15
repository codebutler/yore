// HTML date/time values use a timezone-free numeric domain. Keep parsing and
// constraint checks independent of the host timezone (including DST gaps).
export type DateInputType = "date" | "time" | "datetime-local";
/** What a date/time value may be: its kind and the range and step it keeps to. */
export interface DateConstraints {
  /** Which value: a date, a time, or both. */
  type: DateInputType;
  /** The earliest value allowed. */
  min?: string;
  /** The latest value allowed. */
  max?: string;
  /** The step between allowed values (seconds for a time, days for a date). */
  step?: string;
  /** The value steps count from (min when absent). */
  stepBase?: string;
}
const DAY = 86400000;
export function parseDateValue(type: DateInputType, value: string): number | null {
  if (type === "datetime-local") {
    const parts = value.split(/[T ]/);
    if (parts.length !== 2) return null;
    const datePart = parts[0];
    const timePart = parts[1];
    if (datePart === undefined || timePart === undefined) return null;
    const date = parseDateValue("date", datePart);
    const time = parseDateValue("time", timePart);
    return date == null || time == null ? null : date + time;
  }
  if (type === "time") {
    const parts = /^(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/.exec(value);
    if (!parts) return null;
    const h = Number(parts[1]),
      m = Number(parts[2]),
      s = Number(parts[3] || 0);
    if (h > 23 || m > 59 || s > 59) return null;
    return ((h * 60 + m) * 60 + s) * 1000 + Number((parts[4] || "").padEnd(3, "0"));
  }
  const parts = /^(\d{4,})-(\d{2})-(\d{2})$/.exec(value);
  if (!parts) return null;
  const year = Number(parts[1]),
    month = Number(parts[2]),
    day = Number(parts[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  const number = date.getTime();
  return Number.isFinite(number) && date.getUTCMonth() === month - 1 ? number : null;
}

/** The value a date or time field commits. Native inputs expose an empty
 * value for an incomplete or invalid edit; the shared Skia editor keeps its
 * draft visible until commit and then adopts this same value shape. */
export function committedDateInputValue(type: "date" | "time", value: string): string {
  return value === "" || parseDateValue(type, value) !== null ? value : "";
}

export function dateValueError(value: string, options: DateConstraints): string | null {
  if (!value) return null; // Clearing is allowed even when the form is required.
  const number = parseDateValue(options.type, value);
  if (number == null)
    return options.type === "date"
      ? "Enter a date as YYYY-MM-DD."
      : options.type === "time"
        ? "Enter a time as HH:MM or HH:MM:SS."
        : "Enter a date and time as YYYY-MM-DDTHH:MM.";
  const min = parseDateValue(options.type, options.min || "");
  const max = parseDateValue(options.type, options.max || "");
  const wrapped = options.type === "time" && min != null && max != null && min > max;
  if (
    wrapped
      ? number < min && number > max
      : (min != null && number < min) || (max != null && number > max)
  ) {
    return `Choose a value ${options.min ? `from ${options.min}` : ""}${options.max ? ` through ${options.max}` : ""}.`;
  }
  if (options.step !== "any") {
    const scale = options.type === "date" ? DAY : 1000;
    const rawStep = options.step || "";
    const parsedStep = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(rawStep)
      ? Number(rawStep)
      : NaN;
    const step =
      (Number.isFinite(parsedStep) && parsedStep > 0
        ? parsedStep
        : options.type === "date"
          ? 1
          : 60) * scale;
    const base = min ?? parseDateValue(options.type, options.stepBase || "") ?? 0;
    const ticks = (number - base) / step;
    if (Math.abs(ticks - Math.round(ticks)) > 1e-7)
      return `Choose a value in steps of ${String(step / scale)} ${options.type === "date" ? "days" : "seconds"}.`;
  }
  return null;
}

export function dateString(date: Date): string {
  return `${String(date.getUTCFullYear()).padStart(4, "0")}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}
