import { controlledEditorWorker } from "../editor-worker-host.fixture.ts";
import type { RichWorkerRequest, RichWorkerReply, RichWorkerSnapshot } from "./worker-contract.ts";
import { workerService } from "../../../platform/host-worker.ts";
import { webWorker } from "../../../platform/web-worker.ts";
import { expect, test } from "bun:test";
import { RichEditingWorker } from "./worker-client.ts";

function errorMessage(value: unknown): string {
  if (!(value instanceof Error)) throw new Error("Expected a worker error object");
  return value.message;
}

async function seededSnapshotWithFragment(): Promise<RichWorkerSnapshot> {
  const client = new RichEditingWorker(() => false);
  try {
    const opened = await client.open("<p><b>abcd</b></p>");
    const selected = await client.apply({
      session: client.session,
      baseRevision: opened.state.revision,
      command: { type: "select", selection: { anchor: 1, focus: 3 } },
    });
    const captured = await client.apply(
      {
        session: client.session,
        baseRevision: selected.state.revision,
        command: { type: "read-selection-fragment" },
      },
      true,
    );
    if (!captured.selectionFragment) throw new Error("Expected a seeded selection fragment");
    return captured;
  } finally {
    await client.dispose();
  }
}

async function expectMalformedSuccess(
  snapshot: RichWorkerSnapshot,
  message: string,
): Promise<void> {
  const host = controlledEditorWorker<RichWorkerRequest, RichWorkerReply>();
  const client = new RichEditingWorker(() => false, host.spawn);
  try {
    const opened = client.open("valid request").catch((error: unknown) => error);
    const request = host.sent[0];
    if (!request) throw new Error("Expected the open request to be sent");
    host.deliver({ type: "result", id: request.id, ok: true, snapshot });
    const failure = await opened;
    expect(failure).toBeInstanceOf(Error);
    if (!(failure instanceof Error)) throw new Error("Expected malformed reply to reject");
    expect(failure.message).toBe(message);
    await client.dispose();
  } finally {
    await host.release();
  }
}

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
    expect(await stale.catch(errorMessage)).toBe("Rich editing command has a stale base revision");
  } finally {
    await client.dispose();
  }
});

test("real worker delegates custom URL decisions in order and preserves local error identity", async () => {
  const seen: string[] = [];
  const failure = new Error("link policy failed");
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
      .catch((error: unknown) => error);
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
  const host = controlledEditorWorker<RichWorkerRequest, RichWorkerReply>(() => terminated);
  const client = new RichEditingWorker(() => false, host.spawn);
  const opened = client.open("pending").catch((error: unknown) => error);
  const disposal = client.dispose();
  expect(client.dispose()).toBe(disposal);
  expect(await opened).toMatchObject({ name: "AbortError" });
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
  const failure = new Error("worker crashed");
  const retirement = new Error("termination failed");
  let spawned = 0;
  const host = controlledEditorWorker<RichWorkerRequest, RichWorkerReply>(() =>
    Promise.reject(retirement),
  );
  const client = new RichEditingWorker(
    () => false,
    () => {
      spawned++;
      return host.spawn();
    },
  );
  const opened = client.open("pending").catch((error: unknown) => error);
  host.fail(failure);
  expect(await opened).toBe(failure);
  expect(
    await client
      .apply({ session: client.session, baseRevision: 0, command: { type: "read" } })
      .catch((error: unknown) => error),
  ).toBe(failure);
  expect(spawned).toBe(1);
  expect(await client.dispose().catch((error: unknown) => error)).toBe(retirement);
});

test("a malformed success reply rejects and retires the worker instead of publishing success", async () => {
  const service = workerService<RichWorkerRequest, RichWorkerReply>("malformed rich fixture");
  const release = service.bind(() =>
    webWorker(
      new Worker(new URL("./malformed-worker.fixture.ts", import.meta.url), { type: "module" }),
    ),
  );
  const owned = service.create();
  const client = new RichEditingWorker(
    () => false,
    () => owned,
  );
  try {
    const openError = await client.open("x").then(
      () => null,
      (error: unknown) => error,
    );
    expect(openError).toBeInstanceOf(Error);
    await client.dispose();
    expect(owned.signal.aborted).toBe(true);
  } finally {
    await release();
  }
});

test("a sparse undo history is rejected at the worker boundary", async () => {
  const snapshot = await seededSnapshotWithFragment();
  const undo: string[] = [];
  undo.length = 1;
  await expectMalformedSuccess({ ...snapshot, undo }, "Invalid rich worker history");
});

test("a missing font mark is rejected at the worker boundary", async () => {
  const snapshot = await seededSnapshotWithFragment();
  const fontFormat = structuredClone(snapshot.fontFormat);
  Reflect.deleteProperty(fontFormat, "bold");
  await expectMalformedSuccess({ ...snapshot, fontFormat }, "Invalid rich worker font state");
});

test("an invalid selection fragment root is rejected at the worker boundary", async () => {
  const snapshot = await seededSnapshotWithFragment();
  const selectionFragment = snapshot.selectionFragment;
  if (!selectionFragment) throw new Error("Expected a seeded selection fragment");
  const fragment = structuredClone(selectionFragment);
  Reflect.deleteProperty(fragment.root, "childNodes");
  await expectMalformedSuccess(
    { ...snapshot, selectionFragment: fragment },
    "Invalid rich worker selection fragment",
  );
});

test("queued typing uses the preceding caret while delayed replacement retains its revision", async () => {
  const client = new RichEditingWorker(() => false);
  try {
    const opened = await client.open("<p><b>old</b></p>");
    // Queue selection and all characters without awaiting a single worker reply.
    const selection = client.apply({
      session: client.session,
      baseRevision: opened.state.revision,
      command: { type: "select", selection: { anchor: 3, focus: 0 } },
    });
    const typed = ["א", "👩🏽‍💻", "e\u0301"].map((text) => client.input({ type: "insert-text", text }));
    const paste = client
      .apply({
        session: client.session,
        baseRevision: opened.state.revision,
        command: {
          type: "replace",
          label: "Paste",
          range: { from: 0, to: 0 },
          content: { type: "text", text: "late" },
        },
      })
      .catch(errorMessage);
    await selection;
    const results = await Promise.all(typed);
    expect(results.map((result) => result.current.html)).toEqual([
      "<p><b>א</b></p>",
      "<p><b>א👩🏽‍💻</b></p>",
      "<p><b>א👩🏽‍💻e\u0301</b></p>",
    ]);
    expect(results.map((result) => result.state.selection.focus)).toEqual([1, 8, 10]);
    expect(await paste).toBe("Rich editing command has a stale base revision");
    const undone = await client.input({ type: "undo" });
    // Letters typed in one go are one step.
    expect(undone.current.html).toBe("<p><b>old</b></p>");
    expect((await client.input({ type: "redo" })).current.html).toBe(results[2].current.html);
  } finally {
    await client.dispose();
  }
});

test("queued composition commits before following typing, and rejected input cannot mutate it", async () => {
  const client = new RichEditingWorker(() => false);
  try {
    const opened = client.open("<p>x</p>");
    const first = client.input({ type: "preedit", text: "に", start: 1, length: 0 });
    const second = client.input({ type: "preedit", text: "日本", start: 2, length: 0 });
    const rejected = client.input({ type: "insert-text", text: "wrong" }).catch(errorMessage);
    const commit = client.input({ type: "commit-composition" });
    const typed = client.input({ type: "insert-text", text: "語" });
    await opened;
    expect((await first).current.source).toBe("<p>x</p>");
    expect((await second).presentation.html).toBe("<p>日本x</p>");
    expect(await rejected).toBe("Rich composition must finish before another editing command");
    expect((await commit).undo).toEqual(["Composition"]);
    const result = await typed;
    expect(result.current.html).toBe("<p>日本語x</p>");
    expect(result.undo).toEqual(["Composition", "Typing"]);
    expect(
      await client.input({ type: "insert-text", text: "blocked" }, true).catch(errorMessage),
    ).toBe("Rich editing document is read only");
    expect((await client.input({ type: "undo" })).current.html).toBe("<p>日本x</p>");
  } finally {
    await client.dispose();
  }
});

test("worker font snapshots follow pending caret style, range formatting and undo", async () => {
  const client = new RichEditingWorker(() => false);
  try {
    let value = await client.open("<b>ab</b>cd");
    expect(value.fontFormat).toEqual({ bold: true, italic: false });
    value = await client.input({ type: "format-font", mark: "bold" });
    expect(value.fontFormat).toEqual({ bold: false, italic: false });
    expect(value.current.source).toBe("<b>ab</b>cd");
    value = await client.input({ type: "preedit", text: "X", start: 0, length: 1 });
    expect(value.fontFormat.bold).toBe(false);
    value = await client.input({ type: "cancel-composition" });
    expect(value.fontFormat.bold).toBe(false);
    value = await client.apply({
      session: client.session,
      baseRevision: value.state.revision,
      command: { type: "select", selection: { anchor: 4, focus: 0 } },
    });
    expect(value.fontFormat.bold).toBe(true);
    value = await client.input({ type: "format-font", mark: "bold" });
    expect(value.fontFormat.bold).toBe(false);
    value = await client.input({ type: "undo" });
    expect(value.fontFormat.bold).toBe(true);
  } finally {
    await client.dispose();
  }
});
test("worker reports unresolved font state without rejecting document reads", async () => {
  const client = new RichEditingWorker(() => false);
  try {
    const value = await client.open('<span style="font-weight:var(--weight)">ab</span>');
    expect(value.fontFormat).toEqual({ bold: null, italic: false });
    expect(value.current.source).toContain("var(--weight)");
  } finally {
    await client.dispose();
  }
});

test("selection fragment reads are version-bound, read-only and stable across later input", async () => {
  const trace = (phase: string) => {
    if (process.env.YORE_RICH_TEST_TRACE) console.error("[rich-fragment-test]", phase);
  };
  trace("start");
  const client = new RichEditingWorker(() => true);
  try {
    let value = await client.open('<p><a href="page:x"><b>abcd</b></a></p>');
    value = await client.apply({
      session: client.session,
      baseRevision: value.state.revision,
      command: { type: "select", selection: { anchor: 3, focus: 1 } },
    });
    trace("selected");
    const revision = value.state.revision;
    const query = client.apply(
      {
        session: client.session,
        baseRevision: revision,
        command: { type: "read-selection-fragment" },
      },
      true,
    );
    const typed = client.input({ type: "insert-text", text: "X" });
    trace("queued");
    const captured = await query;
    trace("captured");
    expect(captured.state.revision).toBe(revision);
    expect(captured.current.source).toBe(value.current.source);
    expect(captured.undo).toEqual([]);
    expect(captured.selectionFragment?.offsetText).toBe("bc");
    expect(captured.selectionFragment?.revision).toBe(revision);
    expect(captured.selectionFragment?.root.childNodes[0]).toMatchObject({
      tagName: "A",
      attributes: { href: "page:x" },
      childNodes: [{ tagName: "B", childNodes: [{ data: "bc" }] }],
    });
    trace("before typing wait");
    const changed = await typed;
    trace("typed");
    expect(changed.state.text).toBe("aXd\n");
    expect(changed.selectionFragment).toBeUndefined();
    expect(captured.selectionFragment?.offsetText).toBe("bc");
    trace("before rejection assertion");
    const failure = await client
      .apply({
        session: client.session,
        baseRevision: revision,
        command: { type: "read-selection-fragment" },
      })
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    expect(errorMessage(failure)).toContain("stale base revision");
    trace("asserted");
  } finally {
    trace("disposing");
    await client.dispose();
    trace("disposed");
  }
});

test("worker confirms paragraph state through alignment, heading changes and undo", async () => {
  const client = new RichEditingWorker(() => false);
  try {
    const opened = await client.open('<h2 dir="rtl">abc</h2>');
    expect(opened.paragraphFormat).toEqual({ tag: "H2", alignment: "right" });
    expect(
      (await client.input({ type: "align-block", alignment: "center" })).paragraphFormat,
    ).toEqual({ tag: "H2", alignment: "center" });
    expect((await client.input({ type: "format-block", tag: "P" })).paragraphFormat).toEqual({
      tag: "P",
      alignment: "center",
    });
    expect((await client.input({ type: "undo" })).paragraphFormat).toEqual({
      tag: "H2",
      alignment: "center",
    });
    expect((await client.input({ type: "undo" })).paragraphFormat).toEqual(opened.paragraphFormat);
  } finally {
    await client.dispose();
  }
});

test("worker confirms list toggle state and restores it through undo", async () => {
  const client = new RichEditingWorker(() => false);
  try {
    expect((await client.open("<p>item</p>")).listKind).toBeNull();
    expect((await client.input({ type: "toggle-list", kind: "UL" })).listKind).toBe("UL");
    expect((await client.input({ type: "toggle-list", kind: "OL" })).listKind).toBe("OL");
    expect((await client.input({ type: "toggle-list", kind: "OL" })).listKind).toBeNull();
    expect((await client.input({ type: "undo" })).listKind).toBe("OL");
  } finally {
    await client.dispose();
  }
});

test("worker confirms shared link edits and exact-caret link lookup", async () => {
  const client = new RichEditingWorker(() => false);
  try {
    const initial = await client.open("<p>text</p>");
    const inserted = await client.apply({
      session: client.session,
      baseRevision: initial.state.revision,
      command: {
        type: "set-link",
        range: { from: 0, to: 4 },
        href: "https://example.test/",
        text: "link",
      },
    });
    expect(inserted.link).toEqual({ from: 0, to: 4, href: "https://example.test/", text: "link" });
    const removed = await client.apply({
      session: client.session,
      baseRevision: inserted.state.revision,
      command: {
        type: "set-link",
        range: { from: 4, to: 4 },
        href: null,
      },
    });
    expect(removed.link).toBeNull();
    expect(removed.current.html).toBe("<p>link</p>");
    expect((await client.input({ type: "undo" })).link).toEqual(inserted.link);
  } finally {
    await client.dispose();
  }
});

test("realm shutdown wakes every shared policy waiter before the thread is retired", async () => {
  let wokeBeforeTermination = false;
  const host = controlledEditorWorker<RichWorkerRequest, RichWorkerReply>(() => {
    wokeBeforeTermination = host.sent.every(
      (request) => Atomics.load(new Int32Array(request.policyReply), 0) === 3,
    );
  });
  const client = new RichEditingWorker(() => true, host.spawn);
  const first = client.open("pending").catch((error: unknown) => error);
  const second = client
    .input({ type: "insert-text", text: "queued" })
    .catch((error: unknown) => error);
  expect(host.sent.length).toBe(2);
  await host.release();
  expect(await first).toMatchObject({ message: "editor fixture worker disposed" });
  expect(await second).toBe(await first);
  expect(wokeBeforeTermination).toBe(true);
  expect(host.listeners()).toBe(0);
  await client.dispose();
});
