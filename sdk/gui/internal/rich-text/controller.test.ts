import assert from "node:assert/strict";
import { fixturePromise } from "../../../std/testing/promise.ts";
import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { RichEditingController } from "./controller.ts";
import { RichEditingWorker } from "./worker-client.ts";
import { parseRichHtml } from "../../../platform/renderer/rich-text-html.ts";
import { wordProcessorPolicy } from "../../../platform/renderer/rich-text-policy.ts";
import { buildOffsetMap } from "../../../platform/text-offsets.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("controller tree load waits for worker admission and host presentation", async () => {
  const installed: string[] = [];
  const controller = new RichEditingController(
    () => false,
    (value) =>
      fixturePromise(() => () => {
        installed.push(value.root.childNodes[0]?.tagName ?? "empty");
      }),
  );
  try {
    await controller.open("<p>old</p>");
    const root = parseRichHtml(
      "<h1>New</h1>",
      wordProcessorPolicy(() => false),
    ).root;
    const loaded = await controller.loadTree(root);
    expect(loaded.current.root).toEqual(root);
    expect(loaded.current.source).toBe("<h1>New</h1>");
    expect(controller.presented).toBe(loaded);
    expect(installed).toEqual(["P", "H1"]);
  } finally {
    await controller.dispose();
  }
});

test("host refresh preserves revision and history and orders later input behind geometry", async () => {
  const entered = deferred<undefined>(),
    release = deferred<undefined>();
  const revisions: number[] = [];
  const signals: AbortSignal[] = [];
  let hold = false;
  const controller = new RichEditingController(
    () => false,
    async (value, signal) => {
      signals.push(signal);
      if (hold) {
        hold = false;
        entered.resolve(undefined);
        await release.promise;
      }
      return () => {
        revisions.push(value.revision);
      };
    },
  );
  try {
    await controller.open("<P>original</P>");
    const before = await controller.input({ type: "insert-text", text: "x" });
    hold = true;
    const refresh = controller.refreshPresentation();
    const later = controller.input({ type: "insert-text", text: "y" });
    await entered.promise;
    expect(controller.presented).toBe(before);
    expect(signals[1].aborted).toBe(false);
    expect(revisions).toEqual([0, 1]);
    release.resolve(undefined);
    const refreshed = await refresh;
    expect(refreshed).toBe(before);
    expect(refreshed.current.source).toBe(before.current.source);
    expect(refreshed.history).toEqual(before.history);
    const after = await later;
    expect(after.state.revision).toBe(before.state.revision + 1);
    expect(after.current.html).toBe("<p>xyoriginal</p>");
    expect(revisions).toEqual([0, 1, 1, 2]);
    expect(signals.map((signal) => signal.aborted)).toEqual([true, true, true, false]);
  } finally {
    release.resolve(undefined);
    await controller.dispose();
  }
});

test("a failed host refresh ends editing with its own failure, and the document can still be saved", async () => {
  const failure = { resize: "shape failed" };
  let fail = false;
  const controller = new RichEditingController(
    () => false,
    () => {
      return fixturePromise(() => {
        // Preserve the deliberate non-Error sentinel identity asserted by this failure oracle.
        // oxlint-disable-next-line typescript/only-throw-error
        if (fail) throw failure;
        return () => {};
      });
    },
  );
  try {
    const before = await controller.open("<P>original</P>");
    fail = true;
    const refused = (work: Promise<unknown>) => work.catch((error: unknown) => error);
    expect(await refused(controller.refreshPresentation())).toBe(failure);
    expect(await refused(controller.input({ type: "insert-text", text: "late" }))).toBe(failure);
    expect(controller.committed).toBe(before);
    expect(await controller.flush()).toBe(before);
  } finally {
    await controller.dispose();
  }
});

test("retirement cancels refresh and waits for its late geometry without committing", async () => {
  const entered = deferred<undefined>(),
    release = deferred<undefined>();
  let hold = false,
    commits = 0;
  let geometrySignal: AbortSignal | undefined;
  const controller = new RichEditingController(
    () => false,
    async (_value, signal) => {
      if (hold) {
        geometrySignal = signal;
        entered.resolve(undefined);
        await release.promise;
      }
      return () => {
        commits++;
      };
    },
  );
  await controller.open("original");
  hold = true;
  const refresh = controller.refreshPresentation();
  void refresh.catch(() => {});
  await entered.promise;
  let retired = false;
  const disposal = controller.dispose();
  void disposal.then(() => {
    retired = true;
  });
  expect(geometrySignal?.aborted).toBe(true);
  await Promise.resolve();
  expect(retired).toBe(false);
  release.resolve(undefined);
  expect(refresh).rejects.toBe(
    requiredFixtureValue(
      geometrySignal,
      "retirement cancels refresh and waits for its late geometry without committing requires geometrySignal",
    ).reason,
  );
  await Promise.resolve();
  await disposal;
  expect(commits).toBe(1);
});

test("flush waits accepted edits and their host commit; later input is a separate checkpoint", async () => {
  const preparing = deferred<undefined>(),
    release = deferred<undefined>();
  const installed: number[] = [],
    signals: AbortSignal[] = [];
  const controller = new RichEditingController(
    () => false,
    async (value, signal) => {
      signals.push(signal);
      if (value.revision === 1) {
        preparing.resolve(undefined);
        await release.promise;
      }
      return () => {
        installed.push(value.revision);
      };
    },
  );
  try {
    await controller.open("<P>x</P>");
    const first = controller.input({ type: "insert-text", text: "a" });
    const checkpoint = controller.flush();
    const second = controller.input({ type: "insert-text", text: "b" });
    await preparing.promise;
    expect(
      requiredFixtureValue(
        controller.committed,
        "flush waits accepted edits and their host commit; later input is a separate checkpoint requires controller.committed",
      ).current.html,
    ).toBe("<p>ax</p>");
    expect(
      requiredFixtureValue(
        controller.presented,
        "flush waits accepted edits and their host commit; later input is a separate checkpoint requires controller.presented",
      ).current.source,
    ).toBe("<P>x</P>");
    expect(installed).toEqual([0]);
    expect(signals[0].aborted).toBe(false);
    release.resolve(undefined);
    expect(await checkpoint).toBe(await first);
    expect((await checkpoint).current.html).toBe("<p>ax</p>");
    expect((await second).current.html).toBe("<p>abx</p>");
    expect(installed).toEqual([0, 1, 2]);
    expect(signals.map((signal) => signal.aborted)).toEqual([true, true, false]);
  } finally {
    await controller.dispose();
  }
});

test("failed command retains identity and unchanged state, followed by explicit successful input", async () => {
  const failure = { kind: "URL policy failure" };
  const controller = new RichEditingController(
    () => {
      // Preserve the deliberate non-Error sentinel identity asserted by this failure oracle.
      // oxlint-disable-next-line typescript/only-throw-error
      throw failure;
    },
    () => fixturePromise(() => () => {}),
  );
  try {
    const initial = await controller.open("abc");
    const failed = controller.apply({
      session: controller.session,
      baseRevision: initial.state.revision,
      command: {
        type: "replace",
        label: "Paste",
        range: { from: 0, to: 0 },
        content: { type: "html", html: '<a href="custom:item">x</a>' },
      },
    });
    const saved = controller.flush();
    expect(await failed.catch((error: unknown) => error)).toBe(failure);
    expect((await saved).current.source).toBe("abc");
    expect((await controller.flush()).current.source).toBe("abc");
    expect(controller.presented).toBe(initial);
    expect((await controller.input({ type: "insert-text", text: "X" })).current.html).toBe("Xabc");
  } finally {
    await controller.dispose();
  }
});

test("what others changed waits for input, and never replaces text it was not made from", async () => {
  const controller = new RichEditingController(
    () => false,
    () => fixturePromise(() => () => {}),
  );
  try {
    const opened = await controller.open("<p>mine</p>");
    // Asked for while a letter is on its way: it is taken in after it.
    const typed = controller.input({ type: "insert-text", text: "a" });
    const received = controller.receive({ html: "<p>theirs and amine</p>" });
    await typed;
    expect((await received).current.source).toBe("<p>theirs and amine</p>");

    const late = controller.input({ type: "insert-text", text: "b" });
    expect(await controller.receiveOver({ html: "<p>x</p>" }, opened.current.source)).toBeNull();
    const over = (await late).current.source;
    expect((await controller.flush()).current.source).toBe(over);
    const root = parseRichHtml(
      "<h1>both</h1>",
      wordProcessorPolicy(() => false),
    ).root;
    expect((await controller.receiveOver({ tree: root }, over))?.current.html).toBe(
      "<h1>both</h1>",
    );

    // Not under text that is being composed either.
    await controller.input({ type: "preedit", text: "k", start: 1, length: 0 });
    expect(await controller.receiveOver({ html: "<p>x</p>" }, "<h1>both</h1>")).toBeNull();
    await controller.input({ type: "cancel-composition" });
    expect(await controller.receiveOver({ html: "<p>x</p>" }, "<h1>both</h1>")).not.toBeNull();
  } finally {
    await controller.dispose();
  }
});

test("others' changes are made where they are, unless the tree is another or text is composed there", async () => {
  const controller = new RichEditingController(
    () => false,
    () => fixturePromise(() => () => undefined),
  );
  const text = (path: readonly number[], added: string) =>
    ({ type: "text", path, from: 0, to: 0, text: added }) as const;
  try {
    const opened = await controller.open("<p>one</p><p>two</p>");
    await controller.apply({
      session: controller.session,
      baseRevision: opened.state.revision,
      command: { type: "select", selection: { anchor: 7, focus: 7 } },
    });
    // A selection alone leaves the tree the same one.
    expect(controller.presented?.at).toBe(opened.at);
    // Nothing to make takes no step of the user's away.
    const typed = await controller.input({ type: "insert-text", text: "!" });
    expect(typed.history.undo).toHaveLength(1);
    const same = await controller.applyChange({ at: typed.at, edits: [] });
    expect(same?.history.undo).toEqual(typed.history.undo);
    expect(same?.at).toBe(typed.at);
    const { at: before } = await controller.input({ type: "undo" });

    const changed = await controller.applyChange({
      at: before,
      edits: [text([0, 0], "> "), text([1, 0], "> ")],
    });
    expect(changed?.current.html).toBe("<p>&gt; one</p><p>&gt; two</p>");
    expect(changed?.currentSelection.focus).toEqual({ path: [1, 0], offset: 5 });
    expect(changed?.history.undo).toEqual([]);

    // Made for the tree before.
    expect(await controller.applyChange({ at: before, edits: [text([0, 0], "x")] })).toBeNull();
    // All of it, or nothing.
    const { at } = controller.presented ?? opened;
    expect(at).not.toBe(before);
    expect(
      controller.applyChange({ at, edits: [text([0, 0], "x"), text([7, 0], "x")] }),
    ).rejects.toThrow("Rich structural edit path is invalid");
    expect((await controller.flush()).current.html).toBe("<p>&gt; one</p><p>&gt; two</p>");

    await controller.input({ type: "preedit", text: "k", start: 1, length: 0 });
    expect(await controller.applyChange({ at, edits: [text([1, 0], "x")] })).toBeNull();
    const beside = await controller.applyChange({
      at,
      edits: [{ type: "children", path: [], from: 0, to: 1, children: [] }],
    });
    expect(beside?.state.composing).toBe(true);
    expect(beside?.state.text).toBe("> twok\n");
    expect(beside?.current.html).toBe("<p>&gt; two</p>");
    await controller.input({ type: "commit-composition", text: "K" });
    expect((await controller.flush()).current.html).toBe("<p>&gt; twoK</p>");
  } finally {
    await controller.dispose();
  }
});

/** A host that shows a document unless it holds one of `refuses`. */
function pickyHost(refuses: readonly string[]) {
  const failure = { kind: "host projection failed" };
  const shown: string[] = [];
  const controller = new RichEditingController(
    () => false,
    (value) =>
      fixturePromise(() => {
        const text = buildOffsetMap(value.root).text;
        // Preserve the deliberate non-Error sentinel identity asserted by this failure oracle.
        // oxlint-disable-next-line typescript/only-throw-error
        if (refuses.some((part) => text.includes(part))) throw failure;
        return () => {
          shown.push(text);
        };
      }),
  );
  return { controller, failure, shown };
}
const refusal = (work: Promise<unknown>) => work.catch((error: unknown) => error);

test("a document from elsewhere that cannot be shown leaves this one as it was, to edit and to save", async () => {
  const { controller, failure, shown } = pickyHost(["REFUSED"]);
  try {
    const opened = await controller.open("<p>mine</p>");
    await controller.apply({
      session: controller.session,
      baseRevision: opened.state.revision,
      command: { type: "select", selection: { anchor: 4, focus: 4 } },
    });
    const base = (await controller.input({ type: "insert-text", text: "!" })).state.revision;
    const received = controller.apply({
      session: controller.session,
      baseRevision: base,
      command: { type: "receive-document", source: "<p>REFUSED</p>" },
    });
    // Asked for while the other document is still on its way.
    const saved = controller.flush();
    expect(await refusal(received)).toBe(failure);
    expect((await saved).current.source).toBe("<p>mine!</p>");
    expect(controller.committed).toBe(controller.presented);
    // The caret is where it was.
    await controller.input({ type: "insert-text", text: "?" });
    expect((await controller.flush()).current.source).toBe("<p>mine!?</p>");
    expect(shown.at(-1)).toBe("mine!?\n");
    // The next one that can be shown is.
    await controller.apply({
      session: controller.session,
      baseRevision: requiredFixtureValue(controller.presented, "presented").state.revision,
      command: { type: "receive-document", source: "<p>theirs</p>" },
    });
    expect((await controller.flush()).current.source).toBe("<p>theirs</p>");
  } finally {
    await controller.dispose();
  }
});

test("a tree that cannot be shown goes back though its HTML is the same", async () => {
  const failure = new Error("host projection failed");
  const controller = new RichEditingController(
    () => false,
    (value) =>
      fixturePromise(() => {
        if (value.root.childNodes[0]?.childNodes.length === 2) throw failure;
        return () => {};
      }),
  );
  try {
    const opened = await controller.open("<p>mine</p>");
    const split = structuredClone(opened.current.root);
    const paragraph = requiredFixtureValue(split.childNodes[0], "paragraph");
    const text = requiredFixtureValue(paragraph.childNodes[0], "text");
    const root = {
      ...split,
      childNodes: [
        { ...paragraph, childNodes: ["mi", "ne"].map((data) => ({ ...text, data })) },
        ...split.childNodes.slice(1),
      ],
    };
    const received = controller.apply({
      session: controller.session,
      baseRevision: opened.state.revision,
      command: { type: "receive-tree", root, adoptEquivalentStructure: true },
    });
    expect(await refusal(received)).toBe(failure);
    await controller.input({ type: "insert-text", text: "!" });
    expect((await controller.flush()).current.source).toContain("!");
  } finally {
    await controller.dispose();
  }
});

test("an edit that cannot be shown is taken back, and the ones after it go on", async () => {
  const { controller, failure } = pickyHost(["X"]);
  try {
    await controller.open("abc");
    const first = controller.input({ type: "insert-text", text: "X" });
    const queued = controller.input({ type: "insert-text", text: "Y" });
    expect(await refusal(first)).toBe(failure);
    expect((await queued).current.source).toBe("Yabc");
    expect((await controller.flush()).current.source).toBe("Yabc");
  } finally {
    await controller.dispose();
  }
});

test("an unfinished composition that cannot be shown is taken back too", async () => {
  const { controller, failure } = pickyHost(["X"]);
  try {
    await controller.open("abc");
    expect(
      await refusal(controller.input({ type: "preedit", text: "X", start: 1, length: 0 })),
    ).toBe(failure);
    expect((await controller.input({ type: "insert-text", text: "Y" })).current.source).toBe(
      "Yabc",
    );
  } finally {
    await controller.dispose();
  }
});

test("a host that can show nothing any more ends editing, and the document can still be saved", async () => {
  const failure = { kind: "host projection failed" };
  const controller = new RichEditingController(
    () => false,
    (value) =>
      fixturePromise(() => {
        // Preserve the deliberate non-Error sentinel identity asserted by this failure oracle.
        // oxlint-disable-next-line typescript/only-throw-error
        if (value.revision) throw failure;
        return () => {};
      }),
  );
  try {
    const opened = await controller.open("abc");
    const first = controller.input({ type: "insert-text", text: "X" });
    const queued = controller.input({ type: "insert-text", text: "Y" });
    expect(await refusal(first)).toBe(failure);
    expect(await refusal(queued)).toBe(failure);
    expect(await controller.flush()).toBe(opened);
    expect(controller.presented).toBe(opened);
  } finally {
    await controller.dispose();
  }
});

test("a document that was never shown cannot be saved", async () => {
  const { controller, failure } = pickyHost(["REFUSED"]);
  try {
    expect(await refusal(controller.open("REFUSED"))).toBe(failure);
    expect(await refusal(controller.flush())).toBe(failure);
  } finally {
    await controller.dispose();
  }
});

test("dispose cancels preparation, prevents late installation and awaits exact worker retirement", async () => {
  const started = deferred<undefined>(),
    release = deferred<undefined>(),
    retired = deferred<undefined>();
  let stopped = false,
    commits = 0,
    signal!: AbortSignal;
  const worker = new RichEditingWorker(() => false);
  const originalDispose = worker.dispose.bind(worker);
  worker.dispose = async () => {
    await originalDispose();
    stopped = true;
    await retired.promise;
  };
  const controller = new RichEditingController(
    () => false,
    async (_value, valueSignal) => {
      signal = valueSignal;
      started.resolve(undefined);
      await release.promise;
      return () => {
        commits++;
      };
    },
    worker,
  );
  const opened = controller.open("pending").catch((error: unknown) => error);
  await started.promise;
  const disposal = controller.dispose();
  expect(controller.dispose()).toBe(disposal);
  expect(signal.aborted).toBe(true);
  let done = false;
  void disposal.then(() => {
    done = true;
  });
  release.resolve(undefined);
  expect(await opened).toBe(signal.reason);
  expect(commits).toBe(0);
  expect(done).toBe(false);
  // Consumer cancellation precedes thread exit. Await the real worker's
  // cached disposal barrier; the controller must still own the extra retirement.
  await originalDispose();
  expect(stopped).toBe(true);
  expect(done).toBe(false);
  retired.resolve(undefined);
  await disposal;
  expect(done).toBe(true);
  expect(
    await controller.input({ type: "insert-text", text: "late" }).catch((error: unknown) => error),
  ).toBe(signal.reason);
});

test("retirement failure is reported only after pending host preparation settles", async () => {
  const entered = deferred<undefined>(),
    release = deferred<undefined>();
  const failure = { kind: "termination failed" };
  const worker = new RichEditingWorker(() => false);
  const originalDispose = worker.dispose.bind(worker);
  worker.dispose = async () => {
    await originalDispose();
    // Preserve the deliberate non-Error sentinel identity asserted by this failure oracle.
    // oxlint-disable-next-line typescript/only-throw-error
    throw failure;
  };
  const controller = new RichEditingController(
    () => false,
    async () => {
      entered.resolve(undefined);
      await release.promise;
      return () => {};
    },
    worker,
  );
  const open = controller.open("abc").catch((error: unknown) => error);
  await entered.promise;
  let finished = false;
  const disposed = controller.dispose().catch((error: unknown) => {
    finished = true;
    return error;
  });
  // Allow termination to settle; host preparation is still an owned obligation.
  await originalDispose();
  await Promise.resolve();
  expect(finished).toBe(false);
  release.resolve(undefined);
  expect((await open).name).toBe("AbortError");
  expect(await disposed).toBe(failure);
});

test("close triggered synchronously by host installation cannot publish a presented snapshot", async () => {
  let retirement!: Promise<void>;
  const controller = new RichEditingController(
    () => false,
    () =>
      fixturePromise(() => () => {
        retirement = controller.dispose();
      }),
  );
  const error = await controller.open("abc").catch((error: unknown) => error);
  expect(error.name).toBe("AbortError");
  expect(controller.presented).toBeNull();
  expect(
    requiredFixtureValue(
      controller.committed,
      "close triggered synchronously by host installation cannot publish a presented snapshot requires controller.committed",
    ).current.source,
  ).toBe("abc");
  await retirement;
});

test("selection capture preserves the installed host projection and rejects stale requests", async () => {
  const signals: AbortSignal[] = [];
  let installed = 0;
  const controller = new RichEditingController(
    () => false,
    (_, signal) => {
      return fixturePromise(() => {
        signals.push(signal);
        return () => {
          installed++;
        };
      });
    },
  );
  try {
    const opened = await controller.open("<b>abcd</b>");
    const selected = await controller.apply({
      session: controller.session,
      baseRevision: opened.state.revision,
      command: { type: "select", selection: { anchor: 1, focus: 3 } },
    });
    const signal = requiredFixtureValue(
      signals.at(-1),
      "selection capture preserves the installed host projection and rejects stale requests requires signals.at(-1)",
    );
    const copied = await controller.selectionFragment(selected.state.revision);
    expect(copied.offsetText).toBe("bc");
    expect(installed).toBe(2);
    expect(signals).toHaveLength(2);
    expect(signal.aborted).toBe(false);
    await controller.apply({
      session: controller.session,
      baseRevision: selected.state.revision,
      command: { type: "read" },
    });
    expect(installed).toBe(2);
    const typed = await controller.input({ type: "insert-text", text: "X" });
    expect(typed.state.text).toBe("aXd");
    expect(installed).toBe(3);
    expect(signal.aborted).toBe(true);
    const failure = await controller
      .selectionFragment(selected.state.revision)
      .catch((error: unknown) => {
        assert(error instanceof Error);
        return error;
      });
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain("stale base revision");
    expect(installed).toBe(3);
    expect(copied.offsetText).toBe("bc");
  } finally {
    await controller.dispose();
  }
  expect(
    requiredFixtureValue(
      signals.at(-1),
      "selection capture preserves the installed host projection and rejects stale requests requires signals.at(-1)",
    ).aborted,
  ).toBe(true);
});

test("clipboard publication captures once, permits later typing and preserves writer failures", async () => {
  const started = deferred<undefined>(),
    release = deferred<undefined>();
  const controller = new RichEditingController(
    () => false,
    () => fixturePromise(() => () => {}),
  );
  try {
    const initial = await controller.open("abcd");
    const selected = await controller.apply({
      session: controller.session,
      baseRevision: initial.state.revision,
      command: { type: "select", selection: { anchor: 1, focus: 3 } },
    });
    let copied = "";
    const copy = controller.copySelection(selected.state.revision, async (fragment) => {
      copied = fragment.offsetText;
      started.resolve(undefined);
      await release.promise;
    });
    await started.promise;
    const typed = await controller.input({ type: "insert-text", text: "X" });
    expect(typed.state.text).toBe("aXd");
    expect(copied).toBe("bc");
    release.resolve(undefined);
    await copy;
    const failure = { kind: "clipboard write failed" };
    expect(
      await controller
        .copySelection(typed.state.revision, () => {
          return fixturePromise(() => {
            // Preserve the deliberate non-Error sentinel identity asserted by this failure oracle.
            // oxlint-disable-next-line typescript/only-throw-error
            throw failure;
          });
        })
        .catch((error: unknown) => error),
    ).toBe(failure);
    expect((await controller.input({ type: "insert-text", text: "Y" })).state.text).toBe("aXYd");
  } finally {
    release.resolve(undefined);
    await controller.dispose();
  }
});
test("clipboard teardown aborts publication and awaits the exact host operation", async () => {
  const started = deferred<undefined>(),
    release = deferred<undefined>();
  const controller = new RichEditingController(
    () => false,
    () => fixturePromise(() => () => {}),
  );
  const initial = await controller.open("abc");
  let signal!: AbortSignal;
  const copy = controller.copySelection(initial.state.revision, async (_, lifetime) => {
    signal = lifetime;
    started.resolve(undefined);
    await release.promise;
  });
  const result = copy.catch((error: unknown) => error);
  await started.promise;
  let retired = false;
  const disposal = controller.dispose();
  void disposal.then(() => {
    retired = true;
  });
  expect(controller.dispose()).toBe(disposal);
  expect(signal.aborted).toBe(true);
  await Promise.resolve();
  expect(retired).toBe(false);
  release.resolve(undefined);
  expect(await result).toBe(signal.reason);
  await disposal;
  expect(retired).toBe(true);
  let called = false;
  expect(
    await controller
      .copySelection(initial.state.revision, () => {
        return fixturePromise(() => {
          called = true;
        });
      })
      .catch((error: unknown) => error),
  ).toBe(signal.reason);
  expect(called).toBe(false);
});

test("copy publication remains ordered across a failed intervening capture", async () => {
  const started = deferred<undefined>(),
    release = deferred<undefined>();
  const controller = new RichEditingController(
    () => false,
    () => fixturePromise(() => () => {}),
  );
  const writes: string[] = [];
  try {
    const initial = await controller.open("abc");
    const first = controller.copySelection(initial.state.revision, async () => {
      started.resolve(undefined);
      await release.promise;
      writes.push("first");
    });
    await started.promise;
    const changed = await controller.input({ type: "insert-text", text: "X" });
    const stale = controller
      .copySelection(initial.state.revision, () => {
        return fixturePromise(() => {
          writes.push("stale");
        });
      })
      .catch((error: unknown) => error);
    const last = controller.copySelection(changed.state.revision, () => {
      return fixturePromise(() => {
        writes.push("last");
      });
    });
    await controller.flush();
    expect(writes).toEqual([]);
    release.resolve(undefined);
    await first;
    expect((await stale).message).toContain("stale base revision");
    await last;
    expect(writes).toEqual(["first", "last"]);
  } finally {
    release.resolve(undefined);
    await controller.dispose();
  }
});

test("cut publishes before deleting and creates one exact undo entry", async () => {
  const controller = new RichEditingController(
    () => false,
    () => fixturePromise(() => () => {}),
  );
  try {
    const initial = await controller.open("<P><B>abcd</B></P>");
    const selected = await controller.apply({
      session: controller.session,
      baseRevision: initial.state.revision,
      command: { type: "select", selection: { anchor: 1, focus: 3 } },
    });
    const failure = { kind: "write rejected" };
    expect(
      await controller
        .cutSelection(
          selected.state.revision,
          () => {
            return fixturePromise(() => {
              // Preserve the deliberate non-Error sentinel identity asserted by this failure oracle.
              // oxlint-disable-next-line typescript/only-throw-error
              throw failure;
            });
          },
          () => true,
        )
        .catch((error: unknown) => error),
    ).toBe(failure);
    expect(
      requiredFixtureValue(
        controller.committed,
        "cut publishes before deleting and creates one exact undo entry requires controller.committed",
      ).current.source,
    ).toBe(initial.current.source);
    let copied = "";
    await controller.cutSelection(
      selected.state.revision,
      (fragment) => {
        return fixturePromise(() => {
          expect(
            requiredFixtureValue(
              controller.committed,
              "cut publishes before deleting and creates one exact undo entry requires controller.committed",
            ).current.source,
          ).toBe(initial.current.source);
          copied = fragment.offsetText;
        });
      },
      () => true,
    );
    expect(copied).toBe("bc");
    expect(
      requiredFixtureValue(
        controller.committed,
        "cut publishes before deleting and creates one exact undo entry requires controller.committed",
      ).state.text,
    ).toBe("ad\n");
    expect(
      requiredFixtureValue(
        controller.committed,
        "cut publishes before deleting and creates one exact undo entry requires controller.committed",
      ).undo,
    ).toEqual(["Cut"]);
    expect((await controller.input({ type: "undo" })).current.source).toBe(initial.current.source);
  } finally {
    await controller.dispose();
  }
});
test("cut cannot delete newer input or a selection that became read-only during publication", async () => {
  for (const change of ["typing", "readonly"] as const) {
    const started = deferred<undefined>(),
      release = deferred<undefined>();
    const controller = new RichEditingController(
      () => false,
      () => fixturePromise(() => () => {}),
    );
    let editable = true;
    try {
      const initial = await controller.open("abcd");
      const selected = await controller.apply({
        session: controller.session,
        baseRevision: initial.state.revision,
        command: { type: "select", selection: { anchor: 1, focus: 3 } },
      });
      const cut = controller
        .cutSelection(
          selected.state.revision,
          async () => {
            started.resolve(undefined);
            await release.promise;
          },
          () => editable,
        )
        .catch((error: unknown) => {
          assert(error instanceof Error);
          return error;
        });
      await started.promise;
      if (change === "typing") await controller.input({ type: "insert-text", text: "X" });
      else editable = false;
      release.resolve(undefined);
      expect((await cut)?.message).toContain(
        change === "typing" ? "stale base revision" : "read only",
      );
      expect(
        requiredFixtureValue(
          controller.committed,
          "cut cannot delete newer input or a selection that became read-only during publication requires controller.committed",
        ).state.text,
      ).toBe(change === "typing" ? "aXd" : "abcd");
      expect(
        requiredFixtureValue(
          controller.committed,
          "cut cannot delete newer input or a selection that became read-only during publication requires controller.committed",
        ).undo,
      ).toEqual(change === "typing" ? ["Typing"] : []);
    } finally {
      release.resolve(undefined);
      await controller.dispose();
    }
  }
});
test("cut at a collapsed caret neither writes clipboard data nor deletes a character", async () => {
  const controller = new RichEditingController(
    () => false,
    () => fixturePromise(() => () => {}),
  );
  try {
    const initial = await controller.open("abc");
    let wrote = false;
    await controller.cutSelection(
      initial.state.revision,
      () => {
        return fixturePromise(() => {
          wrote = true;
        });
      },
      () => true,
    );
    expect(wrote).toBe(false);
    expect(
      requiredFixtureValue(
        controller.committed,
        "cut at a collapsed caret neither writes clipboard data nor deletes a character requires controller.committed",
      ).state.text,
    ).toBe("abc");
    expect(
      requiredFixtureValue(
        controller.committed,
        "cut at a collapsed caret neither writes clipboard data nor deletes a character requires controller.committed",
      ).undo,
    ).toEqual([]);
  } finally {
    await controller.dispose();
  }
});

test("paste checkpoints await accepted reads, preserve later input boundaries and undo source", async () => {
  const started = deferred<undefined>(),
    release = deferred<undefined>();
  const controller = new RichEditingController(
    () => false,
    () => fixturePromise(() => () => {}),
  );
  try {
    const initial = await controller.open("<P>abcd</P>");
    const selected = await controller.apply({
      session: controller.session,
      baseRevision: initial.state.revision,
      command: { type: "select", selection: { anchor: 1, focus: 3 } },
    });
    const paste = controller.pasteSelection(
      selected.state.revision,
      async () => {
        started.resolve(undefined);
        await release.promise;
        return { type: "paste-text", text: "X\r\nY" };
      },
      () => true,
    );
    await started.promise;
    let settled = false;
    const checkpoint = controller.flush();
    void checkpoint.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    release.resolve(undefined);
    await paste;
    const pasted = await checkpoint;
    expect(pasted.current.html).toBe("<p>aX<br>Yd</p>");
    expect(pasted.undo).toEqual(["Paste"]);
    await controller.input({ type: "insert-text", text: "Z" });
    expect((await checkpoint).current.html).toBe(pasted.current.html);
    await controller.input({ type: "undo" });
    expect((await controller.input({ type: "undo" })).current.source).toBe(initial.current.source);
  } finally {
    release.resolve(undefined);
    await controller.dispose();
  }
});
test("paste preserves reader failure identity and ignores empty data", async () => {
  const controller = new RichEditingController(
    () => false,
    () => fixturePromise(() => () => {}),
  );
  try {
    const initial = await controller.open("abc");
    const selected = await controller.apply({
      session: controller.session,
      baseRevision: initial.state.revision,
      command: { type: "select", selection: { anchor: 0, focus: 3 } },
    });
    const failure = { kind: "clipboard denied" };
    expect(
      await controller
        .pasteSelection(
          selected.state.revision,
          () => {
            return fixturePromise(() => {
              // Preserve the deliberate non-Error sentinel identity asserted by this failure oracle.
              // oxlint-disable-next-line typescript/only-throw-error
              throw failure;
            });
          },
          () => true,
        )
        .catch((error: unknown) => error),
    ).toBe(failure);
    await controller.pasteSelection(
      selected.state.revision,
      () => fixturePromise(() => ({ type: "paste-text", text: "" })),
      () => true,
    );
    expect(
      requiredFixtureValue(
        controller.committed,
        "paste preserves reader failure identity and ignores empty data requires controller.committed",
      ).current.source,
    ).toBe("abc");
    expect(
      requiredFixtureValue(
        controller.committed,
        "paste preserves reader failure identity and ignores empty data requires controller.committed",
      ).undo,
    ).toEqual([]);
  } finally {
    await controller.dispose();
  }
});
test("paste rejects intervening input and targets an exact empty table cell", async () => {
  const started = deferred<undefined>(),
    release = deferred<undefined>();
  const controller = new RichEditingController(
    () => false,
    () => fixturePromise(() => () => {}),
  );
  try {
    const initial = await controller.open("<table><tr><td></td><td></td></tr></table>");
    const point = { path: [0, 0, 0, 1], offset: 0 };
    const selected = await controller.apply({
      session: controller.session,
      baseRevision: initial.state.revision,
      command: { type: "select-tree", selection: { anchor: point, focus: point } },
    });
    await controller.pasteSelection(
      selected.state.revision,
      () => fixturePromise(() => ({ type: "html", html: "<b>X</b><script>bad()</script>" })),
      () => true,
    );
    expect(
      requiredFixtureValue(
        controller.committed,
        "paste rejects intervening input and targets an exact empty table cell requires controller.committed",
      ).current.html,
    ).toBe("<table><tbody><tr><td></td><td><b>X</b></td></tr></tbody></table>");
    const pending = controller
      .pasteSelection(
        requiredFixtureValue(
          controller.committed,
          "paste rejects intervening input and targets an exact empty table cell requires controller.committed",
        ).state.revision,
        async () => {
          started.resolve(undefined);
          await release.promise;
          return { type: "text", text: "late" };
        },
        () => true,
      )
      .catch((error: unknown) => {
        assert(error instanceof Error);
        return error;
      });
    await started.promise;
    const changed = await controller.input({ type: "insert-text", text: "Y" });
    release.resolve(undefined);
    const failure = await pending;
    expect((failure as Error).message).toContain("stale base revision");
    expect(
      requiredFixtureValue(
        controller.committed,
        "paste rejects intervening input and targets an exact empty table cell requires controller.committed",
      ).current.html,
    ).toBe(changed.current.html);
  } finally {
    release.resolve(undefined);
    await controller.dispose();
  }
});
test("save checkpoint includes an accepted cut awaiting publication", async () => {
  const started = deferred<undefined>(),
    release = deferred<undefined>();
  const controller = new RichEditingController(
    () => false,
    () => fixturePromise(() => () => {}),
  );
  try {
    const initial = await controller.open("abc");
    const selected = await controller.apply({
      session: controller.session,
      baseRevision: initial.state.revision,
      command: { type: "select", selection: { anchor: 0, focus: 2 } },
    });
    const cut = controller.cutSelection(
      selected.state.revision,
      async () => {
        started.resolve(undefined);
        await release.promise;
      },
      () => true,
    );
    await started.promise;
    const checkpoint = controller.flush();
    release.resolve(undefined);
    await cut;
    expect((await checkpoint).current.source).toBe("c");
    expect((await checkpoint).undo).toEqual(["Cut"]);
  } finally {
    release.resolve(undefined);
    await controller.dispose();
  }
});

test("sanitized-empty paste preserves selection, source and redo", async () => {
  const controller = new RichEditingController(
    () => false,
    () => fixturePromise(() => () => {}),
  );
  try {
    const initial = await controller.open("<P>abc</P>");
    await controller.input({ type: "insert-text", text: "X" });
    const undone = await controller.input({ type: "undo" });
    const selected = await controller.apply({
      session: controller.session,
      baseRevision: undone.state.revision,
      command: { type: "select", selection: { anchor: 0, focus: 3 } },
    });
    await controller.pasteSelection(
      selected.state.revision,
      () => fixturePromise(() => ({ type: "html", html: "<script>bad()</script>" })),
      () => true,
    );
    const unchanged = requiredFixtureValue(
      controller.committed,
      "sanitized-empty paste preserves selection, source and redo requires controller.committed",
    );
    expect(unchanged.current.source).toBe(initial.current.source);
    expect(unchanged.state.selection).toEqual(selected.state.selection);
    expect(unchanged.undo).toEqual(selected.undo);
    expect(unchanged.redo).toEqual(selected.redo);
    await controller.pasteSelection(
      unchanged.state.revision,
      () => fixturePromise(() => ({ type: "html", html: "<script>bad()</script><b>safe</b>" })),
      () => true,
    );
    expect(
      requiredFixtureValue(
        controller.committed,
        "sanitized-empty paste preserves selection, source and redo requires controller.committed",
      ).current.html,
    ).toBe("<p><b>safe</b></p>");
    expect(
      requiredFixtureValue(
        controller.committed,
        "sanitized-empty paste preserves selection, source and redo requires controller.committed",
      ).undo,
    ).toEqual(["Paste"]);
    expect((await controller.input({ type: "undo" })).current.source).toBe(initial.current.source);
  } finally {
    await controller.dispose();
  }
});

test("immediate copy and cut capture queued selection instead of the last painted revision", async () => {
  for (const cut of [false, true]) {
    const controller = new RichEditingController(
      () => false,
      () => fixturePromise(() => () => {}),
    );
    try {
      const initial = await controller.open("abcd");
      const selection = controller.apply({
        session: controller.session,
        baseRevision: initial.state.revision,
        command: { type: "select", selection: { anchor: 1, focus: 3 } },
      });
      let copied = "";
      const write = (fragment: { offsetText: string }) => {
        return fixturePromise(() => {
          copied = fragment.offsetText;
        });
      };
      const transfer = cut ? controller.cutInput(write, () => true) : controller.copyInput(write);
      await selection;
      await transfer;
      expect(copied).toBe("bc");
      expect(
        requiredFixtureValue(
          controller.presented,
          "immediate copy and cut capture queued selection instead of the last painted revision requires controller.presented",
        ).state.text,
      ).toBe(cut ? "ad" : "abcd");
      expect(
        requiredFixtureValue(
          controller.presented,
          "immediate copy and cut capture queued selection instead of the last painted revision requires controller.presented",
        ).undo,
      ).toEqual(cut ? ["Cut"] : []);
    } finally {
      await controller.dispose();
    }
  }
});

test("immediate cut preserves newer input while publication is pending", async () => {
  const started = deferred<undefined>(),
    release = deferred<undefined>();
  const controller = new RichEditingController(
    () => false,
    () => fixturePromise(() => () => {}),
  );
  try {
    const initial = await controller.open("abcd");
    const selection = controller.apply({
      session: controller.session,
      baseRevision: initial.state.revision,
      command: { type: "select", selection: { anchor: 1, focus: 3 } },
    });
    const cut = controller
      .cutInput(
        async (fragment) => {
          expect(fragment.offsetText).toBe("bc");
          started.resolve(undefined);
          await release.promise;
        },
        () => true,
      )
      .catch((error: unknown) => {
        assert(error instanceof Error);
        return error;
      });
    await selection;
    await started.promise;
    await controller.input({ type: "insert-text", text: "X" });
    release.resolve(undefined);
    expect((await cut)?.message).toContain("stale base revision");
    expect(
      requiredFixtureValue(
        controller.presented,
        "immediate cut preserves newer input while publication is pending requires controller.presented",
      ).state.text,
    ).toBe("aXd");
    expect(
      requiredFixtureValue(
        controller.presented,
        "immediate cut preserves newer input while publication is pending requires controller.presented",
      ).undo,
    ).toEqual(["Typing"]);
  } finally {
    release.resolve(undefined);
    await controller.dispose();
  }
});

test("rich history step identities survive undo and redo but not a replacement branch", async () => {
  const controller = new RichEditingController(
    () => false,
    () => fixturePromise(() => () => {}),
  );
  try {
    await controller.open("original");
    const first = await controller.input({ type: "insert-text", text: "a" });
    const second = await controller.input({ type: "break", kind: "paragraph" });
    const ids = second.history.undo.map((step) => step.id);
    expect(ids.length).toBe(2);
    expect(new Set(ids).size).toBe(2);
    const undone = await controller.input({ type: "undo" });
    expect(undone.history.undo).toEqual(first.history.undo);
    expect(undone.history.redo[0]).toEqual(second.history.undo[1]);
    const redone = await controller.input({ type: "redo" });
    expect(redone.history).toEqual(second.history);
    await controller.input({ type: "undo" });
    const branch = await controller.input({ type: "insert-text", text: "c" });
    expect(branch.history.undo[0]).toEqual(first.history.undo[0]);
    expect(ids).not.toContain(branch.history.undo[1].id);
    expect(branch.history.redo).toEqual([]);
  } finally {
    await controller.dispose();
  }
});

test("object replacement is sanitized, atomic and exactly undoable", async () => {
  const controller = new RichEditingController(
    () => false,
    () => fixturePromise(() => () => {}),
  );
  const source = '<P>a<svg class="fancytext"><text>Old</text></svg>b</P>';
  try {
    await controller.open(source);
    const replace = (html: string, from = 1, to = 2) =>
      controller.apply({
        session: controller.session,
        baseRevision: requiredFixtureValue(
          controller.presented,
          "object replacement is sanitized, atomic and exactly undoable requires controller.presented",
        ).state.revision,
        command: { type: "replace-embed", range: { from, to }, html },
      });
    const replaced = await replace(
      '<svg class="fancytext" onclick="bad()"><text>New</text></svg><p>ignored</p>',
    );
    expect(replaced.current.html).toBe('<p>a<svg class="fancytext"><text>New</text></svg>b</p>');
    expect(replaced.undo).toEqual(["Replace object"]);
    expect(replaced.state.text).toBe("a\ufffcb\n");
    expect((await controller.input({ type: "undo" })).current.source).toBe(source);
    expect((await replace("<script>bad()</script>")).current.source).toBe(source);
    expect(
      requiredFixtureValue(
        controller.presented,
        "object replacement is sanitized, atomic and exactly undoable requires controller.presented",
      ).redo,
    ).toEqual(["Replace object"]);
    expect(
      (
        await replace("<p>not an object</p>").then(
          () => null,
          (error: unknown) => {
            assert(error instanceof Error);
            return error;
          },
        )
      )?.message,
    ).toContain("not an admitted object");
    expect(
      (
        await replace('<svg class="fancytext"></svg>', 0, 2).then(
          () => null,
          (error: unknown) => {
            assert(error instanceof Error);
            return error;
          },
        )
      )?.message,
    ).toContain("exact object span");
    expect(
      requiredFixtureValue(
        controller.presented,
        "object replacement is sanitized, atomic and exactly undoable requires controller.presented",
      ).current.source,
    ).toBe(source);
  } finally {
    await controller.dispose();
  }
});

test("object wrap is one undo step and preserves unrelated declarations", async () => {
  const controller = new RichEditingController(
    () => false,
    () => fixturePromise(() => () => {}),
  );
  const source =
    '<P>a<svg class="fancytext" style="color:red; margin-left:99px!important"><text>Art</text></svg>b</P>';
  try {
    await controller.open(source);
    const layout = (value: "left" | "right" | "inline") =>
      controller.apply({
        session: controller.session,
        baseRevision: requiredFixtureValue(
          controller.presented,
          "object wrap is one undo step and preserves unrelated declarations requires controller.presented",
        ).state.revision,
        command: { type: "set-embed-layout", range: { from: 1, to: 2 }, layout: value },
      });
    const left = await layout("left");
    expect(left.current.html).toContain('style="color:red;float:left;margin:0 12px 8px 0"');
    expect(left.undo).toEqual(["Wrap object"]);
    expect((await layout("left")).state.revision).toBe(left.state.revision);
    expect((await layout("inline")).current.html).toContain('style="color:red"');
    await controller.input({ type: "undo" });
    expect((await controller.input({ type: "undo" })).current.source).toBe(source);
    const right = await layout("right");
    expect(right.current.html).toContain("float:right;margin:0 0 8px 12px");
  } finally {
    await controller.dispose();
  }
});

test("back-to-back text selections both land; a selection in changed text is refused", async () => {
  const controller = new RichEditingController(
    () => false,
    () => fixturePromise(() => () => {}),
  );
  try {
    const opened = await controller.open("<p>Find the fox, the other fox.</p>");
    const text = opened.state.text;
    // Find selects a match per keystroke, each from the same presented text,
    // before the previous selection is presented.
    const first = controller.selectText(text, { anchor: 9, focus: 12 });
    const second = controller.selectText(text, { anchor: 24, focus: 27 });
    await first;
    const last = await second;
    expect(last.state.selection).toEqual({ anchor: 24, focus: 27 });
    await controller.input({ type: "insert-text", text: "x" });
    expect(controller.selectText(text, { anchor: 0, focus: 1 })).rejects.toThrow(
      "text that has changed",
    );
    await Promise.resolve();
  } finally {
    await controller.dispose();
  }
});
