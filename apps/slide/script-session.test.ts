import { expect, spyOn, test } from "bun:test";
import { required } from "../../sdk/std/testing/required.ts";
import * as dialogs from "../../sdk/system/dialog.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { createVM } from "../../sdk/wren/index.ts";
import { SLIDE_PRELUDE } from "./script-prelude.ts";
import { createScriptSession, type ScriptSessionVm, type ScriptVmFactory } from "./script.ts";

const api = () => ({ go() {}, count: 3, current: () => 0 });

test("an unused script session never creates a VM and closes synchronously", async () => {
  let created = 0;
  const makeVM: ScriptVmFactory = () => {
    created++;
    return Promise.reject(new Error("unused session must not create a VM"));
  };
  const session = createScriptSession(api(), makeVM);
  expect(session.dispose()).toBeUndefined();
  expect(session.dispose()).toBeUndefined();
  await session.run("ignored()");
  expect(created).toBe(0);
});

test("disposal waits for the admitted handler, skips queued clicks and returns one native receipt", async () => {
  const handler = Promise.withResolvers<number>();
  const handlerStarted = Promise.withResolvers<undefined>();
  const released = Promise.withResolvers<undefined>();
  const releaseStarted = Promise.withResolvers<undefined>();
  const sources: string[] = [];
  const receivers: unknown[] = [];
  const factoryReceivers: unknown[] = [];
  const options: Parameters<ScriptVmFactory>[0][] = [];
  const moves: number[] = [];
  let disposed = 0;
  const vm: ScriptSessionVm = {
    id: 7,
    interpret(source) {
      receivers.push(this);
      sources.push(source);
      if (source === SLIDE_PRELUDE) return Promise.resolve(0);
      handlerStarted.resolve(undefined);
      return handler.promise;
    },
    dispose() {
      receivers.push(this);
      disposed++;
      releaseStarted.resolve(undefined);
      return released.promise;
    },
  };
  const makeVM: ScriptVmFactory = function (this: unknown, opts) {
    factoryReceivers.push(this);
    options.push(opts);
    return Promise.resolve(vm);
  };
  const session = createScriptSession(
    { go: (index) => moves.push(index), count: 3, current: () => 1 },
    makeVM,
  );
  const running = session.run("first()");
  const queued = session.run("second()");
  await handlerStarted.promise;
  const host = required(options.at(0), "the real session supplies its VM host options");
  const goTo = required(host.methods?.goTo, "Slide supplies the string-argument goTo host method");
  expect(goTo("2")).toBe(1);
  expect(moves).toEqual([2]);
  expect(factoryReceivers).toEqual([undefined]);
  const disposal = required(session.dispose(), "a loaded script session has a disposal receipt");
  expect(session.dispose()).toBe(disposal);
  expect(disposed).toBe(0);
  handler.resolve(0);
  await Promise.all([running, queued]);
  await releaseStarted.promise;
  expect(sources).toEqual([SLIDE_PRELUDE, "Fn.new {\nfirst()\n}.call()"]);
  expect(disposed).toBe(1);
  let finished = false;
  const waiting = disposal.then(() => {
    finished = true;
  });
  await Promise.resolve();
  expect(finished).toBe(false);
  released.resolve(undefined);
  await waiting;
  expect(finished).toBe(true);
  expect(receivers).toEqual([vm, vm, vm]);
});

test("stopping during VM creation drains the created VM without running the stopped handler", async () => {
  const boot = Promise.withResolvers<ScriptSessionVm>();
  const bootStarted = Promise.withResolvers<undefined>();
  const sources: string[] = [];
  let disposed = 0;
  const vm: ScriptSessionVm = {
    id: 8,
    interpret(source) {
      sources.push(source);
      return Promise.resolve(0);
    },
    dispose() {
      disposed++;
      return Promise.resolve();
    },
  };
  const session = createScriptSession(api(), () => {
    bootStarted.resolve(undefined);
    return boot.promise;
  });
  const running = session.run("mustNotRun()");
  await bootStarted.promise;
  const disposal = required(session.dispose(), "the admitted VM creation has a disposal receipt");
  boot.resolve(vm);
  await running;
  await disposal;
  expect(sources).toEqual([SLIDE_PRELUDE]);
  expect(disposed).toBe(1);
});

test("native disposal failure retains its original identity and cached receipt", async () => {
  const failure = new Error("native disposal failed");
  let disposed = 0;
  const vm: ScriptSessionVm = {
    id: 9,
    interpret: () => Promise.resolve(0),
    dispose() {
      disposed++;
      return Promise.reject(failure);
    },
  };
  const session = createScriptSession(api(), () => Promise.resolve(vm));
  await session.run("complete()");
  const disposal = required(session.dispose(), "the loaded VM has a disposal receipt");
  expect(session.dispose()).toBe(disposal);
  expect(
    await disposal.then(
      () => null,
      (error: unknown) => error,
    ),
  ).toBe(failure);
  expect(disposed).toBe(1);
});

test("failed prelude setup disposes its VM and retains both setup and cleanup errors", async () => {
  const primary = new Error("prelude transport failed");
  const cleanup = new Error("native release failed");
  let disposed = 0;
  const vm: ScriptSessionVm = {
    id: 10,
    interpret: () => Promise.reject(primary),
    dispose() {
      disposed++;
      return Promise.reject(cleanup);
    },
  };
  const session = createScriptSession(api(), () => Promise.resolve(vm));
  await session.run("unreachable()");
  const disposal = required(session.dispose(), "failed VM setup still has a cleanup receipt");
  const failure: unknown = await disposal.then(
    () => null,
    (error: unknown) => error,
  );
  expect(failure).toBeInstanceOf(AggregateError);
  if (!(failure instanceof AggregateError))
    throw new Error("expected the original setup/cleanup aggregate");
  const failures: readonly unknown[] = failure.errors;
  expect(failures.at(0)).toBe(primary);
  expect(failures.at(1)).toBe(cleanup);
  expect(disposed).toBe(1);
});

/** The real VM in its worker, asked about after `budgetMs`. */
const quick =
  (budgetMs: number): ScriptVmFactory =>
  (options) =>
    createVM({
      ...options,
      ...(options?.watchdog ? { watchdog: { ...options.watchdog, budgetMs } } : {}),
    });

test("a looping script is asked about on its own stack and ended there, and another stack goes on", async () => {
  const stack = { name: "the stack" } as unknown as Window;
  const asked = Promise.withResolvers<dialogs.MessageDialogOptions | undefined>();
  const answer = Promise.withResolvers<boolean>();
  const question = spyOn(dialogs, "confirmDialog").mockImplementation((_message, options) => {
    asked.resolve(options);
    return answer.promise;
  });
  const moves: string[] = [];
  const goTo = (name: string) => (index: number) => moves.push(`${name} ${String(index)}`);
  const one = createScriptSession(
    { go: goTo("one"), count: 9, current: () => 0, parent: () => stack },
    quick(150),
  );
  const other = createScriptSession({ go: goTo("other"), count: 9, current: () => 0 }, quick(9e6));
  try {
    await one.run('G["kept"] = 5');
    const looping = one.run("while (true) {}");
    const waiting = one.run("Slide.go(9)");
    expect((await asked.promise)?.parent).toBe(stack);
    await other.run("Slide.go(2)");
    expect(moves).toEqual(["other 1"]);
    answer.resolve(true);
    // The click that waited behind it goes with it.
    await Promise.all([looping, waiting]);
    expect(moves).toEqual(["other 1"]);
    await one.run('Slide.go(G["kept"])');
    expect(moves).toEqual(["other 1", "one 4"]);
    expect(question).toHaveBeenCalledTimes(1);
  } finally {
    question.mockRestore();
    await Promise.all([one.dispose(), other.dispose()]);
  }
}, 20_000);

test("a script that loops when its stack stops playing is ended without a question", async () => {
  const question = spyOn(dialogs, "confirmDialog");
  const session = createScriptSession(api(), quick(1000));
  try {
    await session.run('G["ready"] = true');
    const looping = session.run("while (true) {}");
    await Bun.sleep(50);
    await required(session.dispose(), "a session with a script to end");
    await looping;
    expect(question).not.toHaveBeenCalled();
  } finally {
    question.mockRestore();
  }
}, 20_000);
