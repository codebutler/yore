import { rejects } from "node:assert/strict";
import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { workerService, type HostWorker } from "../../../platform/host-worker.ts";
import { transferZip } from "./transfer-zip.ts";
import { serveTransferZipWorker } from "./transfer-zip-worker-runtime.ts";
import type {
  TransferZipRequest,
  TransferZipReply,
  TransferZipFile,
} from "./transfer-zip-contract.ts";
import { webWorker } from "../../../platform/web-worker.ts";

function deferredSignal() {
  let resolve!: () => void, reject!: (error: unknown) => void;
  const promise = new Promise<void>((done, no) => {
    resolve = done;
    reject = no;
  });
  return { promise, resolve, reject };
}
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const input = () => [
  { name: "é.bin", mime: "application/octet-stream", bytes: new Uint8Array([0, 255, 3]) },
];
const archive = (): TransferZipFile => ({
  name: "Selected files.zip",
  mime: "application/zip",
  bytes: new Uint8Array([1, 2, 3]),
});
function controlled(postFailure?: { value: unknown }) {
  const exit = deferredSignal(),
    started = deferredSignal();
  const messages = new Set<(reply: TransferZipReply) => void>(),
    errors = new Set<(error: unknown) => void>();
  let terminations = 0;
  let received: TransferZipRequest | null = null;
  let transfers: readonly ArrayBuffer[] = [];
  const raw: HostWorker<TransferZipRequest, TransferZipReply> = {
    postMessage(files, transfer = []) {
      if (postFailure) throw postFailure.value;
      transfers = transfer;
      received = structuredClone(files, { transfer: [...transfer] });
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
    onExit() {
      return () => {};
    },
    terminate() {
      terminations++;
      started.resolve();
      return exit.promise;
    },
  };
  const service = workerService<TransferZipRequest, TransferZipReply>("ZIP fixture");
  const release = service.bind(() => raw);
  return {
    raw,
    exit,
    release,
    started: started.promise,
    spawn: () => service.create(),
    get terminations() {
      return terminations;
    },
    get received() {
      return received;
    },
    get transfers() {
      return transfers;
    },
    reply(reply: TransferZipReply) {
      for (const listener of messages) listener(reply);
    },
    fail(error: unknown) {
      for (const listener of errors) listener(error);
    },
    listeners: () => messages.size + errors.size,
  };
}

test("success clones caller inputs and waits exact exit, ignoring subsequent replies and errors", async () => {
  const host = controlled(),
    files = input();
  let settled = false;
  const pending = transferZip(files, host.spawn).finally(() => {
    settled = true;
  });
  expect(host.transfers).toEqual([]);
  expect(host.received).toEqual(files);
  expect(host.received).not.toBe(files);
  expect([
    ...requiredFixtureValue(files[0], "Expected fixture value in transfer-zip-ownership.test.ts")
      .bytes,
  ]).toEqual([0, 255, 3]);
  const file = archive();
  host.reply({ file });
  host.reply({ error: "late" });
  host.fail(new Error("late"));
  await host.started;
  expect(settled).toBe(false);
  expect(host.listeners()).toBe(0);
  host.exit.resolve();
  expect(await pending).toBe(file);
  expect(host.terminations).toBe(1);
  await host.release();
});

for (const mode of ["host error", "protocol error", "post failure", "host abort"])
  test(`${mode} waits thread retirement before rejecting`, async () => {
    const failure = { reason: mode };
    const host = controlled(mode === "post failure" ? { value: failure } : undefined);
    let settled = false;
    const pending = transferZip(input(), host.spawn).catch((error: unknown) => {
      settled = true;
      return error;
    });
    let release: Promise<void> | null = null;
    if (mode === "host error") host.fail(failure);
    if (mode === "protocol error") host.reply({ error: "invalid path" });
    if (mode === "host abort") release = host.release();
    await host.started;
    expect(settled).toBe(false);
    expect(host.listeners()).toBe(0);
    host.exit.resolve();
    const error = await pending;
    if (mode === "host abort")
      expect(error).toMatchObject({ message: "ZIP fixture worker disposed" });
    else if (mode === "protocol error") expect(error).toMatchObject({ message: "invalid path" });
    else expect(error).toBe(failure);
    expect(host.terminations).toBe(1);
    await (release ?? host.release());
  });

for (const failedOperation of [false, true])
  test(`retirement failure stays observable after ${failedOperation ? "operation failure" : "success"}`, async () => {
    const host = controlled(),
      operation = new Error("post failed"),
      retirement = { reason: "thread failed to exit" };
    const pending = transferZip(input(), host.spawn).catch((error: unknown) => error);
    if (failedOperation) host.fail(operation);
    else host.reply({ file: archive() });
    await host.started;
    host.exit.reject(retirement);
    const failure = await pending;
    if (failedOperation) expect(failure).toMatchObject({ errors: [operation, retirement] });
    else expect(failure).toBe(retirement);
    await host.release().catch(() => {});
  });

for (const mode of ["already aborted", "synchronous registration error"])
  test(`${mode} preserves failure and retires without posting`, async () => {
    const host = controlled(),
      owned = host.spawn();
    let failure: unknown;
    let initial: Promise<void> | null = null;
    if (mode === "already aborted") {
      initial = owned.dispose();
      failure = owned.signal.reason;
    } else {
      failure = { reason: "subscription failed" };
      const subscribe = owned.worker.onError.bind(undefined);
      owned.worker.onError = (listener) => {
        const remove = subscribe(listener);
        listener(failure);
        return remove;
      };
    }
    const pending = transferZip(input(), () => owned).catch((error: unknown) => error);
    await host.started;
    expect(host.received).toBeNull();
    expect(host.listeners()).toBe(0);
    host.exit.resolve();
    expect(await pending).toBe(failure);
    await initial;
    await host.release();
  });

test("worker runtime transfers only the fresh ZIP output", async () => {
  let receive: (files: TransferZipRequest) => void = () => {
    throw new Error("not subscribed");
  };
  const ready = deferred<TransferZipReply>(),
    files = input();
  let detached = false;
  const stop = serveTransferZipWorker({
    onMessage(listener) {
      receive = listener;
      return () => {};
    },
    postMessage(reply, transfer = []) {
      const received: TransferZipReply = structuredClone(reply, { transfer: [...transfer] });
      detached =
        transfer.length === 1 &&
        requiredFixtureValue(
          transfer[0],
          "Expected fixture value in transfer-zip-ownership.test.ts",
        ).byteLength === 0;
      ready.resolve(received);
    },
  });
  try {
    receive(files);
    const reply = await ready.promise;
    if ("error" in reply) throw new Error(reply.error);
    expect(reply.file.bytes.length).toBeGreaterThan(22);
    expect(detached).toBe(true);
    expect([
      ...requiredFixtureValue(files[0], "Expected fixture value in transfer-zip-ownership.test.ts")
        .bytes,
    ]).toEqual([0, 255, 3]);
  } finally {
    stop();
  }
});

test("a real worker reply-post failure reports an error and is retired", async () => {
  let exited = 0;
  const service = workerService<TransferZipRequest, TransferZipReply>("ZIP reply fixture");
  const release = service.bind(() => {
    const worker = webWorker<TransferZipRequest, TransferZipReply>(
      new Worker(new URL("./transfer-zip-post-failure.fixture.ts", import.meta.url), {
        type: "module",
      }),
    );
    worker.onExit(() => {
      exited++;
    });
    return worker;
  });
  try {
    await rejects(
      transferZip(input(), () => service.create()),
      /ZIP reply post failed/,
    );
    expect(exited).toBe(1);
  } finally {
    await release();
  }
});
