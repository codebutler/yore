import { expect, test } from "bun:test";
import { UiEnvironment } from "../../../platform/ui-environment.ts";
import { UiKeyboard } from "../../../platform/ui-keyboard.ts";
import { ManualUiScheduler } from "../../../platform/ui-scheduler.ts";
import { themePalette } from "../../../platform/theme-palette.ts";
import { RecordingRenderer, WidgetNode } from "../../widget-kernel.ts";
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
      assets: { read: async () => new Uint8Array() },
      fonts: { ready: async () => {} },
      links: { open: () => {} },
    },
    (root, owner, options) => root.mount(renderer, "rich-owner", owner, options),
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
      this.port = args[3].attachRichEditing!(args[0].id, async () => () => {});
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
    await expect(renderer.port.flush()).rejects.toThrow("retired");
    renderer.fail = true;
    expect(() => environment.mount(editor)).toThrow("renderer mount failed");
    expect(editor.lifecycle).toBe("detached");
    await expect(renderer.port.flush()).rejects.toThrow("retired");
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
    const port = input.attachRichEditing!(editor.id, async () => () => {});
    expect(() => input.attachRichEditing!(editor.id, async () => () => {})).toThrow(
      "already attached",
    );
    await port.open("abc");
    editor.setEditable(false);
    expect(
      String(await port.input({ type: "insert-text", text: "X" }).catch((error) => error)),
    ).toContain("read only");
    editor.setEditable(true);
    expect((await port.input({ type: "insert-text", text: "X" })).current.html).toBe("Xabc");
    mount.unmount();
    const retired = await port.flush().catch((error) => error);
    expect(String(retired)).toContain("retired");
    expect(await port.input({ type: "insert-text", text: "late" }).catch((error) => error)).toBe(
      retired,
    );
    environment.mount(editor);
    const replacement = renderer.mounts.at(-1)!.inputs.attachRichEditing!(
      editor.id,
      async () => () => {},
    );
    expect(replacement.session).not.toBe(port.session);
    expect((await replacement.open("replacement")).current.source).toBe("replacement");
    expect(await port.format("bold").catch((error) => error)).toBe(retired);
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
  const port = renderer.mounts[0].inputs.attachRichEditing!(editor.id, async (_value, lifetime) => {
    signal = lifetime;
    entered();
    await held;
    return () => {
      commits++;
    };
  });
  const opening = port.open("original");
  const result = opening.catch((error) => error);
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
  const root = new WidgetNode("box");
  root.append(editor);
  const parentMount = environment.mount(root);
  try {
    const port = renderer.mounts.at(-1)!.inputs.attachRichEditing!(editor.id, async () => () => {});
    await port.open("child");
    expect(root.remove(editor)).toBe(true);
    expect(String(await port.flush().catch((error) => error))).toContain("retired");
    await environment.retirement.settled();
    expect(root.lifecycle).toBe("mounted");
    root.append(editor);
    parentMount.flush();
    const next = renderer.mounts.at(-1)!.inputs.attachRichEditing!(editor.id, async () => () => {});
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
    throw failure;
  });
  try {
    const port = renderer.mounts[0].inputs.attachRichEditing!(editor.id, async () => () => {});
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
    expect(await request.catch((error) => error)).toBe(failure);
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
    const port = renderer.mounts[0].inputs.attachRichEditing!(editor.id, async () => () => {});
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
      .catch((error) => error);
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
    await port.copySelection(current.state.revision, async (fragment) => {
      copied = fragment.offsetText;
    });
    expect(copied).toBe("ab");
    let read = false;
    expect(
      String(
        await port
          .pasteSelection(current.state.revision, async () => {
            read = true;
            return { type: "text", text: "replacement" };
          })
          .catch((error) => error),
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
    const port = renderer.mounts[0].inputs.attachRichEditing!(editor.id, async () => () => {});
    const opened = await port.open("abc");
    const pasting = port
      .pasteSelection(opened.state.revision, async (lifetime) => {
        signal = lifetime;
        entered();
        await held;
        return { type: "text", text: "late" };
      })
      .catch((error) => error);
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
    const failure = await port.flush().catch((error) => error);
    expect(
      await port.copySelection(opened.state.revision, async () => {}).catch((error) => error),
    ).toBe(failure);
    expect(
      await port.cutSelection(opened.state.revision, async () => {}).catch((error) => error),
    ).toBe(failure);
    expect(
      await port
        .pasteSelection(opened.state.revision, async () => ({ type: "text", text: "late" }))
        .catch((error) => error),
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
    const port = renderer.mounts[0].inputs.attachRichEditing!(editor.id, async () => () => {});
    await port.open("abc");
    const first = port.input({ type: "insert-text", text: "X" });
    const navigation = port.selectFromHost(async (value) => {
      expect(value.current.html).toBe("Xabc");
      entered();
      await held;
      const path = [value.presentation.root.childNodes.findIndex((node) => node.data === "abc")];
      return { anchor: { path, offset: 1 }, focus: { path, offset: 1 } };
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
    const readOnly = await port.selectFromHost(async (value) => ({
      anchor: { path: [], offset: 0 },
      focus: { path: [], offset: value.presentation.root.childNodes.length },
    }));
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
    const port = renderer.mounts[0].inputs.attachRichEditing!(editor.id, async () => () => {});
    await port.open("abc");
    expect(
      await port
        .selectFromHost(async () => {
          throw failure;
        })
        .catch((error) => error),
    ).toBe(failure);
    expect((await port.input({ type: "insert-text", text: "X" })).current.html).toBe("Xabc");
    const selection = port
      .selectFromHost(async (value, lifetime) => {
        signal = lifetime;
        entered();
        await held;
        return value.selection;
      })
      .catch((error) => error);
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
    const stale = await port.flush().catch((error) => error);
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
    const port = renderer.mounts[0].inputs.attachRichEditing!(editor.id, async () => () => {});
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
          .catch((error) => error),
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
    const port = renderer.mounts[0].inputs.attachRichEditing!(editor.id, async () => () => {});
    await port.open("<p>abc</p>");
    const failure = { kind: "export unavailable" };
    expect(
      await port
        .checkpoint(async () => {
          throw failure;
        })
        .catch((error) => error),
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
      .catch((error) => error);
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
    const stale = await port.flush().catch((error) => error);
    expect(await checkpoint).toBe(stale);
    await retirement;
    expect(retired).toBe(true);
  } finally {
    release();
    environment.dispose();
    await environment.retirement.settled();
  }
});
