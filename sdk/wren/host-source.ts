// The shim only exports new/interpret/free, not wrenAbortFiber. Catch JS
// failures before returning to EM_ASYNC_JS, then raise them in Wren through
// this wrapper. Error polling is LOCAL even in a worker (no second RPC).
// This bridge-private method name is reserved, never dispatched to the host.
export const TAKE_ERROR = "__wren.takeError";
// A one-way host call (`Host.post`): rides the synchronous local foreign, so
// the fiber never parks; the page applies it in order with the waited calls
// (one FIFO channel) and reports a failure asynchronously, by member name.
export const POST = "__wren.post";
// A generated post whose arguments cross as positional typed slots, not a
// JSON map (emit-wren's `postArgs`): `LocalHost_.local(POST_ARGS, wire,
// receiver?, a, b, …)`; wren_host.c appends the caller's frames as the last
// slot, and the page decodes by the member's parameter types.
export const POST_ARGS = "__wren.postArgs";
// Where a reactive flush begins and ends (std/signal's hostFlush_): the
// posts between them land on the page as one batch.
export const FLUSH = "__wren.flush";

export function hostSource(stdlib = false): string {
  return `
// RawHost_ bridges strings and bytes; Host turns rejected calls into Wren errors.
// Host.callJSON adds the stdlib's JSON envelope without changing the wire;
// Host.stringify writes it in C (RawHost_.json), JSON_ only for what C cannot.
class RawHost_ {
  foreign static call(name, arg)
  foreign static callBin(name, arg)
  foreign static encodeLists(wire, header, lists, names, bytes)
  foreign static json(value, a, b, c, d, e, f, g, h, i, j, k, l, m, n, o)
}
class Host {
  static checked_(value) {
    var error = RawHost_.call("${TAKE_ERROR}", "")
    if (error != "") Fiber.abort(error)
    return value
  }
  static call(name, arg) { checked_(RawHost_.call(name, arg)) }
  static callBin(name, arg) { checked_(RawHost_.callBin(name, arg)) }
  static encodeLists(wire, header, lists, names, bytes) { RawHost_.encodeLists(wire, header, lists, names, bytes) }
  static post(name, arg) { LocalHost_.local("${POST}", name, arg) }
  ${
    stdlib
      ? `static callJSON(name, arg) { Callbacks_.resume_(JSON_.parse(Host.call(name, Host.stringify(arg)))) }
  static callJSON(name) { Host.callJSON(name, null) }
  static postJSON(name, arg) { Host.post(name, Host.stringify(arg)) }
  static stringify(v) { RawHost_.json(v, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null) || JSON_.stringify(v) }`
      : ""
  }
}
// LocalHost_ is the synchronous twin, answered in the VM's own thread by
// worker-placed modules (wren_host.c's fn_local): an id, then typed slots.
class LocalHost_ {
  foreign static local(a0)
  foreign static local(a0,a1)
  foreign static local(a0,a1,a2)
  foreign static local(a0,a1,a2,a3)
  foreign static local(a0,a1,a2,a3,a4)
  foreign static local(a0,a1,a2,a3,a4,a5)
  foreign static local(a0,a1,a2,a3,a4,a5,a6)
  foreign static local(a0,a1,a2,a3,a4,a5,a6,a7)
  foreign static local(a0,a1,a2,a3,a4,a5,a6,a7,a8)
  foreign static local(a0,a1,a2,a3,a4,a5,a6,a7,a8,a9)
  foreign static local(a0,a1,a2,a3,a4,a5,a6,a7,a8,a9,a10)
  foreign static local(a0,a1,a2,a3,a4,a5,a6,a7,a8,a9,a10,a11)
  foreign static local(a0,a1,a2,a3,a4,a5,a6,a7,a8,a9,a10,a11,a12)
  foreign static local(a0,a1,a2,a3,a4,a5,a6,a7,a8,a9,a10,a11,a12,a13)
  foreign static local(a0,a1,a2,a3,a4,a5,a6,a7,a8,a9,a10,a11,a12,a13,a14)
  foreign static local(a0,a1,a2,a3,a4,a5,a6,a7,a8,a9,a10,a11,a12,a13,a14,a15)
}
// Holds the id of an object the VM's thread made; collecting it frees that.
foreign class LocalRef_ {
  construct new(id) {}
}
`;
}
