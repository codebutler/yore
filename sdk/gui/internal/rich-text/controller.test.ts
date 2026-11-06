import { expect, test } from "bun:test";
import { RichEditingController } from "./controller.ts";
import { RichEditingWorker } from "./worker-client.ts";
import { parseRichHtml } from "../../../platform/renderer/rich-text-html.ts";
import { wordProcessorPolicy } from "../../../platform/renderer/rich-text-policy.ts";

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
    async (value) => () => {
      installed.push(value.root.childNodes[0]?.tagName ?? "empty");
    },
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
  const entered = deferred<void>(),
    release = deferred<void>();
  const revisions: number[] = [];
  const signals: AbortSignal[] = [];
  let hold = false;
  const controller = new RichEditingController(
    () => false,
    async (value, signal) => {
      signals.push(signal);
      if (hold) {
        hold = false;
        entered.resolve();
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
    release.resolve();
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
    release.resolve();
    await controller.dispose();
  }
});

test("failed host refresh preserves exact failure and blocks later editing", async () => {
  const failure = { resize: "shape failed" };
  let fail = false;
  const controller = new RichEditingController(
    () => false,
    async () => {
      if (fail) throw failure;
      return () => {};
    },
  );
  try {
    const before = await controller.open("<P>original</P>");
    fail = true;
    await expect(controller.refreshPresentation()).rejects.toBe(failure);
    await expect(controller.input({ type: "insert-text", text: "late" })).rejects.toBe(failure);
    expect(controller.committed).toBe(before);
  } finally {
    await controller.dispose();
  }
});

test("retirement cancels refresh and waits for its late geometry without committing", async () => {
  const entered = deferred<void>(),
    release = deferred<void>();
  let hold = false,
    commits = 0;
  let geometrySignal: AbortSignal | undefined;
  const controller = new RichEditingController(
    () => false,
    async (_value, signal) => {
      if (hold) {
        geometrySignal = signal;
        entered.resolve();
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
  release.resolve();
  await expect(refresh).rejects.toBe(geometrySignal!.reason);
  await disposal;
  expect(commits).toBe(1);
});

test("flush waits accepted edits and their host commit; later input is a separate checkpoint", async () => {
  const preparing = deferred<void>(),
    release = deferred<void>();
  const installed: number[] = [],
    signals: AbortSignal[] = [];
  const controller = new RichEditingController(
    () => false,
    async (value, signal) => {
      signals.push(signal);
      if (value.revision === 1) {
        preparing.resolve();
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
    expect(checkpoint).toBe(first);
    const second = controller.input({ type: "insert-text", text: "b" });
    await preparing.promise;
    expect(controller.committed!.current.html).toBe("<p>ax</p>");
    expect(controller.presented!.current.source).toBe("<P>x</P>");
    expect(installed).toEqual([0]);
    expect(signals[0].aborted).toBe(false);
    release.resolve();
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
      throw failure;
    },
    async () => () => {},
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
    expect(await failed.catch((error) => error)).toBe(failure);
    expect(await controller.flush().catch((error) => error)).toBe(failure);
    expect(controller.presented).toBe(initial);
    expect((await controller.input({ type: "insert-text", text: "X" })).current.html).toBe("Xabc");
  } finally {
    await controller.dispose();
  }
});

test("projection failure preserves committed bytes and stops subsequent admission without fake rollback", async () => {
  const failure = { kind: "host projection failed" };
  const controller = new RichEditingController(
    () => false,
    async (value) => {
      if (value.revision) throw failure;
      return () => {};
    },
  );
  try {
    await controller.open("abc");
    const first = controller.input({ type: "insert-text", text: "X" });
    const queued = controller.input({ type: "insert-text", text: "Y" });
    expect(await first.catch((error) => error)).toBe(failure);
    expect(await queued.catch((error) => error)).toBe(failure);
    expect(await controller.flush().catch((error) => error)).toBe(failure);
    expect(controller.committed!.current.source).toBe("Xabc");
    expect(controller.presented!.current.source).toBe("abc");
  } finally {
    await controller.dispose();
  }
});

test("dispose cancels preparation, prevents late installation and awaits exact worker retirement", async () => {
  const started = deferred<void>(),
    release = deferred<void>(),
    retired = deferred<void>();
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
      started.resolve();
      await release.promise;
      return () => {
        commits++;
      };
    },
    worker,
  );
  const opened = controller.open("pending").catch((error) => error);
  await started.promise;
  const disposal = controller.dispose();
  expect(controller.dispose()).toBe(disposal);
  expect(signal.aborted).toBe(true);
  let done = false;
  void disposal.then(() => {
    done = true;
  });
  release.resolve();
  expect(await opened).toBe(signal.reason);
  expect(commits).toBe(0);
  expect(done).toBe(false);
  // Consumer cancellation precedes thread exit. Await the real worker's
  // cached disposal barrier; the controller must still own the extra retirement.
  await originalDispose();
  expect(stopped).toBe(true);
  expect(done).toBe(false);
  retired.resolve();
  await disposal;
  expect(done).toBe(true);
  expect(
    await controller.input({ type: "insert-text", text: "late" }).catch((error) => error),
  ).toBe(signal.reason);
});

test("retirement failure is reported only after pending host preparation settles", async () => {
  const entered = deferred<void>(),
    release = deferred<void>();
  const failure = { kind: "termination failed" };
  const worker = new RichEditingWorker(() => false);
  const originalDispose = worker.dispose.bind(worker);
  worker.dispose = async () => {
    await originalDispose();
    throw failure;
  };
  const controller = new RichEditingController(
    () => false,
    async () => {
      entered.resolve();
      await release.promise;
      return () => {};
    },
    worker,
  );
  const open = controller.open("abc").catch((error) => error);
  await entered.promise;
  let finished = false;
  const disposed = controller.dispose().catch((error) => {
    finished = true;
    return error;
  });
  // Allow termination to settle; host preparation is still an owned obligation.
  await originalDispose();
  await Promise.resolve();
  expect(finished).toBe(false);
  release.resolve();
  expect((await open).name).toBe("AbortError");
  expect(await disposed).toBe(failure);
});

test("close triggered synchronously by host installation cannot publish a presented snapshot", async () => {
  let retirement!: Promise<void>;
  const controller = new RichEditingController(
    () => false,
    async () => () => {
      retirement = controller.dispose();
    },
  );
  const error = await controller.open("abc").catch((error) => error);
  expect(error.name).toBe("AbortError");
  expect(controller.presented).toBeNull();
  expect(controller.committed!.current.source).toBe("abc");
  await retirement;
});

test("selection capture preserves the installed host projection and rejects stale requests", async () => {
  const signals: AbortSignal[] = [];
  let installed = 0;
  const controller = new RichEditingController(
    () => false,
    async (_, signal) => {
      signals.push(signal);
      return () => {
        installed++;
      };
    },
  );
  try {
    const opened = await controller.open("<b>abcd</b>");
    const selected = await controller.apply({
      session: controller.session,
      baseRevision: opened.state.revision,
      command: { type: "select", selection: { anchor: 1, focus: 3 } },
    });
    const signal = signals.at(-1)!;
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
      .catch((error: Error) => error);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain("stale base revision");
    expect(installed).toBe(3);
    expect(copied.offsetText).toBe("bc");
  } finally {
    await controller.dispose();
  }
  expect(signals.at(-1)!.aborted).toBe(true);
});

test("clipboard publication captures once, permits later typing and preserves writer failures", async () => {
  const started = deferred<void>(),
    release = deferred<void>();
  const controller = new RichEditingController(
    () => false,
    async () => () => {},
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
      started.resolve();
      await release.promise;
    });
    await started.promise;
    const typed = await controller.input({ type: "insert-text", text: "X" });
    expect(typed.state.text).toBe("aXd");
    expect(copied).toBe("bc");
    release.resolve();
    await copy;
    const failure = { kind: "clipboard write failed" };
    expect(
      await controller
        .copySelection(typed.state.revision, async () => {
          throw failure;
        })
        .catch((error) => error),
    ).toBe(failure);
    expect((await controller.input({ type: "insert-text", text: "Y" })).state.text).toBe("aXYd");
  } finally {
    release.resolve();
    await controller.dispose();
  }
});
test("clipboard teardown aborts publication and awaits the exact host operation", async () => {
  const started = deferred<void>(),
    release = deferred<void>();
  const controller = new RichEditingController(
    () => false,
    async () => () => {},
  );
  const initial = await controller.open("abc");
  let signal!: AbortSignal;
  const copy = controller.copySelection(initial.state.revision, async (_, lifetime) => {
    signal = lifetime;
    started.resolve();
    await release.promise;
  });
  const result = copy.catch((error) => error);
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
  release.resolve();
  expect(await result).toBe(signal.reason);
  await disposal;
  expect(retired).toBe(true);
  let called = false;
  expect(
    await controller
      .copySelection(initial.state.revision, async () => {
        called = true;
      })
      .catch((error) => error),
  ).toBe(signal.reason);
  expect(called).toBe(false);
});

test("copy publication remains ordered across a failed intervening capture", async () => {
  const started = deferred<void>(),
    release = deferred<void>();
  const controller = new RichEditingController(
    () => false,
    async () => () => {},
  );
  const writes: string[] = [];
  try {
    const initial = await controller.open("abc");
    const first = controller.copySelection(initial.state.revision, async () => {
      started.resolve();
      await release.promise;
      writes.push("first");
    });
    await started.promise;
    const changed = await controller.input({ type: "insert-text", text: "X" });
    const stale = controller
      .copySelection(initial.state.revision, async () => {
        writes.push("stale");
      })
      .catch((error) => error);
    const last = controller.copySelection(changed.state.revision, async () => {
      writes.push("last");
    });
    await controller.flush();
    expect(writes).toEqual([]);
    release.resolve();
    await first;
    expect((await stale).message).toContain("stale base revision");
    await last;
    expect(writes).toEqual(["first", "last"]);
  } finally {
    release.resolve();
    await controller.dispose();
  }
});

test("cut publishes before deleting and creates one exact undo entry", async () => {
  const controller = new RichEditingController(
    () => false,
    async () => () => {},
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
          async () => {
            throw failure;
          },
          () => true,
        )
        .catch((error) => error),
    ).toBe(failure);
    expect(controller.committed!.current.source).toBe(initial.current.source);
    let copied = "";
    await controller.cutSelection(
      selected.state.revision,
      async (fragment) => {
        expect(controller.committed!.current.source).toBe(initial.current.source);
        copied = fragment.offsetText;
      },
      () => true,
    );
    expect(copied).toBe("bc");
    expect(controller.committed!.state.text).toBe("ad\n");
    expect(controller.committed!.undo).toEqual(["Cut"]);
    expect((await controller.input({ type: "undo" })).current.source).toBe(initial.current.source);
  } finally {
    await controller.dispose();
  }
});
test("cut cannot delete newer input or a selection that became read-only during publication", async () => {
  for (const change of ["typing", "readonly"] as const) {
    const started = deferred<void>(),
      release = deferred<void>();
    const controller = new RichEditingController(
      () => false,
      async () => () => {},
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
            started.resolve();
            await release.promise;
          },
          () => editable,
        )
        .catch((error: Error) => error);
      await started.promise;
      if (change === "typing") await controller.input({ type: "insert-text", text: "X" });
      else editable = false;
      release.resolve();
      expect((await cut)?.message).toContain(
        change === "typing" ? "stale base revision" : "read only",
      );
      expect(controller.committed!.state.text).toBe(change === "typing" ? "aXd" : "abcd");
      expect(controller.committed!.undo).toEqual(change === "typing" ? ["Typing"] : []);
    } finally {
      release.resolve();
      await controller.dispose();
    }
  }
});
test("cut at a collapsed caret neither writes clipboard data nor deletes a character", async () => {
  const controller = new RichEditingController(
    () => false,
    async () => () => {},
  );
  try {
    const initial = await controller.open("abc");
    let wrote = false;
    await controller.cutSelection(
      initial.state.revision,
      async () => {
        wrote = true;
      },
      () => true,
    );
    expect(wrote).toBe(false);
    expect(controller.committed!.state.text).toBe("abc");
    expect(controller.committed!.undo).toEqual([]);
  } finally {
    await controller.dispose();
  }
});

test("paste checkpoints await accepted reads, preserve later input boundaries and undo source", async () => {
  const started = deferred<void>(),
    release = deferred<void>();
  const controller = new RichEditingController(
    () => false,
    async () => () => {},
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
        started.resolve();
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
    release.resolve();
    await paste;
    const pasted = await checkpoint;
    expect(pasted.current.html).toBe("<p>aX<br>Yd</p>");
    expect(pasted.undo).toEqual(["Paste"]);
    await controller.input({ type: "insert-text", text: "Z" });
    expect((await checkpoint).current.html).toBe(pasted.current.html);
    await controller.input({ type: "undo" });
    expect((await controller.input({ type: "undo" })).current.source).toBe(initial.current.source);
  } finally {
    release.resolve();
    await controller.dispose();
  }
});
test("paste preserves reader failure identity and ignores empty data", async () => {
  const controller = new RichEditingController(
    () => false,
    async () => () => {},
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
          async () => {
            throw failure;
          },
          () => true,
        )
        .catch((error) => error),
    ).toBe(failure);
    await controller.pasteSelection(
      selected.state.revision,
      async () => ({ type: "paste-text", text: "" }),
      () => true,
    );
    expect(controller.committed!.current.source).toBe("abc");
    expect(controller.committed!.undo).toEqual([]);
  } finally {
    await controller.dispose();
  }
});
test("paste rejects intervening input and targets an exact empty table cell", async () => {
  const started = deferred<void>(),
    release = deferred<void>();
  const controller = new RichEditingController(
    () => false,
    async () => () => {},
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
      async () => ({ type: "html", html: "<b>X</b><script>bad()</script>" }),
      () => true,
    );
    expect(controller.committed!.current.html).toBe(
      "<table><tbody><tr><td></td><td><b>X</b></td></tr></tbody></table>",
    );
    const pending = controller
      .pasteSelection(
        controller.committed!.state.revision,
        async () => {
          started.resolve();
          await release.promise;
          return { type: "text", text: "late" };
        },
        () => true,
      )
      .catch((error: Error) => error);
    await started.promise;
    const changed = await controller.input({ type: "insert-text", text: "Y" });
    release.resolve();
    const failure = await pending;
    expect((failure as Error).message).toContain("stale base revision");
    expect(controller.committed!.current.html).toBe(changed.current.html);
  } finally {
    release.resolve();
    await controller.dispose();
  }
});
test("save checkpoint includes an accepted cut awaiting publication", async () => {
  const started = deferred<void>(),
    release = deferred<void>();
  const controller = new RichEditingController(
    () => false,
    async () => () => {},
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
        started.resolve();
        await release.promise;
      },
      () => true,
    );
    await started.promise;
    const checkpoint = controller.flush();
    release.resolve();
    await cut;
    expect((await checkpoint).current.source).toBe("c");
    expect((await checkpoint).undo).toEqual(["Cut"]);
  } finally {
    release.resolve();
    await controller.dispose();
  }
});

test("sanitized-empty paste preserves selection, source and redo", async () => {
  const controller = new RichEditingController(
    () => false,
    async () => () => {},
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
      async () => ({ type: "html", html: "<script>bad()</script>" }),
      () => true,
    );
    const unchanged = controller.committed!;
    expect(unchanged.current.source).toBe(initial.current.source);
    expect(unchanged.state.selection).toEqual(selected.state.selection);
    expect(unchanged.undo).toEqual(selected.undo);
    expect(unchanged.redo).toEqual(selected.redo);
    await controller.pasteSelection(
      unchanged.state.revision,
      async () => ({ type: "html", html: "<script>bad()</script><b>safe</b>" }),
      () => true,
    );
    expect(controller.committed!.current.html).toBe("<p><b>safe</b></p>");
    expect(controller.committed!.undo).toEqual(["Paste"]);
    expect((await controller.input({ type: "undo" })).current.source).toBe(initial.current.source);
  } finally {
    await controller.dispose();
  }
});

test("immediate copy and cut capture queued selection instead of the last painted revision", async () => {
  for (const cut of [false, true]) {
    const controller = new RichEditingController(
      () => false,
      async () => () => {},
    );
    try {
      const initial = await controller.open("abcd");
      const selection = controller.apply({
        session: controller.session,
        baseRevision: initial.state.revision,
        command: { type: "select", selection: { anchor: 1, focus: 3 } },
      });
      let copied = "";
      const write = async (fragment: { offsetText: string }) => {
        copied = fragment.offsetText;
      };
      const transfer = cut ? controller.cutInput(write, () => true) : controller.copyInput(write);
      await selection;
      await transfer;
      expect(copied).toBe("bc");
      expect(controller.presented!.state.text).toBe(cut ? "ad" : "abcd");
      expect(controller.presented!.undo).toEqual(cut ? ["Cut"] : []);
    } finally {
      await controller.dispose();
    }
  }
});

test("immediate cut preserves newer input while publication is pending", async () => {
  const started = deferred<void>(),
    release = deferred<void>();
  const controller = new RichEditingController(
    () => false,
    async () => () => {},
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
          started.resolve();
          await release.promise;
        },
        () => true,
      )
      .catch((error: Error) => error);
    await selection;
    await started.promise;
    await controller.input({ type: "insert-text", text: "X" });
    release.resolve();
    expect((await cut)?.message).toContain("stale base revision");
    expect(controller.presented!.state.text).toBe("aXd");
    expect(controller.presented!.undo).toEqual(["Typing"]);
  } finally {
    release.resolve();
    await controller.dispose();
  }
});

test("rich history step identities survive undo and redo but not a replacement branch", async () => {
  const controller = new RichEditingController(
    () => false,
    async () => () => {},
  );
  try {
    await controller.open("original");
    const first = await controller.input({ type: "insert-text", text: "a" });
    const second = await controller.input({ type: "insert-text", text: "b" });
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
    async () => () => {},
  );
  const source = '<P>a<svg class="fancytext"><text>Old</text></svg>b</P>';
  try {
    await controller.open(source);
    const replace = (html: string, from = 1, to = 2) =>
      controller.apply({
        session: controller.session,
        baseRevision: controller.presented!.state.revision,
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
    expect(controller.presented!.redo).toEqual(["Replace object"]);
    expect(
      (
        await replace("<p>not an object</p>").then(
          () => null,
          (error: Error) => error,
        )
      )?.message,
    ).toContain("not an admitted object");
    expect(
      (
        await replace('<svg class="fancytext"></svg>', 0, 2).then(
          () => null,
          (error: Error) => error,
        )
      )?.message,
    ).toContain("exact object span");
    expect(controller.presented!.current.source).toBe(source);
  } finally {
    await controller.dispose();
  }
});

test("object wrap is one undo step and preserves unrelated declarations", async () => {
  const controller = new RichEditingController(
    () => false,
    async () => () => {},
  );
  const source =
    '<P>a<svg class="fancytext" style="color:red; margin-left:99px!important"><text>Art</text></svg>b</P>';
  try {
    await controller.open(source);
    const layout = (value: "left" | "right" | "inline") =>
      controller.apply({
        session: controller.session,
        baseRevision: controller.presented!.state.revision,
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
    async () => () => {},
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
    await expect(controller.selectText(text, { anchor: 0, focus: 1 })).rejects.toThrow(
      "text that has changed",
    );
  } finally {
    await controller.dispose();
  }
});
