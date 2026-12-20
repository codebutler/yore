import { rejects } from "node:assert/strict";
import { required as strictFixture } from "../../std/testing/required.ts";
import { expect, spyOn, test } from "bun:test";
import { Window } from "../../gui/toolkit.ts";
import { createSandboxEnvironment } from "../../gui/internal/sandbox-environment.ts";
import { blankProject } from "./project-model.ts";
import { prepareProgram } from "./program-source.ts";
import { ProgramSession } from "./program-session.ts";
import * as wren from "../index.ts";
import { defineService, implement, method, type WrenCallback } from "../bindings/index.ts";
import { emitWren, reachable } from "../bindings/emit-wren.ts";
import { t } from "../bindings/types.ts";
import type { ErrorReport } from "./run-bridge.ts";
import { answerAsks, askProgram } from "../../system/program/internal/program.ts";
import * as timers from "../../std/timers.ts";
import { wrenWorkers } from "../worker-factory.ts";
import type { Response } from "../worker-protocol.ts";

async function prepare() {
  const result = await prepareProgram(blankProject(), { readLibrary: () => Promise.resolve(null) });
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

test("Program.end terminates its worker while a completed interpret reply is held", async () => {
  const firstWindows: Window[] = [];
  const secondWindows: Window[] = [];
  const first = session((window) => firstWindows.push(window));
  const second = session((window) => secondWindows.push(window));
  const held = Promise.withResolvers<Extract<Response, { type: "result" }>>();
  const scheduledEnd = Promise.withResolvers<() => void>();
  const exited = Promise.withResolvers<undefined>();
  let target: number | null = null;
  let armed = false;
  let intercepted = 0;
  let terminations = 0;
  const create = wrenWorkers.create.bind(wrenWorkers);
  const factory = spyOn(wrenWorkers, "create").mockImplementationOnce(() => {
    const owned = create();
    const worker = owned.worker;
    return {
      signal: owned.signal,
      async dispose() {
        terminations++;
        await owned.dispose();
        exited.resolve(undefined);
      },
      worker: {
        postMessage(message, transfer) {
          if (armed && message.type === "interpret") target = message.id;
          worker.postMessage(message, transfer);
        },
        onMessage(listener) {
          return worker.onMessage((message) => {
            if (message.type === "result" && message.id === target) {
              intercepted++;
              held.resolve(message);
            } else listener(message);
          });
        },
        onError: (listener) => worker.onError(listener),
        onExit: (listener) => worker.onExit(listener),
        terminate: () => worker.terminate(),
      },
    };
  });
  const after = timers.after;
  const clock = spyOn(timers, "after").mockImplementation((ms, fn, options) => {
    const timer = after(ms, fn, options);
    if (options?.signal === first.owner.signal && ms === 0) {
      timer.enabled = false;
      scheduledEnd.resolve(() => {
        timer.cancel();
        fn();
      });
    }
    return timer;
  });
  try {
    const prepared = await prepare();
    const one = await first.owner.open(prepared, { thread: "worker" });
    const two = await second.owner.open(prepared, { thread: "worker" });
    const show = 'import "gui/toolkit" for Window\nvar win = Window.new()\nwin.show()';
    expect((await first.owner.execute(show)).rc).toBe(0);
    expect((await second.owner.execute(show)).rc).toBe(0);
    expect(firstWindows).toHaveLength(1);
    expect(secondWindows).toHaveLength(1);
    let settled = false;
    armed = true;
    const requestedEnd = first.owner
      .execute('import "system/program" for Program\nProgram.end()')
      .then(
        (result) => ({ result }),
        (error: unknown) => ({ error }),
      )
      .finally(() => {
        settled = true;
      });
    const releaseEnd = await scheduledEnd.promise;
    const reply = await held.promise;
    expect(reply).toHaveProperty("result", 0);
    expect(intercepted).toBe(1);
    expect(settled).toBe(false);
    expect(one.alive()).toBe(true);
    expect(first.owner.signal.aborted).toBe(false);
    releaseEnd();
    const outcome = await requestedEnd;
    expect(outcome).toHaveProperty("error");
    if ("error" in outcome) {
      expect(outcome.error).toBeInstanceOf(Error);
      expect(outcome.error).toHaveProperty("message", "wren: VM disposed");
    }
    await exited.promise;
    expect(terminations).toBe(1);
    expect(first.owner.signal.aborted).toBe(true);
    expect(one.alive()).toBe(false);
    expect(strictFixture(firstWindows[0], "expected firstWindows[0]").lifecycle).toBe("disposed");
    expect(first.owner.forms()).toEqual([]);
    expect(second.owner.signal.aborted).toBe(false);
    expect(strictFixture(secondWindows[0], "expected secondWindows[0]").lifecycle).toBe("mounted");
    expect(two.alive()).toBe(true);
    expect((await second.owner.execute("System.print(42)")).rc).toBe(0);
  } finally {
    armed = false;
    clock.mockRestore();
    factory.mockRestore();
    await first.owner.dispose();
    await second.owner.dispose();
    first.environment.dispose();
    second.environment.dispose();
  }
});

for (const kind of ["verb", "export"] as const) {
  for (const outcome of ["answer", "reject", "end"] as const) {
    test(`${kind} admission ${outcome} leaves delivery and End owned by the session`, async () => {
      const { environment } = createSandboxEnvironment();
      const gate = Promise.withResolvers<undefined>();
      const admissions: unknown[] = [];
      const owner = new ProgramSession({
        environment,
        program: { title: "Admission", path: "" },
        beforeAsk: (requestedKind, name) => {
          admissions.push([requestedKind, name]);
          return gate.promise;
        },
      });
      const delivered: unknown[] = [];
      answerAsks(owner.program, kind, "probe", (request) => {
        delivered.push(request.value);
        request.answer("answered");
      });
      const asking = askProgram(owner.program, kind, "probe", "payload").then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );
      try {
        expect(admissions).toEqual([[kind, "probe"]]);
        expect(delivered).toEqual([]);
        if (outcome === "answer") {
          gate.resolve(undefined);
          expect(await asking).toEqual({ value: "answered" });
          expect(delivered).toEqual(["payload"]);
        } else {
          if (outcome === "end") await owner.dispose();
          else gate.reject(new Error("admission refused"));
          // End must answer while admission is still held, not after it.
          const result = await asking;
          expect(result).toHaveProperty("error");
          expect((result as { error: Error }).error.message).toBe(
            outcome === "end" ? "The app has ended." : "admission refused",
          );
          gate.resolve(undefined);
          await gate.promise.catch(() => {});
          expect(delivered).toEqual([]);
        }
      } finally {
        gate.resolve(undefined);
        await owner.dispose();
        environment.dispose();
      }
    });
  }
}

test("a form keeps its lifetime through awaited Unload, then a fresh copy gets a fresh lifetime", async () => {
  const { owner, environment } = session();
  const entered = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  const form = new Window().onUnload(async () => {
    entered.resolve(undefined);
    await release.promise;
  });
  const adopted = owner.adopt("f_1", form);
  try {
    await form.show(null, owner.signal, undefined, undefined, environment);
    const closing = form.close();
    await entered.promise;
    expect(adopted.signal.aborted).toBe(false);
    expect(owner.form("f_1")).toBe(adopted);
    release.resolve(undefined);
    await closing;
    expect(adopted.signal.aborted).toBe(true);
    expect(owner.form("f_1")).toBeNull();
    const next = owner.adopt("f_1", new Window());
    expect(next.signal).not.toBe(adopted.signal);
    expect(next.signal.aborted).toBe(false);
  } finally {
    release.resolve(undefined);
    await owner.dispose();
    environment.dispose();
  }
});

test("End disposes an unshown loaded form and tolerates a reentrant End", async () => {
  const { owner, environment } = session();
  const form = new Window();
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
      const ending = new Promise<void>((resolve) => {
        first.owner.signal.addEventListener(
          "abort",
          () => {
            resolve();
          },
          { once: true },
        );
      });
      const requestedEnd = first.owner
        .execute('import "system/program" for Program\nProgram.end()')
        .catch((error: unknown) => {
          expect(error).toBeInstanceOf(Error);
          expect((error as Error).message).toBe("wren: VM disposed");
          return null;
        });
      await ending;
      await first.owner.dispose();
      const endResult = await requestedEnd;
      if (endResult !== null) expect(endResult.rc).toBe(0);
      expect(one.alive()).toBe(false);
      expect(strictFixture(firstWindows[0], "expected firstWindows[0]").lifecycle).toBe("disposed");
      expect(strictFixture(secondWindows[0], "expected secondWindows[0]").lifecycle).toBe(
        "mounted",
      );
      expect(two.alive()).toBe(true);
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
    const release = Promise.withResolvers<undefined>();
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
      release.resolve(undefined);
      await rejects(opening, /The program has ended/);
      await ended;
      expect(disposed).toHaveBeenCalledTimes(1);
      expect(owner.vm).toBeNull();
      expect(owner.bindings).toBeNull();
      await rejects(owner.open(prepared, { thread }), /The program has ended/);
      expect(environment.disposed).toBe(false);
    } finally {
      release.resolve(undefined);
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
    const first = owner.adopt("f_1", new Window());
    const second = owner.adopt("f_2", new Window());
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
      await rejects(ending, /Program teardown failed/);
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
var inner = Callbacks_.own_(Windows.Window1, Fn.new {
  Fiber.abort("inner failure")
})
var outer = Callbacks_.own_(Windows.Window1, Fn.new {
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
      const waiting = Promise.withResolvers<undefined>();
      const returned = Promise.withResolvers<undefined>();
      const release = Promise.withResolvers<undefined>();
      const settled = Promise.withResolvers<undefined>();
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
                done: () => {
                  returned.resolve(undefined);
                },
                postFail: () => {
                  throw new Error("outer post failure");
                },
                keep: ({ fn }) => {
                  callback = fn;
                },
                wait: () => {
                  waiting.resolve(undefined);
                  return release.promise;
                },
              }),
            ],
            onBlockSettled: ({ kind, reports }) => {
              if (kind !== "fire") return;
              eventReports.push(...reports);
              settled.resolve(undefined);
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
          expect(strictFixture(eventReports[0], "expected eventReports[0]").context).toBeNumber();
        } else expect(output.join("")).toBe("inner failure\n");
        release.resolve(undefined);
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
          context: strictFixture(outer.reports.at(-1), "expected outer.reports.at(-1)").context,
        });
        if (!caught)
          expect(strictFixture(eventReports[0], "expected eventReports[0]").context).not.toBe(
            strictFixture(outer.reports.at(-1), "expected outer.reports.at(-1)").context,
          );
        expect(outer.reports.at(-1)).toMatchObject({ line: outerLine });
        expect(
          strictFixture(outer.reports.at(-1), "expected outer.reports.at(-1)").context,
        ).toBeNumber();
        expect(next.rc).toBe(2);
        expect(next.reports.map((r) => r.message)).toEqual(["queued failure"]);
        expect((await owner.execute("null")).reports).toEqual([]);
      } finally {
        release.resolve(undefined);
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
    const entered = Promise.withResolvers<undefined>();
    const releaseHost = Promise.withResolvers<undefined>();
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
                entered.resolve(undefined);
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
      await rejects(active);
      await rejects(queued, /ended/);
    } finally {
      releaseHost.resolve(undefined);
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
    await rejects(rejected, /engine rejected/);
    expect((await next).rc).toBe(0);
    interpret.mockRestore();
  } finally {
    factory.mockRestore();
    await owner.dispose();
    environment.dispose();
  }
});

for (const thread of ["main", "worker"] as const) {
  for (const nested of [false, true]) {
    test(`${thread}: ${nested ? "nested invocations of the same callback" : "a successful early callback"} keep each delivery's post reports`, async () => {
      const { owner, environment } = session();
      const base = await prepare();
      const prepared = {
        ...base,
        prelude: base.prelude + "\n" + emitWren(reachable([ExecutionProbe])),
        source: {
          ...base.source,
          source:
            base.source.source +
            `
class DeliveryProbe {
  static run() {
    var count = 0
    ExecutionProbe.keep {
      count = count + 1
      if (count == 2) Fiber.abort("nested failure")
      ExecutionProbe.postFail()
      ${nested ? "ExecutionProbe.wait()" : "ExecutionProbe.done()"}
    }
    ExecutionProbe.wait()
  }
}`,
        },
      };
      const entered = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()];
      const release = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()];
      const returned = Promise.withResolvers<undefined>();
      const failed = Promise.withResolvers<undefined>();
      const reports: ErrorReport[][] = [];
      const deliveries: { id: number; run: number | null }[] = [];
      let waits = 0;
      let callback!: WrenCallback<Record<string, never>>;
      try {
        await owner.open(prepared, {
          thread,
          hosts: {
            bindings: [
              implement(ExecutionProbe, {
                keep: ({ fn }) => {
                  callback = fn;
                },
                wait: () => {
                  const i = waits++;
                  strictFixture(entered[i], "expected entered[i]").resolve(undefined);
                  return strictFixture(release[i], "expected release[i]").promise;
                },
                done: () => {
                  returned.resolve(undefined);
                },
                postFail: () => {
                  throw new Error("delivery post failed");
                },
              }),
            ],
            onBlockSettled: (settled) => {
              if (settled.kind !== "fire") return;
              reports.push(settled.reports);
              deliveries.push({ id: settled.id, run: settled.run });
              if (settled.failed !== null) failed.resolve(undefined);
            },
          },
        });
        expect((await owner.bootstrap(prepared)).result.rc).toBe(0);
        const active = owner.execute("DeliveryProbe.run()", { library: true });
        void active.catch(() => {});
        await strictFixture(entered[0], "expected entered[0]").promise;
        callback({});
        if (nested) {
          await strictFixture(entered[1], "expected entered[1]").promise;
          callback({});
          await failed.promise;
          expect(reports.map((r) => r.map((x) => x.message))).toEqual([["nested failure"]]);
          strictFixture(release[1], "expected release[1]").resolve(undefined);
        } else await returned.promise;
        strictFixture(release[0], "expected release[0]").resolve(undefined);
        const result = await active;
        expect(result.rc).toBe(0);
        expect(result.reports).toEqual([]);
        expect(reports.map((r) => r.map((x) => x.message))).toEqual([
          ...(nested ? [["nested failure"]] : []),
          ["executionprobe.postFail: delivery post failed"],
        ]);
        expect(
          strictFixture(
            strictFixture(reports.at(-1), "expected reports.at(-1)")[0],
            "expected reports.at(-1)![0]",
          ).post,
        ).toBe(true);
        expect(deliveries.every((d) => d.run !== null)).toBe(true);
        expect(new Set(deliveries.map((d) => d.run)).size).toBe(deliveries.length);
        if (nested)
          expect(strictFixture(deliveries[0], "expected deliveries[0]").id).toBe(
            strictFixture(deliveries[1], "expected deliveries[1]").id,
          );
        expect((await owner.execute("null")).reports).toEqual([]);
      } finally {
        for (const held of release) held.resolve(undefined);
        await owner.dispose();
        environment.dispose();
      }
    });
  }
}

for (const thread of ["main", "worker"] as const) {
  for (const waitForReturn of [false, true]) {
    test(`${thread}: early asks ${waitForReturn ? "after handler return" : "before handler return"} keep nested failures and deferred answers separate`, async () => {
      const { owner, environment } = session();
      const base = await prepare();
      const prepared = {
        ...base,
        prelude: base.prelude + "\n" + emitWren(reachable([ExecutionProbe])),
        source: {
          ...base.source,
          source:
            base.source.source +
            `
import "system/program" for Program
class AskProbe {
  static run() {
    var deferred = null
    Program.onVerb("probe") {|req|
      var mode = req.args["mode"]
      if (mode == "fail") Fiber.abort("inner ask failed")
      if (mode == "outer") {
        ExecutionProbe.wait()
        req.answer("outer answer")
      } else if (mode == "defer") {
        deferred = req
        ExecutionProbe.done()
      } else if (mode == "reply") {
        deferred.answer("later answer")
        req.answer("replied")
      } else {
        req.answer("immediate answer")
      }
    }
    ExecutionProbe.wait()
  }
}`,
        },
      };
      const entered = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()];
      const release = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()];
      const deferredReturned = Promise.withResolvers<undefined>();
      let waits = 0;
      let lastAskedRun = 0;
      const completed = new Map<number, ReturnType<typeof Promise.withResolvers<undefined>>>();
      const completion = (run: number) => {
        let value = completed.get(run);
        if (!value) completed.set(run, (value = Promise.withResolvers<undefined>()));
        return value;
      };
      const tell = (mode: string) => {
        const answer = askProgram(owner.program, "verb", "probe", { mode });
        lastAskedRun = strictFixture(
          strictFixture(owner.bindings, "expected owner.bindings").lastFired(),
          "expected owner.bindings!.lastFired()",
        ).run;
        return answer;
      };
      try {
        await owner.open(prepared, {
          thread,
          hosts: {
            onBlockSettled: ({ run }) => {
              if (run !== null) completion(run).resolve(undefined);
            },
            bindings: [
              implement(ExecutionProbe, {
                keep() {},
                postFail() {},
                done: () => {
                  deferredReturned.resolve(undefined);
                },
                wait: () => {
                  const i = waits++;
                  strictFixture(entered[i], "expected entered[i]").resolve(undefined);
                  return strictFixture(release[i], "expected release[i]").promise;
                },
              }),
            ],
          },
        });
        expect((await owner.bootstrap(prepared)).result.rc).toBe(0);
        const active = owner.execute("AskProbe.run()", { library: true });
        void active.catch(() => {});
        await strictFixture(entered[0], "expected entered[0]").promise;
        expect(await tell("now")).toBe("immediate answer");
        // Both timings are valid: an answer can arrive before its handler
        // returns, or the next ask can be made from its completion observer.
        if (waitForReturn) await completion(lastAskedRun).promise;
        const outer = tell("outer");
        const outerRun = lastAskedRun;
        void outer.catch(() => {});
        await strictFixture(entered[1], "expected entered[1]").promise;
        // Await first: Bun 1.4.2 pending .rejects matchers starve Worker messages.
        const innerError = await tell("fail").then(
          () => null,
          (error: unknown) => error,
        );
        expect(innerError).toBeInstanceOf(Error);
        expect((innerError as Error).message).toBe("inner ask failed");
        strictFixture(release[1], "expected release[1]").resolve(undefined);
        expect(await outer).toBe("outer answer");
        if (waitForReturn) await completion(outerRun).promise;
        const delayed = tell("defer");
        const delayedRun = lastAskedRun;
        let outcome = "pending";
        void delayed.then(
          () => {
            outcome = "answered";
          },
          () => {
            outcome = "failed";
          },
        );
        await deferredReturned.promise;
        await completion(delayedRun).promise;
        expect(outcome).toBe("pending");
        expect(await tell("reply")).toBe("replied");
        expect(await delayed).toBe("later answer");
        strictFixture(release[0], "expected release[0]").resolve(undefined);
        expect((await active).rc).toBe(0);
      } finally {
        for (const held of release) held.resolve(undefined);
        await owner.dispose();
        environment.dispose();
      }
    });
  }
}

test("a shipped Wren program is marked shipped, never trusted, and still runs host calls", async () => {
  const { programSpec } = await import("../../system/program/internal/program.ts");
  const { environment } = createSandboxEnvironment({});
  const plain = new ProgramSession({ environment, program: { title: "Script", path: "" } });
  const shipped = new ProgramSession({
    environment,
    shipped: true,
    program: { title: "Cards", path: "/Apps/Personal", app: "cards" },
  });
  try {
    expect(programSpec(plain.program).shipped).toBe(false);
    expect(programSpec(shipped.program).shipped).toBe(true);
    // The bindings refuse to run a script as a trusted Program: a shipped
    // one is not trusted, so its host calls go through.
    expect(programSpec(shipped.program).trusted).toBe(false);
    await shipped.open(await prepare(), { thread: "worker" });
    const show = 'import "gui/toolkit" for Window\nvar win = Window.new()\nwin.show()';
    expect((await shipped.execute(show)).rc).toBe(0);
  } finally {
    await plain.dispose();
    await shipped.dispose();
    environment.dispose();
  }
});
