import type { ModuleWorker } from "../../platform/make-worker.ts";
import { expect, test } from "bun:test";
import { EditorIndentationTask } from "./editor-indentation-task.ts";

test("owned indentation worker analyzes exact CRLF bytes", async () => {
  const task = new EditorIndentationTask();
  try {
    const document = '{\r\n"nested": {\r\n"value": 1\r\n}\r\n}';
    const result = await task.run(document, "json", [{ anchor: 0, focus: document.length }]);
    let output = document;
    for (const edit of [...result.edits].reverse())
      output = output.slice(0, edit.from) + edit.text + output.slice(edit.to);
    expect(output).toBe('{\r\n  "nested": {\r\n    "value": 1\r\n  }\r\n}');
    expect(result.selections).toEqual([{ anchor: 0, focus: output.length }]);
  } finally {
    await task.dispose();
  }
});

const controlledWorker = () => {
  const sent: { id: number; document: string; language: string | null }[] = [];
  const worker = {
    onmessage: null as Worker["onmessage"],
    onerror: null as Worker["onerror"],
    onmessageerror: null as Worker["onmessageerror"],
    postMessage(value: (typeof sent)[number]) {
      sent.push(value);
    },
    terminate: (): ReturnType<ModuleWorker["terminate"]> => {},
  };
  const respond = (index: number): unknown =>
    worker.onmessage?.call(
      worker as unknown as Worker,
      {
        data: { id: sent[index].id, result: { edits: [], selections: [] } },
      } as MessageEvent,
    );
  return { worker, sent, respond, spawn: () => worker as unknown as Worker };
};

test("rapid edits retain only the running analysis and the latest queued request", async () => {
  const { spawn, sent, respond } = controlledWorker();
  const task = new EditorIndentationTask(spawn);
  const first = task
    .run("first", "wren", [{ anchor: 0, focus: 0 }])
    .catch((error: unknown) => error);
  const second = task
    .run("second", "wren", [{ anchor: 0, focus: 0 }])
    .catch((error: unknown) => error);
  const third = task.run("third", "wren", [{ anchor: 0, focus: 0 }]);
  expect(await first).toMatchObject({ name: "AbortError" });
  expect(await second).toMatchObject({ name: "AbortError" });
  expect(sent.map((request) => request.document)).toEqual(["first"]);
  respond(0);
  expect(sent.map((request) => request.document)).toEqual(["first", "third"]);
  respond(0); // A duplicate/stale response cannot finish the newer request.
  respond(1);
  expect(await third).toEqual({ edits: [], selections: [] });
  await task.dispose();
});

test("worker death preserves failure identity and the next request creates a fresh worker", async () => {
  const first = controlledWorker(),
    second = controlledWorker();
  let starts = 0;
  const task = new EditorIndentationTask(() => (++starts === 1 ? first.spawn() : second.spawn()));
  const pending = task
    .run("source", "wren", [{ anchor: 0, focus: 0 }])
    .catch((error: unknown) => error);
  const failure = { workerFailed: true };
  first.worker.onerror?.call(first.worker as unknown as Worker, { error: failure } as ErrorEvent);
  expect(await pending).toBe(failure);
  const next = task.run("recovered", "json", [{ anchor: 0, focus: 0 }]);
  second.respond(0);
  expect(await next).toEqual({ edits: [], selections: [] });
  expect(starts).toBe(2);
  await task.dispose();
});

test("cancellation and awaited idempotent disposal preserve exact failure identities", async () => {
  const { worker, spawn } = controlledWorker();
  const failure = { retirementFailed: true };
  let finish!: () => void;
  worker.terminate = () =>
    new Promise<void>((_resolve, reject) => {
      finish = () => {
        // Preserve the deliberate non-Error sentinel identity asserted by this failure oracle.
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors
        reject(failure);
      };
    });
  const task = new EditorIndentationTask(spawn);
  const pending = task
    .run("source", "wren", [{ anchor: 0, focus: 0 }])
    .catch((error: unknown) => error);
  const reason = { cancelled: true };
  task.cancel(reason);
  expect(await pending).toBe(reason);
  const disposal = task.dispose();
  expect(task.dispose()).toBe(disposal);
  const rejected = disposal.catch((error: unknown) => error);
  let settled = false;
  void rejected.then(() => {
    settled = true;
  });
  await Promise.resolve();
  expect(settled).toBe(false);
  finish();
  expect(await rejected).toBe(failure);
  expect(task.run("late", "wren", [{ anchor: 0, focus: 0 }])).rejects.toThrow("disposed");
  await Promise.resolve();
});
