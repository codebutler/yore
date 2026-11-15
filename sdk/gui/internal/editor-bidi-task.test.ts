import type { EditorBidiInput } from "./editor-worker-contract.ts";
import { controlledEditorWorker } from "./editor-worker-host.fixture.ts";
import { expect, test } from "bun:test";
import { EditorBidiTask } from "./editor-bidi-task.ts";
import type {
  EditorBidiRequest,
  EditorBidiReply,
  EditorBidiResult,
} from "./editor-bidi-contract.ts";

const request = (text = "abc אבג xyz"): EditorBidiRequest => ({
  lines: [{ text }],
  carets: [{ line: 0, selection: { anchor: 4, focus: 4 } }],
  right: true,
});
const controlled = (terminate = () => Promise.resolve()) =>
  controlledEditorWorker<EditorBidiInput, EditorBidiReply>(terminate);
const deliverMalformed = (host: ReturnType<typeof controlled>, value: unknown) => {
  // @ts-expect-error Exercise malformed data arriving across the runtime worker boundary.
  host.deliver(value);
};
const outcome = <T>(promise: Promise<T>) =>
  promise.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );

test("owned bidi worker returns visual movement and retires naturally", async () => {
  const task = new EditorBidiTask();
  try {
    expect(await task.run(request())).toEqual([
      { anchor: 6, focus: 6, bidi: { level: 1, association: 1 } },
    ]);
  } finally {
    await task.dispose();
  }
});

test("bidi requests retain only active and latest work and reject stale replies", async () => {
  const host = controlled();
  const task = new EditorBidiTask(host.spawn);
  const first = outcome(task.run(request("first")));
  const second = outcome(task.run(request("second")));
  const third = task.run(request("third"));
  expect(await first).toMatchObject({ ok: false, error: { name: "AbortError" } });
  expect(await second).toMatchObject({ ok: false, error: { name: "AbortError" } });
  expect(host.sent.map((item) => item.request.lines[0].text)).toEqual(["first"]);
  host.deliver({ id: host.sent[0].id, ok: true, result: [null] });
  expect(host.sent.map((item) => item.request.lines[0].text)).toEqual(["first", "third"]);
  host.deliver({ id: host.sent[0].id, ok: false, error: "stale" });
  host.deliver({ id: host.sent[1].id, ok: true, result: [null] });
  expect(await third).toEqual([null]);
  await task.dispose();
});

test("bidi cancellation and explicit worker errors preserve undefined failure values", async () => {
  const host = controlled();
  const task = new EditorBidiTask(host.spawn);
  const first = outcome(task.run(request()));
  task.cancel(undefined);
  expect(await first).toEqual({ ok: false, error: undefined });
  host.deliver({ id: host.sent[0].id, ok: true, result: [null] });
  const second = outcome(task.run(request()));
  host.deliver({ id: host.sent[1].id, ok: false, error: undefined });
  expect(await second).toEqual({ ok: false, error: undefined });
  const invalid = outcome(task.run(request()));
  host.deliver({
    id: host.sent[2].id,
    ok: true,
    result: [{ anchor: 999, focus: 999, bidi: { level: 0, association: 1 } }],
  });
  expect(await invalid).toMatchObject({
    ok: false,
    error: { message: "Bidi worker returned an invalid result" },
  });
  await task.dispose();
});

test("worker replacement awaits old retirement and disposal is one exact barrier", async () => {
  let release!: () => void;
  const firstHost = controlled(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const secondHost = controlled();
  let starts = 0;
  const task = new EditorBidiTask(() => (++starts === 1 ? firstHost.spawn() : secondHost.spawn()));
  const first = outcome(task.run(request()));
  const failure = { worker: "failed" };
  firstHost.fail(failure);
  const firstOutcome = await first;
  expect(firstOutcome.ok).toBe(false);
  if (!firstOutcome.ok) expect(firstOutcome.error).toBe(failure);
  const second = task.run(request());
  expect(starts).toBe(1);
  release();
  await Bun.sleep(0);
  expect(starts).toBe(2);
  secondHost.deliver({ id: secondHost.sent[0].id, ok: true, result: [null] });
  expect(await second).toEqual([null]);
  const disposal = task.dispose();
  expect(task.dispose()).toBe(disposal);
  await disposal;
  expect(firstHost.listeners()).toBe(0);
  expect(secondHost.listeners()).toBe(0);
});

test("retirement rejection is retained by disposal and later requests", async () => {
  const failure = new Error("retirement failed");
  const host = controlled(() => Promise.reject(failure));
  const task = new EditorBidiTask(host.spawn);
  const pending = outcome(task.run(request()));
  host.fail("worker");
  await pending;
  await Bun.sleep(0);
  const next = await outcome(task.run(request()));
  expect(next.ok).toBe(false);
  if (!next.ok) expect(next.error).toBe(failure);
  const closed = await outcome(task.dispose());
  expect(closed.ok).toBe(false);
  if (!closed.ok) expect(closed.error).toBe(failure);
});

test("sparse worker results cannot admit missing selections", async () => {
  const host = controlled();
  const task = new EditorBidiTask(host.spawn);
  const pending = outcome(task.run(request()));
  const sparse: EditorBidiResult[number][] = [];
  sparse.length = 1;
  host.deliver({ id: host.sent[0].id, ok: true, result: sparse });
  expect(await pending).toMatchObject({
    ok: false,
    error: { message: "Bidi worker returned an invalid result" },
  });
  await task.dispose();
});

test("worker boundary rejects malformed ranges and preserves valid result identity", async () => {
  const malformed: unknown[] = [
    [42],
    [{}],
    [{ anchor: 4, focus: 4, bidi: { level: "1", association: 1 } }],
    [{ anchor: 4, focus: 4, bidi: { level: 1, association: 9 } }],
    { length: 1 },
  ];
  for (const result of malformed) {
    const host = controlled();
    const task = new EditorBidiTask(host.spawn);
    const pending = outcome(task.run(request()));
    const sent = host.sent[0];
    if (!sent) throw new Error("Bidi fixture did not receive its ordering request");
    deliverMalformed(host, { id: sent.id, ok: true, result });
    expect(await pending).toMatchObject({
      ok: false,
      error: { message: "Bidi worker returned an invalid result" },
    });
    await task.dispose();
  }

  const host = controlled();
  const task = new EditorBidiTask(host.spawn);
  const result = [{ anchor: 4, focus: 4, bidi: { level: 1, association: 1 } }];
  const pending = task.run(request());
  const sent = host.sent[0];
  if (!sent) throw new Error("Bidi fixture did not receive its ordering request");
  host.deliver({ id: sent.id, ok: true, result });
  expect(await pending).toBe(result);
  await task.dispose();
});

test("closing active bidi work cancels its consumer and awaits worker termination", async () => {
  let release!: () => void;
  const host = controlled(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const task = new EditorBidiTask(host.spawn);
  const pending = outcome(task.run(request()));
  let retired = false;
  const disposal = task.dispose();
  void disposal.then(() => {
    retired = true;
  });
  expect(await pending).toMatchObject({ ok: false, error: { name: "AbortError" } });
  expect(task.dispose()).toBe(disposal);
  expect(host.listeners()).toBe(0);
  expect(retired).toBe(false);
  release();
  await disposal;
  expect(retired).toBe(true);
  expect(await outcome(task.run(request()))).toMatchObject({
    ok: false,
    error: { message: "Editor bidi task is disposed" },
  });
});

test("synchronous worker send and termination failures retain exact identities", async () => {
  const sendFailure = new Error("send failed");
  const retireFailure = new Error("retirement failed");
  const host = controlled(() => {
    throw retireFailure;
  });
  host.worker.postMessage = () => {
    throw sendFailure;
  };
  const task = new EditorBidiTask(host.spawn);
  const sent = await outcome(task.run(request()));
  expect(sent.ok).toBe(false);
  if (!sent.ok) expect(sent.error).toBe(sendFailure);
  const closed = await outcome(task.dispose());
  expect(closed.ok).toBe(false);
  if (!closed.ok) expect(closed.error).toBe(retireFailure);
});

test("complete run queries reject gaps, overlaps and missing coverage", async () => {
  const query: EditorBidiRequest = {
    lines: [{ text: "abc אבג xyz" }],
    carets: [],
    right: true,
    runsForLine: 0,
  };
  const actual = new EditorBidiTask();
  try {
    expect(await actual.run(query)).toEqual([
      { anchor: 0, focus: 4, bidi: { level: 0, association: 1 } },
      { anchor: 4, focus: 7, bidi: { level: 1, association: 1 } },
      { anchor: 7, focus: 11, bidi: { level: 0, association: 1 } },
    ]);
    expect(await actual.run({ ...query, lines: [{ text: "" }] })).toEqual([
      { anchor: 0, focus: 0, bidi: { level: 0, association: 1 } },
    ]);
  } finally {
    await actual.dispose();
  }
  for (const ranges of [
    [],
    [{ anchor: 1, focus: 11 }],
    [{ anchor: 0, focus: 10 }],
    [
      { anchor: 0, focus: 8 },
      { anchor: 7, focus: 11 },
    ],
  ]) {
    const host = controlled();
    const task = new EditorBidiTask(host.spawn);
    const pending = outcome(task.run(query));
    host.deliver({
      id: host.sent[0].id,
      ok: true,
      result: ranges.map((range) => ({ ...range, bidi: { level: 0, association: 1 } })),
    });
    expect(await pending).toMatchObject({
      ok: false,
      error: { message: "Bidi worker returned an invalid result" },
    });
    await task.dispose();
  }
});

test("host shutdown rejects active and queued bidi work and detaches listeners", async () => {
  const host = controlled();
  const task = new EditorBidiTask(host.spawn);
  const active = outcome(task.run(request()));
  const queued = outcome(task.run(request("next")));
  await host.release();
  expect(await active).toMatchObject({ ok: false, error: { name: "AbortError" } });
  expect(await queued).toMatchObject({
    ok: false,
    error: { message: "editor fixture worker disposed" },
  });
  expect(host.listeners()).toBe(0);
  await task.dispose();
});
