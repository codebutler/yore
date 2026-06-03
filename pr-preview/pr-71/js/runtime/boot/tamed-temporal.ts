// Tamed Temporal endowed into every SES compartment alongside the locale-only
// Intl intrinsic. The vendored polyfill's `Temporal.Now` reads the real system
// clock; the site presents as the early-2000s web, so `Now` must reflect the
// pinned 2003 instant (the same pin js/time.js applies to legacy Date code).
//
// Only `Now` is tamed: its methods derive from js/time.js now() (real
// month/day/time-of-day with the year forced to 2003). Every other class
// (PlainDate, Instant, Duration, …) is the polyfill's untouched — apps build
// arbitrary Temporal values normally; only "what time is it now" is pinned.
//
// HOST REALM (js/system/**, DOM-allowed): reads js/time.js. The returned
// Temporal is frozen so compartment code cannot mutate the shared instance.

import { Temporal as RawTemporal, toTemporalInstant } from "temporal";
import { now as pinnedNow } from "/legacy/time.js";

type TemporalNamespace = typeof RawTemporal;
type Now = TemporalNamespace["Now"];
type TimeZoneLike = RawTemporal.TimeZoneLike;

// The pinned instant: js/time.js now() returns a Date whose year is rewritten to
// 2003 (time-of-day untouched); its epoch-ms seeds a polyfill Instant so every
// Now method reads the same pinned moment.
function pinnedInstant(): InstanceType<TemporalNamespace["Instant"]> {
  return RawTemporal.Instant.fromEpochMilliseconds(pinnedNow().getTime());
}

// `Now` accessors take an optional timeZone; default to the host system zone
// (the polyfill's real Now.timeZoneId — the pin is on the year, not the zone).
function zoneOf(timeZone?: TimeZoneLike): TimeZoneLike {
  return timeZone ?? RawTemporal.Now.timeZoneId();
}

const tamedNow: Now = {
  [Symbol.toStringTag]: "Temporal.Now",
  instant: () => pinnedInstant(),
  timeZoneId: () => RawTemporal.Now.timeZoneId(),
  zonedDateTimeISO: (timeZone?: TimeZoneLike) => pinnedInstant().toZonedDateTimeISO(zoneOf(timeZone)),
  plainDateTimeISO: (timeZone?: TimeZoneLike) =>
    pinnedInstant().toZonedDateTimeISO(zoneOf(timeZone)).toPlainDateTime(),
  plainDateISO: (timeZone?: TimeZoneLike) =>
    pinnedInstant().toZonedDateTimeISO(zoneOf(timeZone)).toPlainDate(),
  plainTimeISO: (timeZone?: TimeZoneLike) =>
    pinnedInstant().toZonedDateTimeISO(zoneOf(timeZone)).toPlainTime(),
};

/**
 * The Temporal namespace endowed into compartments: the polyfill's classes
 * verbatim, with `Now` swapped for the 2003-pinned implementation. Frozen so a
 * compartment can't reach back through it into the host realm or mutate the
 * shared instance.
 */
const tamedTemporal: TemporalNamespace = { ...RawTemporal, Now: Object.freeze(tamedNow) };
Object.freeze(tamedTemporal);
export const Temporal: TemporalNamespace = tamedTemporal;

export { toTemporalInstant };
