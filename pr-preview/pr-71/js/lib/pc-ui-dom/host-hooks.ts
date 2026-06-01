// Unforgeable host-element wiring channel.
//
// SECURITY (Phase 1 code-review CRITICAL #1/#3): host-realm pc-ui-dom widgets
// (the Window widget) need the realized HTMLElement to wire window-manager
// registration / drag / resize / titlebar buttons. Carrying that callback on
// the spec's `attrs` (the old `_mount` attr) was a full sandbox escape: an app
// `App()` returns an arbitrary object, so it could forge — or mutate onto a
// real spec — `attrs._mount = (el) => el.ownerDocument.defaultView.fetch(...)`
// and the renderer would hand it a live host element + the host realm.
//
// Instead the hook lives in a module-private WeakMap keyed by the spec OBJECT.
// Only host-realm code that imports this module (window.ts, primitives-impl.ts)
// can set/read it. An app:
//   - cannot reach the WeakMap (this module is not in the SES module map; pc-ui
//     never re-exports it), so it cannot register a hook on a forged spec; and
//   - cannot inject one onto a real spec, because the hook is NOT stored on the
//     spec object — mutating spec.attrs does nothing.
// realize() reads the hook ONLY from here, never from app-supplied data.

type MountHook = (el: HTMLElement) => void;

const MOUNT_HOOKS = new WeakMap<object, MountHook>();

// Host-realm widgets register their element-wiring hook against the spec they
// built. `spec` must be a host-created spec object (Window's Box specs).
export function setMountHook(spec: object, hook: MountHook): void {
  MOUNT_HOOKS.set(spec, hook);
}

// realize() calls this; returns undefined for any app-forged / unregistered
// spec, so app data can never trigger host-element wiring.
export function getMountHook(spec: object): MountHook | undefined {
  return MOUNT_HOOKS.get(spec);
}
