import { requiredProperty } from "../../../std/testing/required.ts";
import { fixturePromise } from "../../../std/testing/promise.ts";
import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { TestWidgetNode } from "../test-widget-node.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { UiEnvironment } from "../../../platform/ui-environment.ts";
import { UiKeyboard } from "../../../platform/ui-keyboard.ts";
import { ManualUiScheduler } from "../../../platform/ui-scheduler.ts";
import { themePalette } from "../../../platform/theme-palette.ts";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { RichTextEditor } from "../widgets/rich-text-editor.ts";
function setup(renderer = new RecordingRenderer()) {
  const keyboard = new UiKeyboard(),
    scheduler = new ManualUiScheduler();
  const environment = new UiEnvironment(
    {
      geometry: { read: () => ({ width: 320, height: 240, scale: 1 }), subscribe: () => () => {} },
      preferences: {
        read: () => ({ palette: themePalette("light"), colorScheme: "light", reducedMotion: true }),
        subscribe: () => () => {},
      },
      keyboard,
      scheduler,
      assets: { read: () => fixturePromise(() => new Uint8Array()) },
      fonts: { ready: async () => {} },
      links: { open: () => {} },
    },
    (root, owner, options) => widgetKernel(root).mount(renderer, "rich-owner", owner, options),
    () => {
      keyboard.dispose();
      scheduler.dispose();
    },
  );
  const editor = new RichTextEditor("word-processor");
  const mount = environment.mount(editor);
  return { renderer, environment, editor, mount };
}

test("a renderer can attach and open rich editing during the initial mount", async () => {
  class InitialRichRenderer extends RecordingRenderer {
    fail = false;
    port!: ReturnType<NonNullable<Parameters<RecordingRenderer["mount"]>[3]["attachRichEditing"]>>;
    opening!: ReturnType<typeof this.port.open>;
    override mount(...args: Parameters<RecordingRenderer["mount"]>) {
      const tree = super.mount(...args);
      this.port = requiredProperty(
        args[3],
        "attachRichEditing",
        "a renderer can attach and open rich editing during the initial mount requires stable method attachRichEditing",
      ).attachRichEditing(args[0].id, () => fixturePromise(() => () => {}));
      this.opening = this.port.open("Hello");
      if (this.fail) {
        void this.opening.catch(() => {});
        throw new Error("renderer mount failed");
      }
      return tree;
    }
  }
  const renderer = new InitialRichRenderer();
  const { environment, editor, mount } = setup(renderer);
  try {
    expect((await renderer.opening).current.html).toBe("Hello");
    expect((await renderer.port.input({ type: "insert-text", text: "Hi " })).current.html).toBe(
      "Hi Hello",
    );
    mount.unmount();
    expect(renderer.port.flush()).rejects.toThrow("retired");
    await Promise.resolve();
    renderer.fail = true;
    expect(() => environment.mount(editor)).toThrow("renderer mount failed");
    expect(editor.lifecycle).toBe("detached");
    expect(renderer.port.flush()).rejects.toThrow("retired");
    await Promise.resolve();
    await environment.retirement.settled();
    renderer.fail = false;
    environment.mount(editor);
    expect((await renderer.opening).current.html).toBe("Hello");
  } finally {
    environment.dispose();
    await environment.retirement.settled();
  }
});

test("mounted rich ownership enforces shared editability and retires stale host ports", async () => {
  const { renderer, environment, editor, mount } = setup();
  try {
    const input = renderer.mounts[0].inputs;
    const port = requiredProperty(
      input,
      "attachRichEditing",
      "mounted rich ownership enforces shared editability and retires stale host ports requires stable method attachRichEditing",
    ).attachRichEditing(editor.id, () => fixturePromise(() => () => {}));
    expect(() =>
      requiredProperty(
        input,
        "attachRichEditing",
        "mounted rich ownership enforces shared editability and retires stale host ports requires stable method attachRichEditing",
      ).attachRichEditing(editor.id, () => fixturePromise(() => () => {})),
    ).toThrow("already attached");
    await port.open("abc");
    editor.setEditable(false);
    expect(
      String(await port.input({ type: "insert-text", text: "X" }).catch((error: unknown) => error)),
    ).toContain("read only");
    editor.setEditable(true);
    expect((await port.input({ type: "insert-text", text: "X" })).current.html).toBe("Xabc");
    mount.unmount();
    const retired = await port.flush().catch((error: unknown) => error);
    expect(String(retired)).toContain("retired");
    expect(
      await port.input({ type: "insert-text", text: "late" }).catch((error: unknown) => error),
    ).toBe(retired);
    environment.mount(editor);
    const replacement = requiredProperty(
      requiredFixtureValue(
        renderer.mounts.at(-1),
        "mounted rich ownership enforces shared editability and retires stale host ports requires renderer.mounts.at(-1)",
      ).inputs,
      "attachRichEditing",
      "mounted rich ownership enforces shared editability and retires stale host ports requires stable method attachRichEditing",
    ).attachRichEditing(editor.id, () => fixturePromise(() => () => {}));
    expect(replacement.session).not.toBe(port.session);
    expect((await replacement.open("replacement")).current.source).toBe("replacement");
    expect(await port.format("bold").catch((error: unknown) => error)).toBe(retired);
  } finally {
    environment.dispose();
    await environment.retirement.settled();
  }
});

test("unmount cancels prepared rich presentation and retirement awaits the host work", async () => {
  const { renderer, environment, editor, mount } = setup();
  let release!: () => void, entered!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const preparing = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let signal!: AbortSignal,
    commits = 0;
  const port = requiredProperty(
    renderer.mounts[0].inputs,
    "attachRichEditing",
    "unmount cancels prepared rich presentation and retirement awaits the host work requires stable method attachRichEditing",
  ).attachRichEditing(editor.id, async (_value, lifetime) => {
    signal = lifetime;
    entered();
    await held;
    return () => {
      commits++;
    };
  });
  const opening = port.open("original");
  const result = opening.catch((error: unknown) => error);
  try {
    await preparing;
    mount.unmount();
    expect(signal.aborted).toBe(true);
    let finished = false;
    const retirement = environment.retirement.settled().then(() => {
      finished = true;
    });
    await Promise.resolve();
    expect(finished).toBe(false);
    release();
    await result;
    await retirement;
    expect(commits).toBe(0);
    expect(finished).toBe(true);
  } finally {
    release();
    environment.dispose();
    await environment.retirement.settled();
  }
});

test("removing a rich child retires its owner before the root is unmounted", async () => {
  const { renderer, environment, editor, mount } = setup();
  mount.unmount();
  const root = new TestWidgetNode("box");
  root.append(editor);
  const parentMount = environment.mount(root);
  try {
    const port = requiredProperty(
      requiredFixtureValue(
        renderer.mounts.at(-1),
        "removing a rich child retires its owner before the root is unmounted requires renderer.mounts.at(-1)",
      ).inputs,
      "attachRichEditing",
      "removing a rich child retires its owner before the root is unmounted requires stable method attachRichEditing",
    ).attachRichEditing(editor.id, () => fixturePromise(() => () => {}));
    await port.open("child");
    expect(root.remove(editor)).toBe(true);
    expect(String(await port.flush().catch((error: unknown) => error))).toContain("retired");
    await environment.retirement.settled();
    expect(root.lifecycle).toBe("mounted");
    root.append(editor);
    parentMount.flush();
    const next = requiredProperty(
      requiredFixtureValue(
        renderer.mounts.at(-1),
        "removing a rich child retires its owner before the root is unmounted requires renderer.mounts.at(-1)",
      ).inputs,
      "attachRichEditing",
      "removing a rich child retires its owner before the root is unmounted requires stable method attachRichEditing",
    ).attachRichEditing(editor.id, () => fixturePromise(() => () => {}));
    expect(next.session).not.toBe(port.session);
    expect((await next.open("next")).current.source).toBe("next");
  } finally {
    environment.dispose();
    await environment.retirement.settled();
  }
});

test("mounted URL admission preserves the application policy failure identity", async () => {
  const { renderer, environment, editor } = setup();
  const failure = { kind: "application URL policy failed" };
  editor.onCustomLinkPolicy(() => {
    // Preserve the deliberate non-Error sentinel identity asserted by this failure oracle.
    // oxlint-disable-next-line typescript/only-throw-error
    throw failure;
  });
  try {
    const port = requiredProperty(
      renderer.mounts[0].inputs,
      "attachRichEditing",
      "mounted URL admission preserves the application policy failure identity requires stable method attachRichEditing",
    ).attachRichEditing(editor.id, () => fixturePromise(() => () => {}));
    const initial = await port.open("abc");
    const request = port.apply({
      session: port.session,
      baseRevision: initial.state.revision,
      command: {
        type: "replace",
        label: "Paste",
        range: { from: 0, to: 0 },
        content: { type: "html", html: '<a href="custom:item">x</a>' },
      },
    });
    expect(await request.catch((error: unknown) => error)).toBe(failure);
    expect((await port.input({ type: "insert-text", text: "X" })).current.html).toBe("Xabc");
  } finally {
    environment.dispose();
    await environment.retirement.settled();
  }
});

test("mounted clipboard cut rechecks editability after publication", async () => {
  const { renderer, environment, editor } = setup();
  let release!: () => void, entered!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const writing = new Promise<void>((resolve) => {
    entered = resolve;
  });
  try {
    const port = requiredProperty(
      renderer.mounts[0].inputs,
      "attachRichEditing",
      "mounted clipboard cut rechecks editability after publication requires stable method attachRichEditing",
    ).attachRichEditing(editor.id, () => fixturePromise(() => () => {}));
    const opened = await port.open("abc");
    const selected = await port.apply({
      session: port.session,
      baseRevision: opened.state.revision,
      command: { type: "select", selection: { anchor: 0, focus: 2 } },
    });
    const cutting = port
      .cutSelection(selected.state.revision, async (fragment) => {
        expect(fragment.offsetText).toBe("ab");
        entered();
        await held;
      })
      .catch((error: unknown) => error);
    await writing;
    editor.setEditable(false);
    release();
    expect(String(await cutting)).toContain("read only");
    const current = await port.apply({
      session: port.session,
      baseRevision: selected.state.revision,
      command: { type: "read" },
    });
    expect(current.current.source).toBe("abc");
    let copied = "";
    await port.copySelection(current.state.revision, (fragment) => {
      return fixturePromise(() => {
        copied = fragment.offsetText;
      });
    });
    expect(copied).toBe("ab");
    let read = false;
    expect(
      String(
        await port
          .pasteSelection(current.state.revision, () => {
            return fixturePromise(() => {
              read = true;
              return { type: "text", text: "replacement" };
            });
          })
          .catch((error: unknown) => error),
      ),
    ).toContain("read only");
    expect(read).toBe(false);
  } finally {
    release();
    environment.dispose();
    await environment.retirement.settled();
  }
});

test("mounted clipboard retirement aborts and awaits an accepted read", async () => {
  const { renderer, environment, editor, mount } = setup();
  let release!: () => void, entered!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const reading = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let signal!: AbortSignal;
  try {
    const port = requiredProperty(
      renderer.mounts[0].inputs,
      "attachRichEditing",
      "mounted clipboard retirement aborts and awaits an accepted read requires stable method attachRichEditing",
    ).attachRichEditing(editor.id, () => fixturePromise(() => () => {}));
    const opened = await port.open("abc");
    const pasting = port
      .pasteSelection(opened.state.revision, async (lifetime) => {
        signal = lifetime;
        entered();
        await held;
        return { type: "text", text: "late" };
      })
      .catch((error: unknown) => error);
    await reading;
    mount.unmount();
    expect(signal.aborted).toBe(true);
    let retired = false;
    const retirement = environment.retirement.settled().then(() => {
      retired = true;
    });
    await Promise.resolve();
    expect(retired).toBe(false);
    release();
    expect(await pasting).toBe(signal.reason);
    await retirement;
    expect(retired).toBe(true);
    const failure = await port.flush().catch((error: unknown) => error);
    expect(
      await port
        .copySelection(opened.state.revision, async () => {})
        .catch((error: unknown) => error),
    ).toBe(failure);
    expect(
      await port
        .cutSelection(opened.state.revision, async () => {})
        .catch((error: unknown) => error),
    ).toBe(failure);
    expect(
      await port
        .pasteSelection(opened.state.revision, () =>
          fixturePromise(() => ({ type: "text", text: "late" })),
        )
        .catch((error: unknown) => error),
    ).toBe(failure);
  } finally {
    release();
    environment.dispose();
    await environment.retirement.settled();
  }
});

test("host selection resolves after prior input and before following typing", async () => {
  const { renderer, environment, editor } = setup();
  let release!: () => void, entered!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const resolving = new Promise<void>((resolve) => {
    entered = resolve;
  });
  try {
    const port = requiredProperty(
      renderer.mounts[0].inputs,
      "attachRichEditing",
      "host selection resolves after prior input and before following typing requires stable method attachRichEditing",
    ).attachRichEditing(editor.id, () => fixturePromise(() => () => {}));
    await port.open("abc");
    const first = port.input({ type: "insert-text", text: "X" });
    const navigation = port.selectFromHost(async (value) => {
      expect(value.current.html).toBe("Xabc");
      entered();
      await held;
      // The typed letter is part of the text it went into.
      const path = [value.presentation.root.childNodes.findIndex((node) => node.data === "Xabc")];
      return { anchor: { path, offset: 2 }, focus: { path, offset: 2 } };
    });
    const typed = port.input({ type: "insert-text", text: "Y" });
    void typed.catch(() => {});
    await resolving;
    let finished = false;
    void typed.then(
      () => {
        finished = true;
      },
      () => {},
    );
    await Promise.resolve();
    expect(finished).toBe(false);
    release();
    await first;
    const selected = await navigation;
    expect(selected.current.html).toBe("Xabc");
    expect(selected.state.selection).toEqual({ anchor: 2, focus: 2 });
    expect((await typed).current.html).toBe("XaYbc");
    editor.setEditable(false);
    const readOnly = await port.selectFromHost((value) =>
      fixturePromise(() => ({
        anchor: { path: [], offset: 0 },
        focus: { path: [], offset: value.presentation.root.childNodes.length },
      })),
    );
    expect(readOnly.state.selection).toEqual({ anchor: 0, focus: 5 });
    expect(readOnly.current.html).toBe("XaYbc");
  } finally {
    release();
    environment.dispose();
    await environment.retirement.settled();
  }
});

test("host selection failure preserves identity and retirement awaits resolution", async () => {
  const { renderer, environment, editor, mount } = setup();
  let release!: () => void, entered!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const resolving = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const failure = { kind: "geometry unavailable" };
  let signal!: AbortSignal;
  try {
    const port = requiredProperty(
      renderer.mounts[0].inputs,
      "attachRichEditing",
      "host selection failure preserves identity and retirement awaits resolution requires stable method attachRichEditing",
    ).attachRichEditing(editor.id, () => fixturePromise(() => () => {}));
    await port.open("abc");
    expect(
      await port
        .selectFromHost(() => {
          return fixturePromise(() => {
            // Preserve the deliberate non-Error sentinel identity asserted by this failure oracle.
            // oxlint-disable-next-line typescript/only-throw-error
            throw failure;
          });
        })
        .catch((error: unknown) => error),
    ).toBe(failure);
    expect((await port.input({ type: "insert-text", text: "X" })).current.html).toBe("Xabc");
    const selection = port
      .selectFromHost(async (value, lifetime) => {
        signal = lifetime;
        entered();
        await held;
        return value.selection;
      })
      .catch((error: unknown) => error);
    await resolving;
    mount.unmount();
    expect(signal.aborted).toBe(true);
    let retired = false;
    const retirement = environment.retirement.settled().then(() => {
      retired = true;
    });
    await Promise.resolve();
    expect(retired).toBe(false);
    release();
    const stale = await port.flush().catch((error: unknown) => error);
    expect(await selection).toBe(stale);
    await retirement;
    expect(retired).toBe(true);
  } finally {
    release();
    environment.dispose();
    await environment.retirement.settled();
  }
});

test("captured paste bytes retain their input order with immediate following typing", async () => {
  const { renderer, environment, editor } = setup();
  try {
    const port = requiredProperty(
      renderer.mounts[0].inputs,
      "attachRichEditing",
      "captured paste bytes retain their input order with immediate following typing requires stable method attachRichEditing",
    ).attachRichEditing(editor.id, () => fixturePromise(() => () => {}));
    const opened = await port.open("abc");
    await port.apply({
      session: port.session,
      baseRevision: opened.state.revision,
      command: { type: "select", selection: { anchor: 1, focus: 2 } },
    });
    const pasted = port.input({ type: "paste", content: { type: "paste-text", text: "P" } });
    const typed = port.input({ type: "insert-text", text: "T" });
    expect((await pasted).current.html).toBe("aPc");
    expect((await typed).current.html).toBe("aPTc");
    expect((await port.input({ type: "undo" })).current.html).toBe("aPc");
    expect((await port.input({ type: "undo" })).current.source).toBe("abc");
    editor.setEditable(false);
    expect(
      String(
        await port
          .input({ type: "paste", content: { type: "text", text: "blocked" } })
          .catch((error: unknown) => error),
      ),
    ).toContain("read only");
  } finally {
    environment.dispose();
    await environment.retirement.settled();
  }
});

test("structured checkpoint captures source and retirement awaits host serialization", async () => {
  const { renderer, environment, editor, mount } = setup();
  let release!: () => void, entered!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const resolving = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let signal!: AbortSignal;
  try {
    const port = requiredProperty(
      renderer.mounts[0].inputs,
      "attachRichEditing",
      "structured checkpoint captures source and retirement awaits host serialization requires stable method attachRichEditing",
    ).attachRichEditing(editor.id, () => fixturePromise(() => () => {}));
    await port.open("<p>abc</p>");
    const failure = { kind: "export unavailable" };
    expect(
      await port
        .checkpoint(() => {
          return fixturePromise(() => {
            // Preserve the deliberate non-Error sentinel identity asserted by this failure oracle.
            // oxlint-disable-next-line typescript/only-throw-error
            throw failure;
          });
        })
        .catch((error: unknown) => error),
    ).toBe(failure);
    let captured = "";
    const checkpoint = port
      .checkpoint(async (snapshot, lifetime) => {
        signal = lifetime;
        captured = snapshot.current.source;
        entered();
        await held;
        return [];
      })
      .catch((error: unknown) => error);
    await resolving;
    await port.input({ type: "insert-text", text: "X" });
    expect(captured).toBe("<p>abc</p>");
    expect((await port.flush()).current.html).toBe("<p>Xabc</p>");
    mount.unmount();
    expect(signal.aborted).toBe(true);
    let retired = false;
    const retirement = environment.retirement.settled().then(() => {
      retired = true;
    });
    await Promise.resolve();
    expect(retired).toBe(false);
    release();
    const stale = await port.flush().catch((error: unknown) => error);
    expect(await checkpoint).toBe(stale);
    await retirement;
    expect(retired).toBe(true);
  } finally {
    release();
    environment.dispose();
    await environment.retirement.settled();
  }
});

test("a history owner does Undo and Redo in turn, and the editor's own history is left alone", async () => {
  const { renderer, environment, editor } = setup();
  try {
    const port = requiredProperty(
      renderer.mounts[0].inputs,
      "attachRichEditing",
      "a history owner does Undo and Redo in turn requires stable method attachRichEditing",
    ).attachRichEditing(editor.id, () => fixturePromise(() => () => {}));
    await port.open("abc");
    const did: string[] = [];
    const waiting: (() => void)[] = [];
    const handlers: (() => void)[] = [];
    const errors: string[] = [];
    editor.onError((error) => errors.push(error.message));
    const undo = [{ id: 7, label: "Typing" }];
    const asked: (number | undefined)[] = [];
    editor.historyOwner({
      history: () => ({ undo, redo: [] }),
      act: (action, step) => {
        did.push(action);
        asked.push(step?.id);
        return new Promise((resolve) => waiting.push(resolve));
      },
      onChange: (handler) => handlers.push(handler),
    });
    expect(editor.history()).toEqual({ undo, redo: [] });
    expect(handlers).toHaveLength(1);

    // What was typed before is in the document when the owner hears of it.
    void port.input({ type: "insert-text", text: "X" });
    const pressed = port.input({ type: "undo" });
    // What is typed after it is in the document too, in another step.
    const typed = port.input({ type: "insert-text", text: "Y" });
    const { step, current } = await pressed;
    expect(current.html).toBe("Xabc");
    expect((await typed).step?.id).toBeGreaterThan(step?.id ?? Infinity);
    expect(asked).toEqual([step?.id]);
    await port.format("redo");
    await fixturePromise(() => {});
    expect(did).toEqual(["undo"]);
    waiting[0]?.();
    await fixturePromise(() => {});
    await fixturePromise(() => {});
    expect(did).toEqual(["undo", "redo"]);
    expect(asked[1]).toBe((await typed).step?.id);
    waiting[1]?.();
    expect((await port.flush()).current.html).toBe("XYabc");

    // As the editor's own: not while a word is composed, nor when read only.
    const refusal = async () => String(await port.input({ type: "undo" }).catch((e: unknown) => e));
    await port.input({ type: "preedit", text: "n", start: 1, length: 0 });
    expect(await refusal()).toContain("composition must finish");
    await port.input({ type: "cancel-composition" });
    editor.setEditable(false);
    expect(await refusal()).toContain("read only");
    editor.setEditable(true);
    expect(did).toHaveLength(2);

    // One that fails is told as an edit that fails.
    editor.historyOwner({
      history: () => ({ undo, redo: [] }),
      act: () => Promise.reject(new Error("no longer shared")),
      onChange: () => {},
    });
    await port.input({ type: "undo" });
    for (let turn = 0; turn < 5 && !errors.length; turn++) await fixturePromise(() => {});
    expect(errors).toEqual(["no longer shared"]);

    // Given back, the editor undoes its own step.
    editor.historyOwner(null);
    expect((await port.input({ type: "undo" })).current.html).toBe("Xabc");
    expect(did).toHaveLength(2);
  } finally {
    environment.dispose();
    await environment.retirement.settled();
  }
});
