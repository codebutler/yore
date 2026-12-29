// Writes times and dates for one reader: their language, and the hours they
// chose. sdk/system/time-format.ts does it for the user; a test run and a
// design preview have a reader of their own (sdk/wren/runtime/test-time.ts).
import type { HourChoice, TimeTextOptions } from "../../time-format.ts";

export interface TimeReader {
  hours(): HourChoice;
  /** Undefined is the engine's own. */
  locale(): string | undefined;
}

export interface ClockText {
  usesTwelveHours(): boolean;
  timeText(ms: number, options?: TimeTextOptions): string;
  dateTimeText(ms: number): string;
}

/** Who reads in a test run: the same on every computer. */
export const ENGLISH: TimeReader = { hours: () => "auto", locale: () => "en-US" };

/** The space before AM is a narrow one, which the pixel faces do not have. */
const NARROW = /\u202f/g;

export function clockText(reader: TimeReader): ClockText {
  const formats = new Map<string, Intl.DateTimeFormat>();
  const format = (options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat => {
    const choice = reader.hours();
    const locale = reader.locale();
    const cycle =
      choice === "auto" ? {} : ({ hourCycle: choice === "12" ? "h12" : "h23" } as const);
    const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    const key = JSON.stringify([locale, zone, choice, options]);
    let made = formats.get(key);
    if (!made) formats.set(key, (made = new Intl.DateTimeFormat(locale, { ...options, ...cycle })));
    return made;
  };
  return {
    usesTwelveHours: () => format({ hour: "numeric" }).resolvedOptions().hour12 === true,
    timeText: (ms, options = {}) =>
      format({
        hour: "numeric",
        minute: "2-digit",
        ...(options.seconds ? { second: "2-digit" } : {}),
      })
        .format(ms)
        .replace(NARROW, " "),
    dateTimeText: (ms) =>
      format({
        year: "numeric",
        month: "numeric",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        second: "2-digit",
      })
        .format(ms)
        .replace(NARROW, " "),
  };
}
