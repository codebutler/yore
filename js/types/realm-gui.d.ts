// Type-only protocol for the ShadowRealm GUI bridge (js/realm/, and the
// realm-side app modules like js/apps/calc/app.realm.js). Pure metadata
// for tsc/IntelliSense — never loaded at runtime. Ambient (no import/
// export), picked up via the js/types/**/*.d.ts include in jsconfig.json.
//
// The ShadowRealm callable boundary only lets PRIMITIVES and FUNCTIONS
// cross. This protocol is expressed entirely in those terms, and the
// types below make that contract checkable on both sides:
//   - the host implements RealmGuiCalls (tsc checks the impl matches);
//   - the realm app calls RealmSyscall (tsc derives each call's arg list
//     and return type from the method name — typos and wrong shapes are
//     compile errors).

/** Opaque control handle. The host mints these (small integers) and keeps
 *  the handle→Element map; the realm only ever hands one back to syscall.
 *  Branded so a stray `number` can't be passed where a handle is required. */
type RealmHandle = number & { readonly __realmHandle: unique symbol };

/** Control kinds the host knows how to instantiate. */
type RealmControlKind = "window" | "label" | "button" | "grid";

/** Settable properties. `value` is always a primitive (see RealmGuiCalls). */
type RealmProp = "text" | "class" | "pending" | "gridColumns" | "span" | "title";

/** A click handler — takes nothing, returns nothing. Crosses as a function. */
type RealmClickHandler = () => void;

/** A key handler. Receives only primitive fields of the host KeyboardEvent;
 *  returns true to consume the key (stop the host's key broker). */
type RealmKeyHandler = (key: string, ctrl: boolean, meta: boolean, alt: boolean) => boolean;

/** The host capability table — every "system call" the realm can make.
 *  Each signature takes only primitives + functions, so every call is
 *  legal across the callable boundary. The host implements this object;
 *  tsc verifies the implementation against it. */
interface RealmGuiCalls {
  create(kind: RealmControlKind): RealmHandle;
  set(id: RealmHandle, prop: RealmProp, value: string | number | boolean): void;
  add(parent: RealmHandle, child: RealmHandle): void;
  connectClick(id: RealmHandle, fn: RealmClickHandler): void;
  connectKey(id: RealmHandle, fn: RealmKeyHandler): void;
}

/** The single function that crosses the boundary into the realm. Generic
 *  over the method name K, so the trailing args and the return type are
 *  pulled straight from RealmGuiCalls[K]: `syscall("create", "button")`
 *  is typed RealmHandle, `syscall("set", id, "bogus", 1)` is an error. */
type RealmSyscall = <K extends keyof RealmGuiCalls>(
  method: K,
  ...args: Parameters<RealmGuiCalls[K]>
) => ReturnType<RealmGuiCalls[K]>;
