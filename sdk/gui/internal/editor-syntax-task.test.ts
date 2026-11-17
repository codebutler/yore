import type { EditorSyntaxInput, EditorSyntaxReply } from "./editor-worker-contract.ts";
import { controlledEditorWorker } from "./editor-worker-host.fixture.ts";
import { expect, test } from "bun:test";
import { required as requiredFixtureValue } from "../../std/testing/required.ts";
import { EditorSyntax } from "./editor-syntax.ts";
import { EditorSyntaxTask } from "./editor-syntax-task.ts";

test("retained syntax worker matches direct parsing across edits and language changes", async () => {
  const task = new EditorSyntaxTask();
  const direct = new EditorSyntax();
  try {
    for (const [source, language] of [
      ['{"emoji":"😀", "n":1}\r\n', "json"],
      ['{"emoji":"😀", "n":12345}\r\n', "json"],
      ['<script>const n = 123</script><?wren var x = "yes" ?>', "html"],
      ["# Heading\n\n<div>hello</div>", "markdown"],
      ['/* comment\ncontinued */\nvar x = "hi"', "wren"],
    ] as const) {
      expect(await task.run(source, language)).toEqual(direct.snapshot(source, language));
    }
  } finally {
    await task.dispose();
  }
});

const controlledWorker = () => {
  const host = controlledEditorWorker<EditorSyntaxInput, EditorSyntaxReply>();
  const respond = (index: number) => {
    host.deliver({
      id: requiredFixtureValue(host.sent[index], "syntax request").id,
      result: { ranges: [], literals: [], comments: [], nodes: [] },
    });
  };
  return { ...host, respond };
};

test("rapid edits retain only the running parse and the latest queued request", async () => {
  const { spawn, sent, respond } = controlledWorker();
  const task = new EditorSyntaxTask(spawn);
  const first = task.run("first", "wren").catch((error: unknown) => error);
  const second = task.run("second", "wren").catch((error: unknown) => error);
  const third = task.run("third", "wren");
  expect(await first).toMatchObject({ name: "AbortError" });
  expect(await second).toMatchObject({ name: "AbortError" });
  expect(sent.map((request) => request.document)).toEqual(["first"]);
  respond(0);
  expect(sent.map((request) => request.document)).toEqual(["first", "third"]);
  respond(0); // A duplicate/stale response cannot finish the newer request.
  respond(1);
  expect(await third).toEqual({ ranges: [], literals: [], comments: [], nodes: [] });
  await task.dispose();
});

test("worker death preserves failure identity and the next request creates a fresh worker", async () => {
  const first = controlledWorker(),
    second = controlledWorker();
  let starts = 0;
  const task = new EditorSyntaxTask(() => (++starts === 1 ? first.spawn() : second.spawn()));
  const pending = task.run("source", "wren").catch((error: unknown) => error);
  const failure = { workerFailed: true };
  first.fail(failure);
  expect(await pending).toBe(failure);
  const next = task.run("recovered", "json");
  second.respond(0);
  expect(await next).toEqual({ ranges: [], literals: [], comments: [], nodes: [] });
  expect(starts).toBe(2);
  await task.dispose();
});

test("cancellation and awaited idempotent disposal preserve exact failure identities", async () => {
  const { worker, spawn } = controlledWorker();
  const failure = new Error("retirement failed");
  let finish!: () => void;
  worker.terminate = () =>
    new Promise<void>((_resolve, reject) => {
      finish = () => {
        reject(failure);
      };
    });
  const task = new EditorSyntaxTask(spawn);
  const pending = task.run("source", "wren").catch((error: unknown) => error);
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
  const lateError = await task.run("late", "wren").then(
    () => null,
    (error: unknown) => error,
  );
  expect(lateError).toBeInstanceOf(Error);
  if (!(lateError instanceof Error)) throw new Error("expected a disposed task error");
  expect(lateError.message).toContain("disposed");
});
