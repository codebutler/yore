// Run this same real-thread lifecycle check under Bun and scriptc. No test
// runner globals or fabricated Worker stand in for transport/termination.
import { Worker } from "node:worker_threads";
import { nodeWorker } from "../../../node-worker.ts";
import type { Request, Response } from "../../../node-worker.fixture.ts";

function create() {
  return nodeWorker<Request, Response>(
    new Worker(new URL("../../../node-worker.fixture.ts", import.meta.url)),
  );
}
function check(value: boolean, message: string): void {
  if (!value) throw new Error(message);
}

async function transfer(): Promise<void> {
  const worker = create();
  let removed = 0;
  worker.onMessage(() => {
    removed++;
  })();
  const response = new Promise<Response>((resolve, reject) => {
    worker.onMessage(resolve);
    worker.onError(reject);
  });
  const bytes = new Uint8Array([1, 2, 3]);
  worker.postMessage({ type: "bytes", bytes }, [bytes.buffer]);
  check(bytes.byteLength === 0, "sent buffer was not detached");
  const received = (await response).bytes;
  check(received[0] === 42 && received[1] === 2 && received[2] === 3, "wrong returned bytes");
  check(removed === 0, "removed listener ran");
  console.log("transfer and unsubscribe: pass");

  await worker.terminate();
}

async function termination(): Promise<void> {
  const worker = create();
  let exits = 0;
  worker.onExit(() => {
    exits++;
  });
  const closing = worker.terminate();
  check(closing === worker.terminate(), "termination is not idempotent");
  let refused = false;
  try {
    worker.postMessage({ type: "close" });
  } catch {
    refused = true;
  }
  check(refused, "post during termination was accepted");
  await closing;
  check(exits === 1, "exit was not reported once");
  worker.onExit(() => {
    exits++;
  });
  check(exits === 2, "late exit listener was not notified");
  console.log("termination and late exit: pass");
}

async function naturalExit(): Promise<void> {
  const natural = create();
  const ended = new Promise<void>((resolve) => natural.onExit(resolve));
  natural.postMessage({ type: "close" });
  await ended;
  await natural.terminate();
  console.log("natural exit: pass");
}

async function uncaughtError(): Promise<void> {
  const failing = create();
  const failed = new Promise<unknown>((resolve) => failing.onError(resolve));
  const failedExit = new Promise<void>((resolve) => failing.onExit(resolve));
  failing.postMessage({ type: "fail" });
  const error = await failed;
  check(
    error instanceof Error && error.message.includes("node worker fixture failure"),
    "lost error",
  );
  await failedExit;
  await failing.terminate();
  console.log("uncaught error and exit: pass");
}

const mode = process.argv[2] ?? "all";
if (mode === "all" || mode === "transfer") await transfer();
if (mode === "all" || mode === "termination") await termination();
if (mode === "all" || mode === "natural") await naturalExit();
if (mode === "all" || mode === "error") await uncaughtError();
