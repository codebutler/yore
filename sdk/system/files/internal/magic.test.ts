import { rejects } from "node:assert/strict";
import { expect, test } from "bun:test";
import { createMagicSniffer } from "./magic.ts";
import {
  SNIFF_HEAD_BYTES,
  type MagicRequest,
  type MagicReply,
  type SniffResult,
} from "./magic-contract.ts";
import { workerService, type HostWorker } from "../../../platform/host-worker.ts";
import { nativeWorkerFactories } from "../../../../scripts/native/worker-factories.ts";

function deferredSignal() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const result = (description: string): SniffResult => ({
  kind: "doc",
  mime: "text/plain",
  description,
});

function controlled(terminate: () => Promise<void> = () => Promise.resolve()) {
  const messages = new Set<(message: MagicReply) => void>();
  const errors = new Set<(error: unknown) => void>();
  const exits = new Set<() => void>();
  const sent: MagicRequest[] = [];
  const detached: (readonly ArrayBuffer[])[] = [];
  const waiting: ((request: MagicRequest) => void)[] = [];
  const unread: MagicRequest[] = [];
  const terminationStarted = deferredSignal();
  let terminations = 0;
  const raw: HostWorker<MagicRequest, MagicReply> = {
    postMessage(message, transfer = []) {
      const received = structuredClone(message, { transfer: [...transfer] });
      sent.push(received);
      detached.push([...message.buffers]);
      const ready = waiting.shift();
      if (ready) ready(received);
      else unread.push(received);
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
      terminationStarted.resolve();
      return terminate();
    },
  };
  const service = workerService<MagicRequest, MagicReply>("magic fixture");
  const release = service.bind(() => raw);
  return {
    raw,
    sent,
    detached,
    release,
    terminationStarted: terminationStarted.promise,
    spawn: () => service.create(),
    get terminations() {
      return terminations;
    },
    next(): Promise<MagicRequest> {
      const ready = unread.shift();
      return ready ? Promise.resolve(ready) : new Promise((resolve) => waiting.push(resolve));
    },
    deliver(reply: MagicReply) {
      for (const listener of messages) listener(reply);
    },
    fail(error: unknown) {
      for (const listener of errors) listener(error);
    },
    exit() {
      for (const listener of exits) listener();
    },
    staleDelivery() {
      const old = [...messages];
      return (reply: MagicReply) => {
        for (const listener of old) listener(reply);
      };
    },
    listenerCount: () => messages.size + errors.size,
  };
}

test("same-tick requests batch at64, transfer only copied heads, and preserve reply order", async () => {
  const host = controlled();
  const sniffer = createMagicSniffer(host.spawn);
  const inputs = Array.from({ length: 130 }, (_, index) => new Uint8Array([index]));
  const requests = inputs.map((bytes) => sniffer.sniff(bytes));
  const batches = await Promise.all([host.next(), host.next(), host.next()]);
  expect(batches.map((batch) => batch.buffers.length)).toEqual([64, 64, 2]);
  expect(inputs.map((bytes) => bytes.byteLength)).toEqual(inputs.map(() => 1));
  expect(host.detached.flat().every((buffer) => buffer.byteLength === 0)).toBe(true);
  for (const batch of [...batches].reverse())
    host.deliver({
      id: batch.id,
      results: batch.buffers.map((buffer) => result(String(new Uint8Array(buffer)[0]))),
    });
  expect((await Promise.all(requests)).map((item) => item?.description)).toEqual(
    inputs.map((_, index) => String(index)),
  );
  await sniffer.dispose();
  await host.release();
});

test("subviews and shared inputs retain their bytes while transferred heads are capped", async () => {
  const host = controlled();
  const sniffer = createMagicSniffer(host.spawn);
  const backing = new Uint8Array(SNIFF_HEAD_BYTES + 12).fill(7);
  const input = backing.subarray(4);
  const shared = new Uint8Array(new SharedArrayBuffer(3));
  shared.set([1, 2, 3]);
  const first = sniffer.sniff(input),
    second = sniffer.sniff(shared);
  input[0] = 9;
  shared[0] = 8;
  const batch = await host.next();
  expect(batch.buffers.map((buffer) => buffer.byteLength)).toEqual([SNIFF_HEAD_BYTES, 3]);
  expect(new Uint8Array(batch.buffers[0])[0]).toBe(7);
  expect([...new Uint8Array(batch.buffers[1])]).toEqual([1, 2, 3]);
  expect(backing.byteLength).toBe(SNIFF_HEAD_BYTES + 12);
  expect(shared.byteLength).toBe(3);
  host.deliver({ id: batch.id, results: [null, null] });
  expect(await Promise.all([first, second])).toEqual([null, null]);
  await sniffer.dispose();
  await host.release();
});

test("shutdown drains queued work, rejects late admission, and awaits the exact thread exit", async () => {
  const exited = deferredSignal();
  const host = controlled(() => exited.promise);
  const sniffer = createMagicSniffer(host.spawn);
  const pending = sniffer.sniff(new Uint8Array([1]));
  const disposal = sniffer.dispose();
  expect(sniffer.dispose()).toBe(disposal);
  await rejects(sniffer.sniff(new Uint8Array([2])), /session has ended/);
  const batch = await host.next();
  expect(host.terminations).toBe(0);
  host.deliver({ id: batch.id, results: [result("accepted")] });
  expect((await pending)?.description).toBe("accepted");
  await host.terminationStarted;
  let done = false;
  void disposal.then(() => {
    done = true;
  });
  expect(done).toBe(false);
  expect(host.listenerCount()).toBe(0);
  exited.resolve();
  await disposal;
  expect(done).toBe(true);
  await host.release();
});

test("crash replacement ignores stale replies and session disposal owns both retirements", async () => {
  const oldExit = deferredSignal();
  const first = controlled(() => oldExit.promise),
    second = controlled();
  let starts = 0;
  const sniffer = createMagicSniffer(() => (++starts === 1 ? first.spawn() : second.spawn()));
  const pending = sniffer.sniff(new Uint8Array([1])).catch((error: unknown) => error);
  await first.next();
  const stale = first.staleDelivery();
  const failure = new Error("crashed");
  first.fail(failure);
  expect(await pending).toBe(failure);
  await first.terminationStarted;
  const replacement = sniffer.sniff(new Uint8Array([2]));
  const batch = await second.next();
  expect(starts).toBe(2);
  stale({ id: batch.id, results: [result("stale")] });
  second.deliver({ id: batch.id, results: [result("replacement")] });
  expect((await replacement)?.description).toBe("replacement");
  let disposed = false;
  const closing = sniffer.dispose().then(() => {
    disposed = true;
  });
  await second.terminationStarted;
  expect(disposed).toBe(false);
  oldExit.resolve();
  await closing;
  expect(first.terminations).toBe(1);
  expect(second.terminations).toBe(1);
  await Promise.all([first.release(), second.release()]);
});

test("failed crash retirement survives replacement and does not skip its exit barrier", async () => {
  const retirement = { failed: "old thread exit" },
    replacementExit = deferredSignal();
  const first = controlled(() => {
    // This invalid-input oracle must retain the exact arbitrary rejection object.
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors
    return Promise.reject(retirement);
  });
  const second = controlled(() => replacementExit.promise);
  let starts = 0;
  const sniffer = createMagicSniffer(() => (++starts === 1 ? first.spawn() : second.spawn()));
  const pending = sniffer.sniff(new Uint8Array([1])).catch((error: unknown) => error);
  await first.next();
  first.fail(new Error("crashed"));
  await pending;
  const replacement = sniffer.sniff(new Uint8Array([2]));
  const batch = await second.next();
  second.deliver({ id: batch.id, results: [null] });
  await replacement;
  let disposed = false;
  const closing = sniffer.dispose().catch((error: unknown) => {
    disposed = true;
    return error;
  });
  await second.terminationStarted;
  expect(disposed).toBe(false);
  replacementExit.resolve();
  expect(await closing).toBe(retirement);
  await Promise.allSettled([first.release(), second.release()]);
});

test("batch errors including empty messages reject without discarding a healthy worker", async () => {
  const host = controlled();
  const sniffer = createMagicSniffer(host.spawn);
  const pending = sniffer.sniff(new Uint8Array([1])).catch((error: unknown) => error);
  const first = await host.next();
  host.deliver({ id: first.id, error: "" });
  expect(await pending).toEqual(new Error(""));
  expect(host.terminations).toBe(0);
  const next = sniffer.sniff(new Uint8Array([2]));
  const second = await host.next();
  host.deliver({ id: second.id, results: [null] });
  expect(await next).toBeNull();
  await sniffer.dispose();
  await host.release();
});

test("natural exit fails pending work and permits a fresh worker", async () => {
  const first = controlled(),
    second = controlled();
  let starts = 0;
  const sniffer = createMagicSniffer(() => (++starts === 1 ? first.spawn() : second.spawn()));
  const pending = sniffer.sniff(new Uint8Array([1])).catch((error: unknown) => error);
  await first.next();
  first.exit();
  expect(await pending).toMatchObject({ message: "magic fixture worker exited" });
  const next = sniffer.sniff(new Uint8Array([2]));
  const batch = await second.next();
  second.deliver({ id: batch.id, results: [null] });
  expect(await next).toBeNull();
  await sniffer.dispose();
  await Promise.all([first.release(), second.release()]);
});

test("an already-aborted owned worker preserves its reason and awaits retirement", async () => {
  const host = controlled();
  const owned = host.spawn();
  host.exit();
  const reason: unknown = owned.signal.reason;
  const sniffer = createMagicSniffer(() => owned);
  await rejects(sniffer.sniff(new Uint8Array([1])), (actualFailure: unknown) => {
    expect(actualFailure).toBe(reason);
    return true;
  });
  await sniffer.dispose();
  expect(host.terminations).toBe(1);
  expect(host.sent).toHaveLength(0);
  expect(host.listenerCount()).toBe(0);
  await host.release();
});

test("failure during subscription rejects with the host error and removes late subscriptions", async () => {
  const host = controlled();
  const failure = new Error("subscription failed");
  const owned = host.spawn();
  const onError = owned.worker.onError.bind(undefined);
  owned.worker.onError = (listener) => {
    const remove = onError(listener);
    listener(failure);
    return remove;
  };
  const sniffer = createMagicSniffer(() => owned);
  await rejects(sniffer.sniff(new Uint8Array([1])), (actualFailure: unknown) => {
    expect(actualFailure).toBe(failure);
    return true;
  });
  await sniffer.dispose();
  expect(host.terminations).toBe(1);
  expect(host.sent).toHaveLength(0);
  expect(host.listenerCount()).toBe(0);
  await host.release();
});

test("real Bun host runs vendored libmagic and returns only after its thread closes", async () => {
  let exited = 0;
  const service = workerService<MagicRequest, MagicReply>("real magic fixture");
  const release = service.bind(() => {
    const worker = nativeWorkerFactories.magic();
    worker.onExit(() => {
      exited++;
    });
    return worker;
  });
  const sniffer = createMagicSniffer(() => service.create());
  const bytes = new TextEncoder().encode("A plain text file.\n");
  try {
    const results = await Promise.all(Array.from({ length: 70 }, () => sniffer.sniff(bytes)));
    expect(
      results.every((item) => item?.mime === "text/plain" && item.description === "ASCII text"),
    ).toBe(true);
    expect(new TextDecoder().decode(bytes)).toBe("A plain text file.\n");
    await sniffer.dispose();
    expect(exited).toBe(1);
  } finally {
    await sniffer.dispose();
    await release();
  }
});
