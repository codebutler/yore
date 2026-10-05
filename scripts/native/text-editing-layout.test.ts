import { expect, test, spyOn } from "bun:test";
import { fileURLToPath } from "node:url";
import { createNativeRenderer } from "./desktop.ts";
import { Window, CodeEditor } from "../../sdk/gui/toolkit.ts";
import { themePalette } from "../../sdk/platform/theme-palette.ts";

const gpuTest =
  process.env.YORE_SKIA_FFI_LIBRARY && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;

for (const wrapped of [false, true])
  gpuTest(
    `large ${wrapped ? "wrapped" : "unwrapped"} native editor shapes visible blocks and edits a distant line with exact geometry`,
    async () => {
      const host = await createNativeRenderer({
        library: process.env.YORE_SKIA_FFI_LIBRARY!,
        repository: fileURLToPath(new URL("../../", import.meta.url)),
        preferences: {
          read: () => ({
            palette: themePalette("light"),
            colorScheme: "light",
            reducedMotion: true,
          }),
          subscribe: () => () => {},
        },
        links: { open: () => {} },
      });
      const ready = async () => {
        const deadline = performance.now() + 2000;
        while (host.window.poll().inFlight >= 2) {
          if (performance.now() > deadline) throw new Error("Metal frame capacity did not retire");
          await Bun.sleep(5);
        }
      };
      let activeTree: ReturnType<typeof host.host.renderer.tree> | null = null;
      const tick = async () => {
        await ready();
        host.scheduler.advance(16);
        const deadline = performance.now() + 2000;
        while ([...(activeTree?.editors.values() ?? [])].some((surface) => surface.layoutPending)) {
          if (performance.now() > deadline) throw new Error("Editor layout did not retire");
          await Promise.all(
            [...(activeTree?.editors.values() ?? [])].map((surface) => surface.layoutsSettled()),
          );
          await ready();
          host.scheduler.advance(16);
        }
      };
      try {
        const editor = new CodeEditor().grow().lineNumbers().lineWrap(wrapped);
        const win = new Window({ frame: { name: "Large Text", width: 640, height: 480 } })
          .flexCol()
          .children([editor]);
        const mount = host.host.environment.mount(win);
        activeTree = host.host.renderer.tree(win.frameId());
        win.reveal(false);
        win.setGeometry({ left: 100, top: 80 });
        win.applyFrameState({ active: true });
        editor.focus();
        await tick();
        const surface = host.host.renderer.tree(win.frameId()).editor(editor.id);
        const originalLayout = surface.text.editingLayout.bind(surface.text);
        let retainedShapes = 0;
        const calls: string[] = [];
        const own = (result: ReturnType<typeof originalLayout>) => {
          retainedShapes++;
          let disposed = false;
          return {
            ...result,
            dispose() {
              if (!disposed) {
                disposed = true;
                retainedShapes--;
              }
              result.dispose();
            },
          };
        };
        const shape = spyOn(surface.text, "editingLayout").mockImplementation((...args) => {
          calls.push(args[0]);
          return own(originalLayout(...args));
        });
        const originalAsync = surface.text.editingLayoutAsync.bind(surface.text);
        const asyncShape = spyOn(surface.text, "editingLayoutAsync").mockImplementation(
          async (...args) => {
            calls.push(args[0]);
            return own(await originalAsync(...args));
          },
        );
        const source = Array.from(
          { length: 10000 },
          (_, i) =>
            `line ${i + 1}: ${i % 101 ? "unique text" : "café e\u0301 😀"}${wrapped ? " long wrapped words".repeat(8) : ""}`,
        ).join("\n");
        try {
          editor.doc(source).setSelection({ line: 1, col: 1 });
          await tick();
          expect(calls.length).toBeLessThanOrEqual(2);
          expect(calls.reduce((sum, value) => sum + value.length, 0)).toBeLessThan(
            wrapped ? 25000 : 5000,
          );
          expect(editor.getValue()).toBe(source);
          const firstCaret = editor.caretBounds();
          if (process.env.YORE_TEXT_SCREENSHOT) {
            await ready();
            await Bun.write(
              `${process.env.YORE_TEXT_SCREENSHOT}.${wrapped ? "wrapped" : "unwrapped"}.large-first.png`,
              await host.screenshot(),
            );
          }
          // Cross into an unmeasured predecessor without landing in its middle.
          editor.setSelection({ line: 9985, col: 1 });
          await tick();
          surface.key("ArrowUp", { alt: false, ctrl: false, meta: false, shift: false });
          expect(editor.getSelection().line).toBe(9984);
          surface.key("ArrowDown", { alt: false, ctrl: false, meta: false, shift: false });
          expect(editor.getSelection()).toEqual({ line: 9985, col: 1 });
          await tick();
          calls.length = 0;
          editor.setSelection({ line: 9999, col: 9 });
          await tick();
          expect(calls.length).toBeLessThanOrEqual(3);
          const caret = editor.caretBounds()!,
            box = editor.measure();
          expect(caret.top).toBeGreaterThanOrEqual(box.top);
          expect(caret.bottom).toBeLessThanOrEqual(box.bottom);
          expect(editor.getSelection()).toEqual({ line: 9999, col: 9 });
          host.host.renderer.textInput({ type: "text", text: "edited " });
          await tick();
          expect(editor.getValue()).toBe(
            source.replace("line 9999: unique text", "line 999edited 9: unique text"),
          );
          editor.undo();
          expect(editor.getValue()).toBe(source);
          await tick();
          const restored = editor.caretBounds()!;
          expect(restored).toEqual(caret);
          const root = host.host.inputRoots.snapshot().roots[0];
          const point = {
            x: restored.left,
            y: (restored.top + restored.bottom) / 2,
            button: 0,
            pointerId: 41,
          };
          root.pointer({ type: "down", ...point });
          root.pointer({ type: "up", ...point });
          expect(editor.getSelection()).toEqual({ line: 9999, col: 9 });
          if (process.env.YORE_TEXT_SCREENSHOT) {
            await ready();
            await Bun.write(
              `${process.env.YORE_TEXT_SCREENSHOT}.${wrapped ? "wrapped" : "unwrapped"}.large-last.png`,
              await host.screenshot(),
            );
          }
          for (let line = 1; line <= 10000; line += 128) {
            editor.setSelection({ line, col: 1 });
            await tick();
            expect(retainedShapes).toBeLessThanOrEqual(16);
            const visibleCaret = editor.caretBounds()!;
            expect(visibleCaret.top).toBeGreaterThanOrEqual(editor.measure().top);
            expect(visibleCaret.bottom).toBeLessThanOrEqual(editor.measure().bottom);
          }
          expect(editor.getValue()).toBe(source);
          editor.setSelection({ line: 1, col: 1 });
          await tick();
          expect(editor.caretBounds()).toEqual(firstCaret);
          expect(retainedShapes).toBeLessThanOrEqual(16);
          if (process.env.YORE_TEXT_SCREENSHOT) {
            await ready();
            await Bun.write(
              `${process.env.YORE_TEXT_SCREENSHOT}.${wrapped ? "wrapped" : "unwrapped"}.revisited.png`,
              await host.screenshot(),
            );
          }
        } finally {
          shape.mockRestore();
          asyncShape.mockRestore();
          mount.dispose();
        }
      } finally {
        await host.dispose();
        await host.host.environment.retirement.settled();
      }
      expect(host.native.resources).toBe(0);
    },
  );

gpuTest(
  "native renderer close awaits an in-flight text layout and its owner retirement",
  async () => {
    const host = await createNativeRenderer({
      library: process.env.YORE_SKIA_FFI_LIBRARY!,
      repository: fileURLToPath(new URL("../../", import.meta.url)),
      preferences: {
        read: () => ({ palette: themePalette("light"), colorScheme: "light", reducedMotion: true }),
        subscribe: () => () => {},
      },
      links: { open: () => {} },
    });
    try {
      const editor = new CodeEditor().grow();
      const win = new Window({ frame: { name: "Awaited Text", width: 400, height: 300 } })
        .flexCol()
        .children([editor]);
      host.host.environment.mount(win);
      const surface = host.host.renderer.tree(win.frameId()).editor(editor.id);
      let retired = false;
      const pending = surface.text.editingLayoutAsync(
        "pending native shaping ".repeat(20000),
        { family: "mono", size: 16, nowrap: true },
        400,
      );
      host.host.environment.retirement.own(
        pending.then((shape) => {
          shape.dispose();
          retired = true;
        }),
      );
      const closing = host.dispose();
      expect(host.host.environment.disposed).toBe(true);
      expect(retired).toBe(false);
      expect(host.dispose()).toBe(closing);
      await closing;
      expect(retired).toBe(true);
      expect(host.native.resources).toBe(0);
    } finally {
      await host.dispose();
    }
  },
);

gpuTest(
  "native editor defers a giant paragraph draw and retires a superseded surface job",
  async () => {
    const host = await createNativeRenderer({
      library: process.env.YORE_SKIA_FFI_LIBRARY!,
      repository: fileURLToPath(new URL("../../", import.meta.url)),
      preferences: {
        read: () => ({ palette: themePalette("light"), colorScheme: "light", reducedMotion: true }),
        subscribe: () => () => {},
      },
      links: { open: () => {} },
    });
    const ready = async () => {
      const deadline = performance.now() + 2000;
      while (host.window.poll().inFlight >= 2) {
        if (performance.now() > deadline) throw new Error("Metal frame capacity did not retire");
        await Bun.sleep(5);
      }
    };
    try {
      const editor = new CodeEditor().grow().lineWrap(true);
      const win = new Window({ frame: { name: "Background Text", width: 640, height: 480 } })
        .flexCol()
        .children([editor]);
      const mount = host.host.environment.mount(win);
      win.reveal(false);
      win.applyFrameState({ active: true });
      editor.focus();
      const surface = host.host.renderer.tree(win.frameId()).editor(editor.id);
      const source = "const paragraph = 123456789; ".repeat(35000);
      editor.doc(source).language(null);
      await ready();
      host.scheduler.advance(16);
      expect(surface.caret).toBeNull();
      expect(editor.getValue()).toBe(source);
      const inputTarget = host.host.renderer.editingTarget()!;
      expect(inputTarget.caret).toBeNull();
      host.window.textInput(inputTarget.caret, true);
      expect(host.window.textInputActive()).toBe(true);
      host.window.textInput(null, false);
      expect(host.window.textInputActive()).toBe(false);
      host.window.textInput(null, true);
      expect(host.window.textInputActive()).toBe(true);

      const synchronousLayout = surface.text.editingLayout.bind(surface.text);
      const noBlockingQuery = spyOn(surface.text, "editingLayout").mockImplementation((...args) => {
        if (args[0].length >= 16384)
          throw new Error("Accessibility synchronously shaped a pending large paragraph");
        return synchronousLayout(...args);
      });
      try {
        const snapshot = host.host.renderer.editingAccessibility()!;
        expect(snapshot.lines).toBeNull();
        expect(snapshot.caret).toBeNull();
        expect(host.host.renderer.editingAccessibilityFrame(snapshot, 0, 4)).toBeNull();
        expect(host.host.renderer.editingAccessibilityRangeAt(snapshot, 20, 50)).toBeNull();
        host.accessibility.update(true);
      } finally {
        noBlockingQuery.mockRestore();
      }

      if (process.env.YORE_TEXT_PENDING_SCREENSHOT) {
        await ready();
        await Bun.write(
          `${process.env.YORE_TEXT_PENDING_SCREENSHOT}.pending.png`,
          host.screenshot(),
        );
      }
      await surface.layoutsSettled();
      await ready();
      host.scheduler.advance(16);
      expect(surface.caret).not.toBeNull();
      if (process.env.YORE_TEXT_PENDING_SCREENSHOT) {
        await ready();
        await Bun.write(`${process.env.YORE_TEXT_PENDING_SCREENSHOT}.ready.png`, host.screenshot());
      }
      const noEagerAlignedShape = spyOn(surface.text, "editingLayout").mockImplementation(
        (...args) => {
          if (args[0].length >= 16384)
            throw new Error("Aligned editor update shaped synchronously");
          return synchronousLayout(...args);
        },
      );
      try {
        editor.textAlign("center");
        await ready();
        host.scheduler.advance(16);
        expect(surface.caret).toBeNull();
        await surface.layoutsSettled();
        await ready();
        host.scheduler.advance(16);
        expect(surface.caret).not.toBeNull();
      } finally {
        noEagerAlignedShape.mockRestore();
      }
      editor.textAlign("left");
      editor.doc(source + " superseded");
      await ready();
      host.scheduler.advance(16);
      expect(surface.caret).toBeNull();
      editor.doc("replacement");
      await ready();
      host.scheduler.advance(16);
      expect(surface.caret).not.toBeNull();
      await surface.layoutsSettled();
      expect(editor.getValue()).toBe("replacement");
      editor.doc(source + " close");
      await ready();
      host.scheduler.advance(16);
      expect(surface.caret).toBeNull();
      mount.dispose();
      await host.dispose();
      expect(host.native.resources).toBe(0);
    } finally {
      await host.dispose();
    }
  },
);
