// @ts-nocheck
import { test, expect } from "bun:test";
import { createBusBridge, BusError } from "./bus-bridge.ts";

// Tiny synchronous bus stub. fn signature matches sdk/system/bus.js.
function makeBus() {
  const subscribers = new Map(); // topic -> Set<fn>
  return {
    on: (topic, fn) => {
      if (!subscribers.has(topic)) subscribers.set(topic, new Set());
      subscribers.get(topic).add(fn);
      return () => subscribers.get(topic)?.delete(fn);
    },
    emit: (topic, payload) => {
      for (const fn of subscribers.get(topic) || []) fn(payload);
    },
    subscriberCount: (topic) => subscribers.get(topic)?.size ?? 0,
    totalSubscribers: () => Array.from(subscribers.values()).reduce((a, s) => a + s.size, 0),
  };
}

function makeBridge({
  publicTopics = ["window.opened", "window.closed", "vfs.itemAdded"],
  emittable = (t) => !publicTopics.includes(t),
} = {}) {
  const bus = makeBus();
  const interpretCalls = [];
  const bridge = createBusBridge({
    vmInterpret: async (src) => {
      interpretCalls.push(src);
      return 0;
    },
    bus,
    isPublic: (t) => publicTopics.includes(t),
    isEmittable: emittable,
    onWarn: () => {},
  });
  bridge.setPublicTopicsIterable(() => publicTopics);
  return { bus, bridge, interpretCalls };
}

test("on subscribes to bus and id is exposed via _topicForId", () => {
  const { bridge, bus } = makeBridge();
  bridge.on("window.opened", 1);
  expect(bus.subscriberCount("window.opened")).toBe(1);
  expect(bridge._topicForId(1)).toBe("window.opened");
  expect(bridge._subCount()).toBe(1);
});

test("on with unknown topic throws UNKNOWN_TOPIC", () => {
  const { bridge } = makeBridge();
  try {
    bridge.on("not.public", 1);
    throw new Error("should have thrown");
  } catch (e) {
    expect(e).toBeInstanceOf(BusError);
    expect(e.code).toBe("UNKNOWN_TOPIC");
  }
});

test("emit triggers JS-side bus when topic is emittable", () => {
  const { bridge, bus } = makeBridge({
    publicTopics: ["sys.locked"],
    emittable: (t) => t !== "sys.locked",
  });
  let received;
  bus.on("script.hello", (p) => {
    received = p;
  });
  bridge.emit("script.hello", { x: 1 });
  expect(received).toEqual({ x: 1 });
});

test("emit on an owned topic throws TOPIC_OWNED", () => {
  const { bridge } = makeBridge({
    publicTopics: ["window.opened"],
    emittable: (t) => t !== "window.opened",
  });
  try {
    bridge.emit("window.opened", {});
    throw new Error("should have thrown");
  } catch (e) {
    expect(e.code).toBe("TOPIC_OWNED");
  }
});

test("emit on non-string topic throws BAD_ARGS", () => {
  const { bridge } = makeBridge();
  try {
    bridge.emit(null, {});
    throw new Error("should have thrown");
  } catch (e) {
    expect(e.code).toBe("BAD_ARGS");
  }
});

test("bus emit on a subscribed topic queues a vm.interpret call", async () => {
  const { bridge, bus, interpretCalls } = makeBridge();
  bridge.on("vfs.itemAdded", 7);
  bus.emit("vfs.itemAdded", { path: "/Home/foo.txt", id: "42" });
  // The interpret call is fire-and-forget; let the microtask drain.
  await new Promise((r) => setTimeout(r, 0));
  expect(interpretCalls).toHaveLength(1);
  expect(interpretCalls[0]).toContain("BusDispatch_.fire(7,");
  // The payload is double-encoded so Wren can JSON.parse the inner.
  expect(interpretCalls[0]).toContain('\\"path\\":\\"/Home/foo.txt\\"');
});

test("payload % is escaped so Wren string interpolation can't fire", async () => {
  const { bridge, bus, interpretCalls } = makeBridge();
  bridge.on("vfs.itemAdded", 7);
  bus.emit("vfs.itemAdded", { text: "hi %(Chat.me) 100%" });
  await new Promise((r) => setTimeout(r, 0));
  expect(interpretCalls).toHaveLength(1);
  // Every % must arrive escaped as \% so Wren can't interpolate.
  expect(interpretCalls[0]).not.toMatch(/[^\\]%/);
  expect(interpretCalls[0]).toContain("\\%(Chat.me) 100\\%");
});

test("re-using the same id replaces the prior subscription", () => {
  const { bridge, bus } = makeBridge();
  bridge.on("window.opened", 1);
  bridge.on("window.closed", 1);
  // The first sub should be gone.
  expect(bus.subscriberCount("window.opened")).toBe(0);
  expect(bus.subscriberCount("window.closed")).toBe(1);
});

test("off unsubscribes one handler by id", () => {
  const { bridge, bus } = makeBridge();
  bridge.on("window.opened", 1);
  bridge.on("window.closed", 2);
  bridge.off(1);
  expect(bus.subscriberCount("window.opened")).toBe(0);
  expect(bus.subscriberCount("window.closed")).toBe(1);
  expect(bridge._subCount()).toBe(1);
});

test("off with an unknown id is a no-op", () => {
  const { bridge } = makeBridge();
  bridge.off(99); // doesn't throw
  expect(bridge._subCount()).toBe(0);
});

test("offAll drops every sub", () => {
  const { bridge, bus } = makeBridge();
  bridge.on("window.opened", 1);
  bridge.on("window.closed", 2);
  bridge.on("vfs.itemAdded", 3);
  bridge.offAll();
  expect(bridge._subCount()).toBe(0);
  expect(bus.totalSubscribers()).toBe(0);
});

test("dispose calls offAll and blocks subsequent on/emit", () => {
  const { bridge } = makeBridge();
  bridge.on("window.opened", 1);
  bridge.dispose();
  expect(bridge._subCount()).toBe(0);
  // After dispose, on throws VM_DISPOSED
  try {
    bridge.on("window.opened", 2);
    throw new Error("should have thrown");
  } catch (e) {
    expect(e.code).toBe("VM_DISPOSED");
  }
});

test("disposed bridge ignores in-flight delivers", async () => {
  const { bridge, bus, interpretCalls } = makeBridge();
  bridge.on("window.opened", 1);
  bridge.dispose();
  bus.emit("window.opened", {});
  await new Promise((r) => setTimeout(r, 0));
  expect(interpretCalls).toHaveLength(0);
});

test("onAny subscribes to every public topic", async () => {
  const { bridge, bus, interpretCalls } = makeBridge();
  bridge.onAny(42);
  bus.emit("window.opened", { a: 1 });
  bus.emit("vfs.itemAdded", { path: "/x" });
  await new Promise((r) => setTimeout(r, 0));
  expect(interpretCalls).toHaveLength(2);
  expect(interpretCalls[0]).toContain("BusDispatch_.fireAny(42,");
  expect(interpretCalls[0]).toContain('"window.opened"');
  expect(interpretCalls[1]).toContain('"vfs.itemAdded"');
});

test("payload sanitize drops non-JSONable values", async () => {
  const bus = makeBus();
  const interpretCalls = [];
  const sanitize = (v) => {
    if (v && typeof v === "object") {
      const out = {};
      for (const [k, val] of Object.entries(v)) {
        if (typeof val !== "function") out[k] = val;
      }
      return out;
    }
    return v;
  };
  const bridge = createBusBridge({
    vmInterpret: async (src) => {
      interpretCalls.push(src);
      return 0;
    },
    bus,
    isPublic: (t) => t === "x.y",
    isEmittable: () => true,
    sanitize,
    onWarn: () => {},
  });
  bridge.on("x.y", 1);
  bus.emit("x.y", { ok: 1, drop: () => {} });
  await new Promise((r) => setTimeout(r, 0));
  expect(interpretCalls[0]).toContain('\\"ok\\":1');
  expect(interpretCalls[0]).not.toContain("drop");
});

test("vmInterpret failure flows to onWarn and doesn't crash the bus", async () => {
  const bus = makeBus();
  const warnings = [];
  const bridge = createBusBridge({
    vmInterpret: () => Promise.reject(new Error("boom")),
    bus,
    isPublic: () => true,
    isEmittable: () => true,
    sanitize: (v) => v,
    onWarn: (e, topic) => warnings.push([topic, e.message]),
  });
  bridge.on("x.y", 1);
  bus.emit("x.y", {});
  await new Promise((r) => setTimeout(r, 0));
  expect(warnings).toEqual([["x.y", "boom"]]);
});
