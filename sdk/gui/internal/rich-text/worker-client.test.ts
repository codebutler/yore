import { expect, test } from "bun:test";
import { RichEditingWorker } from "./worker-client.ts";

test("real rich worker owns edits, provisional composition and history", async () => {
  const client = new RichEditingWorker(() => false);
  try {
    let current = await client.open("<P><b>ab</b></P>");
    const apply = async (command: Parameters<RichEditingWorker["apply"]>[0]["command"]) => {
      current = await client.apply({
        session: client.session,
        baseRevision: current.state.revision,
        command,
      });
      return current;
    };
    await apply({ type: "select", selection: { anchor: 1, focus: 2 } });
    await apply({ type: "preedit", text: "に", start: 1, length: 0 });
    expect(current.current.source).toBe("<P><b>ab</b></P>");
    expect(current.presentation.html).toBe("<p><b>aに</b></p>");
    expect(current.undo).toEqual([]);
    await apply({ type: "commit-composition", text: "日本" });
    expect(current.current.html).toBe("<p><b>a日本</b></p>");
    expect(current.undo).toEqual(["Composition"]);
    await apply({ type: "undo" });
    expect(current.current.source).toBe("<P><b>ab</b></P>");
    const stale = client.apply({
      session: client.session,
      baseRevision: 0,
      command: { type: "read" },
    });
    expect(await stale.catch((error: Error) => error.message)).toBe(
      "Rich editing command has a stale base revision",
    );
  } finally {
    await client.dispose();
  }
});

test("real worker delegates custom URL decisions in order and preserves local error identity", async () => {
  const seen: string[] = [];
  const failure = { code: "LINK_POLICY_FAILED" };
  const client = new RichEditingWorker((href) => {
    seen.push(href);
    if (href === "fail:item") throw failure;
    return href.startsWith("allow:");
  });
  try {
    const initial = await client.open('<p><a href="allow:one">a</a><a href="deny:two">b</a></p>');
    expect(seen).toEqual(["allow:one", "deny:two"]);
    expect(initial.current.html).toBe('<p><a href="allow:one">a</a><a>b</a></p>');
    const result = await client
      .apply({
        session: client.session,
        baseRevision: 0,
        command: {
          type: "replace",
          label: "Paste",
          range: { from: 0, to: 0 },
          content: { type: "html", html: '<a href="fail:item">x</a>' },
        },
      })
      .catch((error) => error);
    expect(result).toBe(failure);
    const after = await client.apply({
      session: client.session,
      baseRevision: 0,
      command: { type: "read" },
    });
    expect(after.current.html).toBe(initial.current.html);
    expect(after.undo).toEqual([]);
  } finally {
    await client.dispose();
  }
});

test("dispose awaits the exact termination promise, rejects pending work and is idempotent", async () => {
  let finish!: () => void;
  const terminated = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const worker = {
    onmessage: null,
    onerror: null,
    onmessageerror: null,
    postMessage() {},
    terminate: () => terminated,
  };
  const client = new RichEditingWorker(
    () => false,
    () => worker as unknown as Worker,
  );
  const opened = client.open("pending").catch((error) => error);
  const disposal = client.dispose();
  expect(client.dispose()).toBe(disposal);
  expect((await opened).name).toBe("AbortError");
  let done = false;
  void disposal.then(() => {
    done = true;
  });
  await Promise.resolve();
  expect(done).toBe(false);
  finish();
  await disposal;
  expect(done).toBe(true);
});

test("termination failure retains identity and a crashed owner never silently respawns", async () => {
  const failure = { cause: "worker crashed" },
    retirement = { cause: "termination failed" };
  let spawned = 0;
  const worker = {
    onmessage: null,
    onerror: null as ((event: ErrorEvent) => void) | null,
    onmessageerror: null,
    postMessage() {},
    terminate: () => Promise.reject(retirement),
  };
  const client = new RichEditingWorker(
    () => false,
    () => {
      spawned++;
      return worker as unknown as Worker;
    },
  );
  const opened = client.open("pending").catch((error) => error);
  worker.onerror!({ error: failure } as ErrorEvent);
  expect(await opened).toBe(failure);
  expect(
    await client
      .apply({ session: client.session, baseRevision: 0, command: { type: "read" } })
      .catch((error) => error),
  ).toBe(failure);
  expect(spawned).toBe(1);
  expect(await client.dispose().catch((error) => error)).toBe(retirement);
});

test("a malformed success reply rejects and retires the worker instead of publishing success", async () => {
  let stopped = false;
  const worker = {
    onmessage: null as ((event: MessageEvent) => void) | null,
    onerror: null,
    onmessageerror: null,
    postMessage() {},
    terminate() {
      stopped = true;
    },
  };
  const client = new RichEditingWorker(
    () => false,
    () => worker as unknown as Worker,
  );
  const opened = client.open("x").catch((error) => error);
  worker.onmessage!({ data: { type: "result", id: 1, ok: true, snapshot: {} } } as MessageEvent);
  expect(await opened).toBeInstanceOf(Error);
  expect(stopped).toBe(true);
  await client.dispose();
});
