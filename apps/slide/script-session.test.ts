import { expect, test } from "bun:test";
import { required } from "../../sdk/std/testing/required.ts";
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
