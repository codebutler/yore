// System "current date" with the year pinned to 2003 — the site reads as
// the early-2000s web, so anything that shows a date to the user or builds
// a date-stamped URL (taskbar clock, Browser → Wayback Machine) goes
// through here. v2 reaches it through pc-os/time, so this is the single
// chokepoint for the whole system's wall-clock.
//
// Time-of-day fields are left alone; only the calendar year is rewritten.
//
// TESTING: setMockNow(epochMs) freezes the clock to a fixed instant so the
// readout/animation are deterministic (visual gate, e2e, unit tests); pass
// null (or clearMockNow()) to resume the live clock. When frozen the instant
// is returned verbatim — callers that need to match the pinned-year refs
// should freeze to a 2003 instant. The host wires this to `?mockTime=` +
// `__pcBoot.setMockTime` at boot; apps never touch it (it's not on pc-os/time).

const PINNED_YEAR = 2003;

// When non-null, the exact instant (epoch ms) now() returns — frozen for tests.
let frozenMs = null;

// Freeze the clock to a fixed instant (epoch ms or null to resume live time).
export function setMockNow(ms) {
  frozenMs = ms == null ? null : Number(ms);
}

export function clearMockNow() {
  frozenMs = null;
}

export function isClockMocked() {
  return frozenMs != null;
}

export function now() {
  if (frozenMs != null) return new Date(frozenMs);
  const d = new Date();
  d.setFullYear(PINNED_YEAR);
  return d;
}

export function yyyymmdd() {
  const d = now();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}${mm}${dd}`;
}
