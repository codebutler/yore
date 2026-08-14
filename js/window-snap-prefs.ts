// Snap-windows-to-grid preference.
//
// Window drag/resize normally snaps to the 10px desktop cell grid (elastic
// while dragging, hard snap on release). Default ON — the long-standing
// behavior. Appearance settings (and the console knob below) can turn it off
// for free placement. Kept DOM-light so it imports clean under `bun test`.
//
//     yoreSnap.get()       // → true
//     yoreSnap.set(false)  // persists across reloads

const KEY = "yore.desktop.snap";

let cached: boolean | undefined;

function load(): boolean {
  if (cached !== undefined) return cached;
  let on = true;
  try {
    on = localStorage.getItem(KEY) !== "0";
  } catch {
    // no localStorage (headless tests) — stay at the default
  }
  cached = on;
  return on;
}

export function snapEnabled(): boolean {
  return load();
}

export function setSnapEnabled(on: boolean): boolean {
  const v = !!on;
  cached = v;
  try {
    localStorage.setItem(KEY, v ? "1" : "0");
  } catch {
    // ignore
  }
  return v;
}

if (typeof window !== "undefined") {
  (window as typeof window & { yoreSnap?: unknown }).yoreSnap = {
    get: snapEnabled,
    set: setSnapEnabled,
  };
}
