// Desktop-effect toggles.
//
// The Compiz-era extras (wobbly drag/resize, the burn-on-close) are on by
// default wherever the html-in-canvas hosts are live, and off everywhere else
// — they need a window texture, which only the permanent hosts can give us.
// A user who finds jelly windows silly can turn one off from the console:
//
//     yoreFx.set("wobbly", false)   // persists across reloads
//     yoreFx.get("burn")            // → true
//     yoreFx.list()                 // → { wobbly: false, burn: true }
//
// Same shape (and same reasoning) as `js/anim-speed.ts`'s console knob: a
// knob worth having, not worth a control panel. Kept DOM-light so it imports
// clean under `bun test`.

export type FxName = "wobbly" | "burn";

const KEY_PREFIX = "yore.fx.";
const NAMES: FxName[] = ["wobbly", "burn"];

const overrides = new Map<FxName, boolean>();

function load(name: FxName): boolean {
  const cached = overrides.get(name);
  if (cached !== undefined) return cached;
  let on = true;
  try {
    on = localStorage.getItem(KEY_PREFIX + name) !== "0";
  } catch {
    // no localStorage (headless tests) — stay at the default
  }
  overrides.set(name, on);
  return on;
}

export function fxEnabled(name: FxName): boolean {
  return load(name);
}

export function setFxEnabled(name: FxName, on: boolean): boolean {
  const v = !!on;
  overrides.set(name, v);
  try {
    localStorage.setItem(KEY_PREFIX + name, v ? "1" : "0");
  } catch {
    // ignore
  }
  return v;
}

export function fxList(): Record<FxName, boolean> {
  const out = {} as Record<FxName, boolean>;
  for (const n of NAMES) out[n] = fxEnabled(n);
  return out;
}

if (typeof window !== "undefined") {
  (window as typeof window & { yoreFx?: unknown }).yoreFx = {
    get: fxEnabled,
    set: setFxEnabled,
    list: fxList,
  };
}
