import { expect, spyOn, test } from "bun:test";
import { Form } from "../../gui/form.ts";
import { createSandboxEnvironment } from "../../gui/internal/sandbox-environment.ts";
import type { Window } from "../../gui/internal/widgets/window.ts";
import { blankProject } from "./project-model.ts";
import { prepareProgram } from "./program-source.ts";
import { ProgramSession } from "./program-session.ts";
import * as wren from "../index.ts";
import { defineService, implement, method, type WrenCallback } from "../bindings/index.ts";
import { emitWren, reachable } from "../bindings/emit-wren.ts";
import { t } from "../bindings/types.ts";
import type { ErrorReport } from "./run-bridge.ts";

async function prepare() {
  const result = await prepareProgram(blankProject(), { readLibrary: async () => null });
  if (!result.ok) throw new Error("fixture preparation failed");
  return result.program;
}

function session(onWindow?: (window: Window) => void) {
  const { environment } = createSandboxEnvironment({
    onWindow: (shown) => onWindow?.(shown.window),
  });
  const owner = new ProgramSession({
    environment,
    program: { title: "Session", path: "" },
  });
  return { owner, environment };
}

test("a form keeps its lifetime through awaited Unload, then a fresh copy gets a fresh lifetime", async () => {
  const { owner, environment } = session();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const form = new Form().onUnload(async () => {
    entered.resolve();
    await release.promise;
  });
  const adopted = owner.adopt("f_1", form);
  try {
    await form.show(null, owner.signal, undefined, undefined, environment);
    const closing = form.close();
    await entered.promise;
    expect(adopted.signal.aborted).toBe(false);
    expect(owner.form("f_1")).toBe(adopted);
    release.resolve();
    await closing;
    expect(adopted.signal.aborted).toBe(true);
    expect(owner.form("f_1")).toBeNull();
    const next = owner.adopt("f_1", new Form());
    expect(next.signal).not.toBe(adopted.signal);
    expect(next.signal.aborted).toBe(false);
  } finally {
    release.resolve();
    await owner.dispose();
    environment.dispose();
  }
});

test("End disposes an unshown loaded form and tolerates a reentrant End", async () => {
  const { owner, environment } = session();
  const form = new Form();
  const adopted = owner.adopt("f_1", form);
  await form.load();
  let repeated: Promise<void> | undefined;
  owner.signal.addEventListener("abort", () => {
    repeated = owner.dispose();
  });
  const ended = owner.dispose();
  expect(repeated).toBe(ended);
  await ended;
  expect(adopted.signal.aborted).toBe(true);
  expect(form.lifecycle).toBe("disposed");
  expect(owner.forms()).toEqual([]);
  expect(environment.disposed).toBe(false);
  environment.dispose();
});

for (const thread of ["main", "worker"] as const) {
  test(`${thread}: Wren Program.end ends only its own session and leaves the other usable`, async () => {
    const firstWindows: Window[] = [];
    const secondWindows: Window[] = [];
    const first = session((window) => firstWindows.push(window));
    const second = session((window) => secondWindows.push(window));
    const prepared = await prepare();
    const output: string[] = [];
    try {
      const one = await first.owner.open(prepared, { thread });
      const two = await second.owner.open(prepared, { thread, write: (text) => output.push(text) });
      const show = 'import "gui/toolkit" for Window\nvar win = Window.new()\nwin.show()';
      expect((await first.owner.execute(show)).rc).toBe(0);
      expect((await second.owner.execute(show)).rc).toBe(0);
      expect(firstWindows).toHaveLength(1);
      expect(secondWindows).toHaveLength(1);
      const ending = new Promise<void>((resolve) =>
        first.owner.signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      expect(
        (await first.owner.execute('import "system/program" for Program\nProgram.end()')).rc,
      ).toBe(0);
      await ending;
      await first.owner.dispose();
      expect(one.alive()).toBe(false);
      expect(firstWindows[0]!.lifecycle).toBe("disposed");
      expect(secondWindows[0]!.lifecycle).toBe("mounted");
      expect(first.environment.disposed).toBe(false);
      expect(second.environment.disposed).toBe(false);
      expect((await second.owner.execute('System.print("still running")')).rc).toBe(0);
      expect(output.join("")).toBe("still running\n");
    } finally {
      await first.owner.dispose();
      await second.owner.dispose();
      first.environment.dispose();
      second.environment.dispose();
    }
  });

  test(`${thread}: a VM that finishes acquisition after End is disposed before it can start`, async () => {
    const { owner, environment } = session();
    const prepared = await prepare();
    const acquired = Promise.withResolvers<wren.WrenVM>();
    const release = Promise.withResolvers<void>();
    const create = wren.createVM;
    const factory = spyOn(wren, "createVM").mockImplementation(async (options) => {
      const vm = await create(options);
      acquired.resolve(vm);
      await release.promise;
      return vm;
    });
    const opening = owner.open(prepared, { thread });
    try {
      const vm = await acquired.promise;
      const disposed = spyOn(vm, "dispose");
      const ended = owner.dispose();
      expect(owner.signal.aborted).toBe(true);
      release.resolve();
      await expect(opening).rejects.toThrow("The program has ended");
      await ended;
      expect(disposed).toHaveBeenCalledTimes(1);
      expect(owner.vm).toBeNull();
      expect(owner.bindings).toBeNull();
      await expect(owner.open(prepared, { thread })).rejects.toThrow("The program has ended");
      expect(environment.disposed).toBe(false);
    } finally {
      release.resolve();
      factory.mockRestore();
      await owner.dispose();
      environment.dispose();
    }
  });
}

for (const phase of ["ending", "released", "cleanup", "form"] as const)
  test(`a ${phase} failure cannot strand forms or the VM during End`, async () => {
    const { environment } = createSandboxEnvironment();
    const owner = new ProgramSession({
      environment,
      program: { title: "Throwing observer", path: "" },
      ...(phase === "form"
        ? {}
        : {
            [phase]: () => {
              throw new Error("observer failed");
            },
          }),
    });
    const first = owner.adopt("f_1", new Form());
    const second = owner.adopt("f_2", new Form());
    if (phase === "form") {
      const dispose = first.host.dispose.bind(first.host);
      spyOn(first.host, "dispose").mockImplementation(() => {
        dispose();
        throw new Error("form failed");
      });
    }
    const vm = await owner.open(await prepare(), { thread: "main" });
    try {
      const ending = owner.dispose();
      await expect(ending).rejects.toThrow("Program teardown failed");
      expect(owner.dispose()).toBe(ending);
      expect(first.host.lifecycle).toBe("disposed");
      expect(second.host.lifecycle).toBe("disposed");
      expect(first.signal.aborted).toBe(true);
      expect(second.signal.aborted).toBe(true);
      expect(owner.forms()).toEqual([]);
      expect(vm.alive()).toBe(false);
      expect(environment.disposed).toBe(false);
    } finally {
      await owner.dispose().catch(() => {});
      environment.dispose();
    }
  });

const ExecutionProbe = defineService("ExecutionProbe", {
  description: "Synchronize an outer call and an early callback.",
  methods: {
    keep: method({ fn: t.fn({}) }, t.void, "Save the callback."),
    wait: method({}, t.void, "Hold the outer call."),
    done: method({}, t.void, "The caught callback returned."),
    postFail: method({}, t.void, "Fail an outer posted call.", { nowait: true }),
  },
});

for (const thread of ["main", "worker"] as const) {
  for (const caught of [false, true]) {
    test(`${thread}: ${caught ? "caught" : "uncaught"} inner callback reports remain separate from the waiting outer and queued execute`, async () => {
      const { owner, environment } = session();
      const base = await prepare();
      const execution = `class Execution {
  static run() {
var inner = Callbacks_.own_(Forms.Form1, Fn.new {
  Fiber.abort("inner failure")
})
var outer = Callbacks_.own_(Forms.Form1, Fn.new {
  ExecutionProbe.postFail()
  ExecutionProbe.keep {
    ${caught ? "System.print(Fiber.new { inner[1].call([]) }.try())\n    ExecutionProbe.done()" : "inner[1].call([])"}
  }
  ExecutionProbe.wait()
  Fiber.abort("outer failure")
})
outer[1].call([])

  }
}`;
      const source = base.source.source + "\n" + execution;
      const innerLine =
        source.split("\n").findIndex((line) => line.includes('Fiber.abort("inner failure")')) + 1;
      const postLine =
        source.split("\n").findIndex((line) => line.includes("ExecutionProbe.postFail()")) + 1;
      const outerLine =
        source.split("\n").findIndex((line) => line.includes('Fiber.abort("outer failure")')) + 1;
      const prepared = {
        ...base,
        source: { ...base.source, source },
        prelude: base.prelude + "\n" + emitWren(reachable([ExecutionProbe])),
      };
      const waiting = Promise.withResolvers<void>();
      const returned = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const settled = Promise.withResolvers<void>();
      let callback!: WrenCallback<Record<string, never>>;
      const eventReports: ErrorReport[] = [];
      const output: string[] = [];
      try {
        await owner.open(prepared, {
          thread,
          write: (text) => output.push(text),
          hosts: {
            bindings: [
              implement(ExecutionProbe, {
                done: () => returned.resolve(),
                postFail: () => {
                  throw new Error("outer post failure");
                },
                keep: ({ fn }) => {
                  callback = fn;
                },
                wait: () => {
                  waiting.resolve();
                  return release.promise;
                },
              }),
            ],
            onBlockSettled: ({ kind, reports }) => {
              if (kind !== "fire") return;
              eventReports.push(...reports);
              settled.resolve();
            },
          },
        });
        expect((await owner.bootstrap(prepared)).result.rc).toBe(0);
        const active = owner.execute("Execution.run()", { library: true });
        void active.catch(() => {});
        await waiting.promise;
        const queued = owner.execute('Fiber.abort("queued failure")');
        void queued.catch(() => {});
        callback({});
        await (caught ? returned.promise : settled.promise);
        expect(eventReports.map((r) => r.message)).toEqual(caught ? [] : ["inner failure"]);
        if (!caught) {
          expect(eventReports[0]).toMatchObject({ kind: "runtime", line: innerLine });
          expect(eventReports[0]!.context).toBeNumber();
        } else expect(output.join("")).toBe("inner failure\n");
        release.resolve();
        const outer = await active;
        const next = await queued;
        expect(outer.rc).toBe(2);
        expect(outer.reports.map((r) => r.message)).toEqual([
          "executionprobe.postFail: outer post failure",
          "outer failure",
        ]);
        expect(outer.reports[0]).toMatchObject({
          post: true,
          line: postLine,
          context: outer.reports.at(-1)!.context,
        });
        if (!caught) expect(eventReports[0]!.context).not.toBe(outer.reports.at(-1)!.context);
        expect(outer.reports.at(-1)).toMatchObject({ line: outerLine });
        expect(outer.reports.at(-1)!.context).toBeNumber();
        expect(next.rc).toBe(2);
        expect(next.reports.map((r) => r.message)).toEqual(["queued failure"]);
        expect((await owner.execute("null")).reports).toEqual([]);
      } finally {
        release.resolve();
        await owner.dispose();
        environment.dispose();
      }
    });
  }
}

for (const thread of ["main", "worker"] as const) {
  test(`${thread}: End rejects the active and queued executes without waiting for a host call`, async () => {
    const { owner, environment } = session();
    const base = await prepare();
    const entered = Promise.withResolvers<void>();
    const releaseHost = Promise.withResolvers<void>();
    const prepared = {
      ...base,
      prelude: base.prelude + "\n" + emitWren(reachable([ExecutionProbe])),
    };
    try {
      await owner.open(prepared, {
        thread,
        hosts: {
          bindings: [
            implement(ExecutionProbe, {
              keep() {},
              done() {},
              postFail() {},
              wait: () => {
                entered.resolve();
                return releaseHost.promise;
              },
            }),
          ],
        },
      });
      const active = owner.execute("ExecutionProbe.wait()");
      void active.catch(() => {});
      await entered.promise;
      const queued = owner.execute('System.print("must not run")');
      void queued.catch(() => {});
      await owner.dispose();
      await expect(active).rejects.toThrow();
      await expect(queued).rejects.toThrow("ended");
    } finally {
      releaseHost.resolve();
      await owner.dispose();
      environment.dispose();
    }
  });
}

test("a rejected VM interpret advances the execution queue", async () => {
  const { owner, environment } = session();
  const prepared = await prepare();
  const create = wren.createVM;
  let actual!: wren.WrenVM;
  const factory = spyOn(wren, "createVM").mockImplementation(async (options) => {
    actual = await create(options);
    return actual;
  });
  try {
    await owner.open(prepared, { thread: "main" });
    factory.mockRestore();
    const interpret = spyOn(actual, "interpret").mockRejectedValueOnce(
      new Error("engine rejected"),
    );
    const rejected = owner.execute("null");
    const next = owner.execute("null");
    await expect(rejected).rejects.toThrow("engine rejected");
    expect((await next).rc).toBe(0);
    interpret.mockRestore();
  } finally {
    factory.mockRestore();
    await owner.dispose();
    environment.dispose();
  }
});
