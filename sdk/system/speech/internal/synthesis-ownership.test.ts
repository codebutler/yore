import { rejects } from "node:assert/strict";
import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { workerService, type HostWorker } from "../../../platform/host-worker.ts";
import { createSynthesis } from "./synthesis.ts";
import { serveSynthesisWorker } from "./synthesis-worker-runtime.ts";
import type { SpeechSamples, SynthesisRequest, SynthesisReply } from "./synthesis-contract.ts";

function deferredSignal() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function controlled(terminate: () => Promise<void> = () => Promise.resolve()) {
  const messages = new Set<(reply: SynthesisReply) => void>();
  const errors = new Set<(error: unknown) => void>();
  const exits = new Set<() => void>();
  const requests: SynthesisRequest[] = [];
  const started = deferredSignal();
  let terminations = 0;
  const raw: HostWorker<SynthesisRequest, SynthesisReply> = {
    postMessage(request) {
      requests.push(request);
    },
    onMessage(listener) {
      messages.add(listener);
      return () => {
        messages.delete(listener);
      };
    },
    onError(listener) {
      errors.add(listener);
      return () => {
        errors.delete(listener);
      };
    },
    onExit(listener) {
      exits.add(listener);
      return () => {
        exits.delete(listener);
      };
    },
    terminate() {
      terminations++;
      started.resolve();
      return terminate();
    },
  };
  const service = workerService<SynthesisRequest, SynthesisReply>("speech fixture");
  const release = service.bind(() => raw);
  return {
    raw,
    requests,
    release,
    started: started.promise,
    spawn: () => service.create(),
    get terminations() {
      return terminations;
    },
    reply(reply: SynthesisReply) {
      for (const listener of messages) listener(reply);
    },
    fail(error: unknown) {
      for (const listener of errors) listener(error);
    },
    exit() {
      for (const listener of exits) listener();
    },
    stale() {
      const old = [...messages];
      return (reply: SynthesisReply) => {
        for (const listener of old) listener(reply);
      };
    },
    listeners: () => messages.size + errors.size,
  };
}
const samples = (): SpeechSamples => ({
  pcm: new Float32Array([0.25, -0.5]),
  energy: new Float32Array([0, 1]),
  sampleRate: 22050,
});

test("cancel settles null immediately while disposal waits old and replacement exits", async () => {
  const oldExit = deferredSignal(),
    nextExit = deferredSignal();
  const first = controlled(() => oldExit.promise),
    second = controlled(() => nextExit.promise);
  let starts = 0;
  const synthesis = createSynthesis(() => (++starts === 1 ? first.spawn() : second.spawn()));
  const pending = synthesis.render("sam", "old");
  const stale = first.stale();
  synthesis.cancel();
  expect(await pending).toBeNull();
  await first.started;
  expect(first.listeners()).toBe(0);
  const replacement = synthesis.render("sam", "new");
  const request = requiredFixtureValue(
    second.requests[0],
    "Expected fixture value in synthesis-ownership.test.ts",
  );
  stale({ id: request.id, result: samples() });
  const current = samples();
  second.reply({ id: request.id, result: current });
  expect(await replacement).toBe(current);
  let done = false;
  const closing = synthesis.dispose();
  expect(synthesis.dispose()).toBe(closing);
  void closing.then(() => {
    done = true;
  });
  await second.started;
  expect(done).toBe(false);
  nextExit.resolve();
  await Promise.resolve();
  expect(done).toBe(false);
  oldExit.resolve();
  await closing;
  expect(done).toBe(true);
  expect([first.terminations, second.terminations]).toEqual([1, 1]);
  await Promise.all([first.release(), second.release()]);
});

test("a warm voice reuses its worker and a different voice retires its configuration", async () => {
  const first = controlled(),
    second = controlled();
  let starts = 0;
  const synthesis = createSynthesis(() => (++starts === 1 ? first.spawn() : second.spawn()));
  for (let i = 0; i < 2; i++) {
    const pending = synthesis.render("sam", String(i));
    first.reply({
      id: requiredFixtureValue(
        first.requests[i],
        "Expected fixture value in synthesis-ownership.test.ts",
      ).id,
      result: null,
    });
    expect(await pending).toBeNull();
  }
  expect(starts).toBe(1);
  const changed = synthesis.render("sam-elf", "changed");
  expect(
    requiredFixtureValue(
      second.requests[0],
      "Expected fixture value in synthesis-ownership.test.ts",
    ).engine,
  ).toBe("sam-elf");
  second.reply({
    id: requiredFixtureValue(
      second.requests[0],
      "Expected fixture value in synthesis-ownership.test.ts",
    ).id,
    result: samples(),
  });
  await changed;
  await synthesis.dispose();
  expect(first.terminations).toBe(1);
  await Promise.all([first.release(), second.release()]);
});

test("host errors retain identity and stale error replies cannot reject replacement", async () => {
  const first = controlled(),
    second = controlled();
  let starts = 0;
  const synthesis = createSynthesis(() => (++starts === 1 ? first.spawn() : second.spawn()));
  const pending = synthesis.render("sam", "old").catch((error: unknown) => error);
  const stale = first.stale(),
    failure = { code: "host failed" };
  first.fail(failure);
  expect(await pending).toBe(failure);
  const replacement = synthesis.render("sam", "new");
  const request = requiredFixtureValue(
    second.requests[0],
    "Expected fixture value in synthesis-ownership.test.ts",
  );
  stale({ id: request.id, error: new Error("stale") });
  const current = samples();
  second.reply({ id: request.id, result: current });
  expect(await replacement).toBe(current);
  await synthesis.dispose();
  await Promise.all([first.release(), second.release()]);
});

test("engine errors retire the worker and preserve the reported Error", async () => {
  const host = controlled();
  const synthesis = createSynthesis(host.spawn);
  const pending = synthesis.render("sam", "fail").catch((error: unknown) => error);
  const failure = new Error("");
  host.reply({
    id: requiredFixtureValue(
      host.requests[0],
      "Expected fixture value in synthesis-ownership.test.ts",
    ).id,
    error: failure,
  });
  expect(await pending).toBe(failure);
  await synthesis.dispose();
  expect(host.terminations).toBe(1);
  await host.release();
});

test("host shutdown rejects pending work and disposal retains every retirement failure", async () => {
  const failure = new Error("thread exit failed");
  const host = controlled(() => Promise.reject(failure));
  const synthesis = createSynthesis(host.spawn);
  const pending = synthesis.render("sam", "pending").catch((error: unknown) => error);
  const closing = host.release().catch((error: unknown) => error);
  expect(await pending).toMatchObject({ message: "speech fixture worker disposed" });
  await rejects(synthesis.dispose(), (actualFailure: unknown) => {
    expect(actualFailure).toMatchObject({ errors: [failure] });
    return true;
  });
  await closing;
  await rejects(synthesis.render("sam", "late"), /disposed/);
});

for (const failureMode of ["already exited", "subscription failure"])
  test(`registration handles ${failureMode} without losing failure or retirement`, async () => {
    const host = controlled(),
      owned = host.spawn();
    let failure: unknown;
    if (failureMode === "already exited") {
      host.exit();
      failure = owned.signal.reason;
    } else {
      failure = new Error("subscription failure");
      const onError = owned.worker.onError.bind(undefined);
      owned.worker.onError = (listener) => {
        const remove = onError(listener);
        listener(failure);
        return remove;
      };
    }
    const synthesis = createSynthesis(() => owned);
    await rejects(synthesis.render("sam", "fail"), (actualFailure: unknown) => {
      expect(actualFailure).toBe(failure);
      return true;
    });
    await synthesis.dispose();
    expect(host.terminations).toBe(1);
    expect(host.requests).toHaveLength(0);
    expect(host.listeners()).toBe(0);
    await host.release();
  });

test("real synthesis runtime transfers fresh PCM and energy and preserves repeat output", async () => {
  let receive: (request: SynthesisRequest) => void = () => {
    throw new Error("not registered");
  };
  const replies: SynthesisReply[] = [];
  const transferred: (readonly ArrayBuffer[])[] = [];
  let ready = deferred<SynthesisReply>();
  const stop = serveSynthesisWorker({
    onMessage(listener) {
      receive = listener;
      return () => {};
    },
    postMessage(reply, transfer = []) {
      const cloned: SynthesisReply = structuredClone(reply, { transfer: [...transfer] });
      replies.push(cloned);
      // Snapshot the actual buffers after structured clone transfers ownership.
      transferred.push([...transfer]);
      ready.resolve(cloned);
    },
  });
  try {
    receive({ id: 1, engine: "sam", text: "Hello." });
    const first = await ready.promise;
    if ("error" in first || !first.result) throw new Error("expected real SAM samples");
    expect(first.result.pcm.some((x) => Math.abs(x) > 0.001)).toBe(true);
    expect(first.result.energy[256]).toBe(1);
    expect(
      requiredFixtureValue(
        transferred[0],
        "Expected fixture value in synthesis-ownership.test.ts",
      ).map((buffer) => buffer.byteLength),
    ).toEqual([0, 0]);
    ready = deferred<SynthesisReply>();
    receive({ id: 2, engine: "sam", text: "Hello." });
    const second = await ready.promise;
    if ("error" in second || !second.result) throw new Error("expected repeat SAM samples");
    expect(second.result.pcm).toEqual(first.result.pcm);
    expect(second.result.energy).toEqual(first.result.energy);
    expect(second.result.pcm.buffer).not.toBe(first.result.pcm.buffer);
    expect(
      requiredFixtureValue(
        transferred[1],
        "Expected fixture value in synthesis-ownership.test.ts",
      ).map((buffer) => buffer.byteLength),
    ).toEqual([0, 0]);
    expect(replies).toHaveLength(2);
  } finally {
    stop();
  }
});
