/**
 * How the user reads the time: with twelve hours or with twenty-four.
 *
 * Unless they chose, it goes by their language. Every program that writes a
 * time of day asks here, so that all of them agree with the taskbar's clock.
 *
 * @wren-service
 */
import { formatLocale } from "../platform/format-locale.ts";
import { onLocalStorageKeyChange } from "../platform/storage.ts";
import { systemPreference } from "../platform/system-preferences.ts";
import { storage } from "./prefs/app-state.ts";

/** The hours of a clock: "auto" is what the user's language has. */
export type HourChoice = "auto" | "12" | "24";

const KEY = systemPreference("yore.time.hours");

const handlers = new Set<() => void>();
let told: HourChoice = "auto";
let stopFollowing = () => {};
function tell(): void {
  const now = hourChoice();
  if (now === told) return;
  told = now;
  for (const handler of [...handlers]) handler();
}

/**
 * What the user chose: "12", "24", or "auto" for what their language has.
 *
 * @example
 * ```wren
 * import "system/time-format" for TimeFormat
 * System.print(TimeFormat.hourChoice()) //> auto
 * ```
 */
export function hourChoice(): HourChoice {
  const kept = storage.get(KEY);
  return kept === "12" || kept === "24" ? kept : "auto";
}

/**
 * Chooses the clock's hours for every program.
 *
 * @example
 * ```wren
 * import "system/time-format" for TimeFormat
 * TimeFormat.setHourChoice("24")
 * System.print(TimeFormat.usesTwelveHours()) //> false
 * ```
 */
export function setHourChoice(choice: HourChoice): void {
  storage.set(KEY, choice);
  if (handlers.size) tell();
}

/** The space before AM is a narrow one, which the pixel faces do not have. */
const NARROW = /\u202f/g;

const formats = new Map<string, Intl.DateTimeFormat>();
function format(options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const choice = hourChoice();
  const cycle = choice === "auto" ? {} : ({ hourCycle: choice === "12" ? "h12" : "h23" } as const);
  const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const key = JSON.stringify([formatLocale(), zone, choice, options]);
  let made = formats.get(key);
  if (!made)
    formats.set(key, (made = new Intl.DateTimeFormat(formatLocale(), { ...options, ...cycle })));
  return made;
}

/**
 * Whether times are written with twelve hours, and AM or PM.
 *
 * @example
 * ```wren
 * import "system/time-format" for TimeFormat
 * var hour = 14
 * System.print(TimeFormat.usesTwelveHours() ? "%(hour - 12) PM" : "%(hour):00") //> 2 PM
 * ```
 */
export function usesTwelveHours(): boolean {
  return format({ hour: "numeric" }).resolvedOptions().hour12 === true;
}

/** What a written time holds besides its hour and minute. */
export interface TimeTextOptions {
  /** Its seconds too. */
  readonly seconds?: boolean;
}

/**
 * The time of day of a moment (milliseconds since 1970): "2:05 PM" or "14:05".
 *
 * @example
 * ```wren
 * import "std/time" for Time
 * import "system/time-format" for TimeFormat
 * var now = TimeFormat.timeText(Time.now())
 * ```
 */
export function timeText(ms: number, options: TimeTextOptions = {}): string {
  return format({
    hour: "numeric",
    minute: "2-digit",
    ...(options.seconds ? { second: "2-digit" } : {}),
  })
    .format(ms)
    .replace(NARROW, " ");
}

/** The day and the time of a moment (milliseconds since 1970), as the user's language writes them. */
export function dateTimeText(ms: number): string {
  return format({
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  })
    .format(ms)
    .replace(NARROW, " ");
}

/** What `onHoursChange` listens with. */
export interface HoursChangeOptions {
  /** Ends it. */
  readonly signal?: AbortSignal;
}

/**
 * Calls handler each time the user chooses other hours.
 *
 * @example
 * ```wren
 * import "system/time-format" for TimeFormat
 * TimeFormat.onHoursChange { System.print(TimeFormat.hourChoice()) }
 * ```
 *
 * @wren-callback handler held
 */
export function onHoursChange(handler: () => void, options: HoursChangeOptions = {}): void {
  const { signal } = options;
  if (signal?.aborted) return;
  if (!handlers.size) {
    told = hourChoice();
    try {
      stopFollowing = onLocalStorageKeyChange(KEY, tell);
    } catch {
      // An app's worker hears of no other program's choices.
    }
  }
  const heard = () => {
    handler();
  };
  handlers.add(heard);
  signal?.addEventListener(
    "abort",
    () => {
      handlers.delete(heard);
      if (!handlers.size) stopFollowing();
    },
    { once: true },
  );
}
