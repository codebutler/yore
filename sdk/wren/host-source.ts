// The shim only exports new/interpret/free, not wrenAbortFiber. Catch JS
// failures before returning to EM_ASYNC_JS, then raise them in Wren through
// this wrapper. Error polling is LOCAL even in a worker (no second RPC).
// This bridge-private method name is reserved, never dispatched to the host.
export const TAKE_ERROR = "__wren.takeError";

export function hostSource(stdlib = false): string {
  return `
// Host primitives: strings and raw bytes in both directions.
// RawHost_ is the C bridge; Host turns rejected calls into Wren errors.
// Host.callJSON adds the stdlib's JSON envelope without changing the wire.
// Kept at the old host.wren length so other stdlib stack lines stay stable.
class RawHost_ {
  foreign static call(name, arg)
  foreign static callBin(name, arg)
}
class Host {
  static checked_(value) {
    var error = RawHost_.call("${TAKE_ERROR}", "")
    if (error != "") Fiber.abort(error)
    return value
  }
  static call(name, arg) { checked_(RawHost_.call(name, arg)) }
  static callBin(name, arg) { checked_(RawHost_.callBin(name, arg)) }
  ${
    stdlib
      ? `static callJSON(name, arg) { Callbacks_.resume_(JSON_.parse(Host.call(name, JSON_.stringify(arg)))) }
  static callJSON(name) { Host.callJSON(name, null) }`
      : ""
  }
}
`;
}
