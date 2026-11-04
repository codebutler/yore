import { test, expect } from "bun:test";
import { createVM } from "./index.ts";
import { createTestVM, deferred } from "./test-vm.ts";

test("dispose terminates an infinite wasm loop and the next worker runs", async () => {
  const entered = deferred<void>();
  const vm = await createVM({ thread: "worker", write: () => entered.resolve() });
  try {
    const active = vm.interpret('System.print("looping")\nwhile (true) {}').catch((e) => e.message);
    const queued = vm.interpret('System.print("never")').catch((e) => e.message);
    await entered.promise;
    vm.dispose();
    expect(await active).toBe("wren: VM disposed");
    expect(await queued).toBe("wren: VM disposed");
    const next = await createTestVM({ thread: "worker" });
    try {
      expect(await next.interpret('System.print("alive")')).toBe(0);
      expect(next.output()).toBe("alive\n");
    } finally {
      next.dispose();
    }
  } finally {
    vm.dispose();
  }
});

test("worker.onerror terminates its handle and rejects every pending interpret", async () => {
  const NativeWorker = globalThis.Worker;
  const workers: Worker[] = [];
  let terminated = false;
  globalThis.Worker = class extends NativeWorker {
    constructor(url: string | URL, options?: WorkerOptions) {
      super(url, options);
      workers.push(this);
    }
    override terminate() {
      terminated = true;
      super.terminate();
    }
  };
  const gate = deferred<string>();
  const entered = deferred<void>();
  const vm = await createTestVM({
    thread: "worker",
    methods: {
      slow: () => {
        entered.resolve();
        return gate.promise;
      },
    },
  }).finally(() => {
    globalThis.Worker = NativeWorker;
  });
  try {
    const active = vm.interpret('Host.call("slow", "")').catch((e) => e.message);
    const queued = vm.interpret('System.print("never")').catch((e) => e.message);
    await entered.promise;
    workers[0]!.dispatchEvent(
      new ErrorEvent("error", { message: "worker crashed", cancelable: true }),
    );
    expect(await active).toBe("worker crashed");
    expect(await queued).toBe("worker crashed");
    expect(terminated).toBe(true);
    expect(await vm.interpret("").catch((e) => e.message)).toBe("worker crashed");
    const fresh = await createTestVM({ thread: "worker" });
    expect(await fresh.interpret("System.print(42)")).toBe(0);
    fresh.dispose();
  } finally {
    gate.resolve("late");
    vm.dispose();
  }
});

test("Host.post is one-way and ordered with waited calls, inside a flush too (a waited call first applies the posts held before it), and reports failures", async () => {
  for (const thread of ["main", "worker"] as const) {
    const log: string[] = [];
    const vm = await createTestVM({
      thread,
      methods: {
        "probe.set": (a) => {
          log.push(`set ${a}`);
        },
        "probe.get": () => log.join("|"),
        "probe.fail": () => {
          throw new Error("no such thing");
        },
      },
    });
    try {
      const rc = await vm.interpret(`
Host.post("probe.set", "a")
System.print(Host.call("probe.get", ""))
Host.post("__wren.flush", "\\"begin\\"")
Host.post("probe.set", "b")
Host.post("probe.set", "c")
System.print(Host.call("probe.get", ""))
Host.post("__wren.flush", "\\"end\\"")
System.print(Host.call("probe.get", ""))
Host.post("probe.fail", "")
Host.post("probe.missing", "")
System.print(Host.call("probe.get", ""))
`);
      expect(rc).toBe(0);
      // A waited call inside the flush sees what was posted before it: the
      // held posts are applied first (a widget set up, then put in a shown
      // container, is shown set up).
      expect(vm.output()).toBe("set a\nset a|set b|set c\nset a|set b|set c\nset a|set b|set c\n");
      // Each failure is a runtime error naming the member, its stack trace
      // the frames the post was made in (its own line in the script).
      expect(
        vm
          .errors()
          .filter((e) => e.type === 1)
          .map((e) => e.message),
      ).toEqual(["probe.fail: no such thing", "probe.missing: no host method answers this call."]);
      expect(
        vm
          .errors()
          .filter((e) => e.type === 2 && e.message === "(script)")
          .map((e) => e.line),
      ).toEqual([10, 11]);
    } finally {
      vm.dispose();
    }
  }
});
