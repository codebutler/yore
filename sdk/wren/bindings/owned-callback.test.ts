import { required as strictFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { createVM } from "../index.ts";
import { deferred, until } from "../test-vm.ts";
import { defineClass, defineService, implement, method, type WrenCallback } from "./index.ts";
import { emitWren, reachable } from "./emit-wren.ts";
import { t } from "./types.ts";
import type { HostBindings } from "./dispatch.ts";
import type { Caller } from "./define.ts";
import type { VMOptions, WrenDebugPause } from "../types.ts";

const Owner = defineClass("ContextOwner", { description: "Owns a synchronous callback." });
const Probe = defineService("ContextProbe", {
  description: "Records the owner at each host boundary.",
  methods: {
    owner: method({ name: t.string }, t.handle(Owner), "Get an owner."),
    see: method({ mark: t.string }, t.void, "Record the caller."),
    post: method({ mark: t.string }, t.void, "Record a posted caller.", { nowait: true }),
    bytes: method({ bytes: t.bytes }, t.int, "Record a binary call."),
    wait: method({}, t.void, "Wait until released."),
    keep: method({ fn: t.fn({}) }, t.void, "Keep a host callback."),
    releaseKept: method({}, t.void, "Release the kept host callback."),
  },
});

async function fixture(
  thread: "main" | "worker",
  options: Pick<VMOptions, "debug" | "watchdog"> = {},
) {
  const a = new AbortController();
  const b = new AbortController();
  const root = new AbortController();
  const owners = {
    a: implement(Owner, { props: {}, methods: {} }),
    b: implement(Owner, { props: {}, methods: {} }),
  };
  const seen: string[] = [];
  const output: string[] = [];
  const errors: Array<{ type: number; line: number; message: string; context?: number }> = [];
  const waiting = deferred<undefined>();
  const blocks: WrenCallback<Record<string, never>>[] = [];
  let bindings!: HostBindings;
  const record = (mark: string, caller: Caller) => {
    const name =
      caller.signal === a.signal
        ? "a"
        : caller.signal === b.signal
          ? "b"
          : caller.signal === root.signal
            ? "root"
            : "released";
    seen.push(`${mark}:${name}:${String(caller.signal.aborted)}`);
  };
  const vm = await createVM({
    ...options,
    thread,
    stdlib: true,
    library: emitWren(reachable([Probe])),
    write: (text) => void output.push(text),
    onError: (type, _module, line, message, _post, context) =>
      void errors.push({ type, line, message, context }),
    hosts: {
      caller: () => ({ signal: root.signal }),
      blockCaller: (_id, subscribed, owner) => {
        const instance = owner ?? subscribed?.instance;
        return instance === owners.a
          ? { signal: a.signal }
          : instance === owners.b
            ? { signal: b.signal }
            : undefined;
      },
      onBindings: (value) => void (bindings = value),
      bindings: [
        implement(Probe, {
          owner: ({ name }) => owners[name as "a" | "b"],
          see: ({ mark }, caller) => {
            record(mark, caller);
          },
          post: ({ mark }, caller) => {
            record(mark, caller);
          },
          bytes: ({ bytes }, caller) => {
            record("binary", caller);
            return bytes.length;
          },
          wait: () => waiting.promise,
          keep: ({ fn }) => void blocks.push(fn),
          releaseKept: () => {
            blocks.at(-1)?.release();
          },
        }),
      ],
    },
  });
  return {
    vm,
    a,
    b,
    seen,
    errors,
    output,
    waiting,
    blocks,
    bindings,
    dispose: () => {
      waiting.resolve(undefined);
      return vm.dispose();
    },
  };
}

test("debug evaluation has its own context and restores the stopped callback, including at an error stop", async () => {
  const pauses: WrenDebugPause[] = [];
  const f = await fixture("worker", {
    debug: { stopOnErrors: true, onPause: (pause) => void pauses.push(pause) },
  });
  try {
    const debug = strictFixture(f.vm.debugger, "expected f.vm.debugger");
    debug.setBreakpoints([3]);
    const active = f.vm.interpret(
      `var a = ContextProbe.owner("a")
var owned = Callbacks_.own_(a, Fn.new {
  ContextProbe.see("before")
  Fiber.abort("original failure")
})
owned[1].call([])`,
      { debug: true },
    );
    await until(() => pauses.length === 1, "pause in owned callback");
    expect(pauses[0]).toMatchObject({ line: 3 });
    expect(pauses[0]?.context).toBeGreaterThan(0);
    expect(await debug.evaluate('ContextProbe.see("evaluation")')).toMatchObject({ ok: true });
    expect(await debug.evaluate('Fiber.abort("evaluation failure")')).toMatchObject({
      ok: false,
      kind: "runtime",
      message: "evaluation failure",
    });
    debug.resume("continue");
    await until(() => pauses.length === 2, "stop on the original error");
    expect(pauses[1]).toMatchObject({ reason: "error", line: 4, message: "original failure" });
    expect(pauses[1]?.context).toBe(pauses[0]?.context);
    expect(await debug.evaluate('ContextProbe.see("error-evaluation")')).toMatchObject({
      ok: true,
    });
    expect(await debug.evaluate('Fiber.abort("nested error")')).toMatchObject({ ok: false });
    debug.resume("continue");
    expect(await active).toBe(2);
    expect(f.seen).toEqual([
      "evaluation:root:false",
      "before:a:false",
      "error-evaluation:root:false",
    ]);
    expect(f.errors.filter((error) => error.type === 1)).toHaveLength(1);
    expect(f.errors.find((error) => error.type === 1)).toMatchObject({
      message: "original failure",
    });
    expect(f.errors.find((error) => error.type === 1)?.context).toBeGreaterThan(0);
    expect(f.errors.find((error) => error.type === 1)?.context).toBe(pauses[0]?.context);
    expect(f.errors.find((error) => error.type === 2)?.line).toBe(4);
    expect(await f.vm.interpret('ContextProbe.see("after")', { library: true })).toBe(0);
    expect(f.seen.at(-1)).toBe("after:root:false");
  } finally {
    await f.dispose();
  }
});

test("watchdog End preserves the failing owner and restores the next invocation's context", async () => {
  const flagged = deferred<undefined>();
  const f = await fixture("worker", {
    watchdog: {
      budgetMs: 50,
      onNotResponding: () => {
        flagged.resolve(undefined);
      },
    },
  });
  try {
    const active = f.vm.interpret(`var a = ContextProbe.owner("a")
var owned = Callbacks_.own_(a, Fn.new {
  ContextProbe.see("before")
  while (true) {}
})
owned[1].call([])`);
    await flagged.promise;
    strictFixture(f.vm.watchdog, "expected f.vm.watchdog").end();
    expect(await active).toBe(2);
    expect(f.errors.filter((error) => error.type === 1)).toHaveLength(1);
    expect(f.errors.find((error) => error.type === 1)?.context).toBeGreaterThan(0);
    expect(await f.vm.interpret('ContextProbe.see("after")', { library: true })).toBe(0);
    expect(f.seen).toEqual(["before:a:false", "after:root:false"]);
  } finally {
    await f.dispose();
  }
}, 15_000);

for (const thread of ["main", "worker"] as const) {
  test(`${thread}: a user class named Fn cannot impersonate a tagged closure`, async () => {
    const f = await fixture(thread);
    try {
      expect(
        await f.vm.interpret(`var probe = Fn.new {
  class Fn {
    construct new() {}
  }
  Callbacks_.tagContext_(Fn.new(), 1)
}
System.print(Fiber.new { probe.call() }.try())
ContextProbe.see("after")`),
      ).toBe(0);
      expect(f.output.join("")).toContain("Expected a callback function");
      expect(f.errors).toEqual([]);
      expect(f.seen).toEqual(["after:root:false"]);
    } finally {
      await f.dispose();
    }
  });

  test(`${thread}: an early host callback overrides a suspended owned callback and then restores it`, async () => {
    const f = await fixture(thread);
    try {
      expect(
        await f.vm.interpret(`var a = ContextProbe.owner("a")
var b = ContextProbe.owner("b")
var register = Callbacks_.own_(b, Fn.new {
  ContextProbe.keep { ContextProbe.see("early") }
})
register[1].call([])
var owned = Callbacks_.own_(a, Fn.new {
  ContextProbe.see("before")
  ContextProbe.wait()
  ContextProbe.see("after")
})`),
      ).toBe(0);
      const active = f.vm.interpret("owned[1].call([])", { library: true });
      await until(() => f.bindings.parked(), "outer callback waits");
      strictFixture(f.blocks[0], "expected f.blocks[0]")({});
      await until(() => f.seen.includes("early:b:false"), "early callback runs as B");
      f.waiting.resolve(undefined);
      expect(await active).toBe(0);
      expect(f.seen).toEqual(["before:a:false", "early:b:false", "after:a:false"]);
      expect(f.errors).toEqual([]);
    } finally {
      await f.dispose();
    }
  });

  test(`${thread}: invalid owners and duplicate ids fail synchronously before callback invocation`, async () => {
    const f = await fixture(thread);
    try {
      expect(
        await f.vm.interpret(`var a = ContextProbe.owner("a")
var owned = Callbacks_.own_(a, Fn.new { ContextProbe.see("valid") })
System.print(Fiber.new { Host.callJSON("__wren.own", {"id": owned[0], "owner": a.id_}) }.try())
System.print(Fiber.new { Host.callJSON("__wren.own", {"id": 0, "owner": a.id_}) }.try())
System.print(Fiber.new { Host.callJSON("__wren.own", {"id": 12345, "owner": "missing"}) }.try())
System.print(Fiber.new { Callbacks_.tagContext_(null, 1) }.try())
owned[1].call([])`),
      ).toBe(0);
      expect(f.errors).toEqual([]);
      expect(f.output.join("")).toContain("already adopted callback id");
      expect(f.output.join("")).toContain("owner no longer exists");
      expect(f.output.join("")).toContain("Expected a callback function");
      expect(f.seen).toEqual(["valid:a:false"]);
    } finally {
      await f.dispose();
    }
  });

  test(`${thread}: owned callbacks keep synchronous return, nested and recursive caller scopes`, async () => {
    const f = await fixture(thread);
    try {
      expect(
        await f.vm.interpret(`var a = ContextProbe.owner("a")
var b = ContextProbe.owner("b")
var inner = Callbacks_.own_(b, Fn.new {|n|
  ContextProbe.see("inner")
  return n + 1
})
var recurse
recurse = Callbacks_.own_(a, Fn.new {|n|
  if (n > 0) return recurse[1].call([n-1])
  ContextProbe.see("before")
  var result = inner[1].call([41])
  ContextProbe.see("after")
  return result
})
System.print(recurse[1].call([3]))
ContextProbe.see("outside")`),
      ).toBe(0);
      expect(f.errors).toEqual([]);
      expect(f.output.join("")).toBe("42\n");
      expect(f.seen).toEqual([
        "before:a:false",
        "inner:b:false",
        "after:a:false",
        "outside:root:false",
      ]);
    } finally {
      await f.dispose();
    }
  });

  test(`${thread}: posted and binary calls retain their captured owner across a buffered flush`, async () => {
    const f = await fixture(thread);
    try {
      expect(
        await f.vm.interpret(`var a = ContextProbe.owner("a")
var owned = Callbacks_.own_(a, Fn.new {
  ContextProbe.post("positional")
  Host.postJSON("${Probe.wire}.post", {"mark": "json"})
})
Host.postJSON("__wren.flush", "begin")
owned[1].call([])
Host.postJSON("__wren.flush", "end")
var binary = Callbacks_.own_(a, Fn.new { ContextProbe.bytes("abc") })
System.print(binary[1].call([]))`),
      ).toBe(0);
      expect(f.errors).toEqual([]);
      expect(f.seen).toEqual(["positional:a:false", "json:a:false", "binary:a:false"]);
      expect(f.output.join("")).toBe("3\n");
    } finally {
      await f.dispose();
    }
  });

  test(`${thread}: release and owner abort prevent later invocations without restoring an outer owner`, async () => {
    const f = await fixture(thread);
    try {
      expect(
        await f.vm.interpret(`var a = ContextProbe.owner("a")
var owned = Callbacks_.own_(a, Fn.new { System.print("should not run") })
Callbacks_.releaseOwned_(owned)
owned[1].call([])
var aborted = Callbacks_.own_(a, Fn.new { System.print("aborted should not run") })`),
      ).toBe(0);
      f.a.abort();
      // Abort queues release ahead of this interpret on both VM threads.
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(await f.vm.interpret('aborted[1].call([])\nContextProbe.see("outside")')).toBe(0);
      expect(f.errors).toEqual([]);
      expect(f.output).toEqual([]);
      expect(f.seen).toEqual(["outside:root:false"]);
    } finally {
      await f.dispose();
    }
  });

  test(`${thread}: a released suspended invocation sees an aborted caller, never its outer scope`, async () => {
    const f = await fixture(thread);
    try {
      const active = f.vm.interpret(`var a = ContextProbe.owner("a")
var owned = Callbacks_.own_(a, Fn.new {
  ContextProbe.wait()
  ContextProbe.see("resumed")
})
owned[1].call([])`);
      await until(() => f.bindings.parked(), "owned callback waits");
      f.a.abort();
      f.waiting.resolve(undefined);
      expect(await active).toBe(0);
      expect(f.errors).toEqual([]);
      expect(f.seen).toEqual(["resumed:released:true"]);
    } finally {
      await f.dispose();
    }
  });

  test(`${thread}: caught errors keep identity; uncaught errors retain the original line and callback id`, async () => {
    const f = await fixture(thread);
    try {
      expect(
        await f.vm.interpret(`var a = ContextProbe.owner("a")
var value = ["same error"]
var owned = Callbacks_.own_(a, Fn.new {
  Fiber.abort(value)
})
System.print(Object.same(Fiber.new { owned[1].call([]) }.try(), value))
ContextProbe.see("restored")`),
      ).toBe(0);
      expect(f.errors).toEqual([]);
      expect(f.output.join("")).toBe("true\n");
      expect(f.seen).toEqual(["restored:root:false"]);
      expect(await f.vm.interpret("owned[1].call([])", { library: true })).toBe(2);
      expect(f.errors.filter((e) => e.type === 1)).toHaveLength(1);
      expect(f.errors.find((e) => e.type === 1)?.context).toBeGreaterThan(0);
      expect(f.errors.find((e) => e.type === 2)?.line).toBe(4);
    } finally {
      await f.dispose();
    }
  });

  test(`${thread}: a host callback that releases itself while running retains its owner until it returns`, async () => {
    const f = await fixture(thread);
    try {
      expect(
        await f.vm.interpret(`var a = ContextProbe.owner("a")
var owned = Callbacks_.own_(a, Fn.new {
  ContextProbe.keep(Fn.new {
    ContextProbe.see("before-release")
    ContextProbe.releaseKept()
    ContextProbe.see("after-release")
  })
})
owned[1].call([])`),
      ).toBe(0);
      const kept = strictFixture(f.blocks.at(-1), "expected kept callback");
      kept.call({});
      await until(() => f.seen.length >= 2, "kept callback completes after self-release");
      // A second invocation after self-release is dropped.
      kept.call({});
      expect(await f.vm.interpret("null")).toBe(0);
      expect(f.errors).toEqual([]);
      expect(f.seen).toEqual(["before-release:a:false", "after-release:a:false"]);
    } finally {
      await f.dispose();
    }
  });
}
