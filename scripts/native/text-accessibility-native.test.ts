import { required } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { dlopen } from "bun:ffi";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createNativeRenderer } from "./desktop.ts";
import { Window, Input, CodeEditor } from "../../sdk/gui/toolkit.ts";
import { themePalette } from "../../sdk/platform/theme-palette.ts";

const nativeTest =
  process.platform === "darwin" &&
  process.env.YORE_SKIA_FFI_LIBRARY &&
  process.env.YORE_SKIA_GPU_TESTS === "1"
    ? test
    : test.skip;

nativeTest("AppKit setters traverse the native queue and shared editing owner", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "yore-text-accessibility-"));
  try {
    const library = join(scratch, "probe.dylib");
    const compile = Bun.spawnSync([
      "xcrun",
      "clang++",
      "-fobjc-arc",
      "-dynamiclib",
      "-framework",
      "AppKit",
      fileURLToPath(new URL("./text-accessibility-probe.mm", import.meta.url)),
      "-o",
      library,
    ]);
    if (compile.exitCode !== 0) throw new Error(new TextDecoder().decode(compile.stderr));
    const probe = dlopen(library, {
      ax_label: { args: ["i32", "buffer", "buffer_length"], returns: "i32" },
      ax_hit: { args: ["i32", "f64", "f64", "buffer", "buffer_length"], returns: "i32" },
      ax_frame: { args: ["i32", "u64", "u64", "buffer", "buffer_length"], returns: "i32" },
      ax_line: { args: ["i32", "i32", "buffer", "buffer_length"], returns: "i32" },
      ax_ranges: { args: ["i32", "buffer", "buffer_length"], returns: "i32" },
      ax_select_multiple: { args: ["i32"], returns: "i32" },
      ax_select: { args: ["i32", "u64", "u64"], returns: "i32" },
      ax_replace: { args: ["i32", "buffer", "buffer_length"], returns: "i32" },
    });
    try {
      const host = await createNativeRenderer({
        library: required(
          process.env.YORE_SKIA_FFI_LIBRARY,
          "scripts/native/text-accessibility-native.test.ts:46",
        ),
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
      try {
        const input = new Input().value("one two");
        const win = new Window({
          frame: { name: "Text accessibility", width: 400, height: 200 },
        }).children([input]);
        const mount = host.host.environment.mount(win);
        win.reveal(false);
        win.applyFrameState({ active: true });
        input.selectAll();
        host.scheduler.advance(16);
        host.accessibility.update(true);
        const id = host.window.windowInfo().id;
        const lineRange = new Float64Array(2);
        const frame = new Float64Array(4);
        const caret = required(
          host.host.renderer.editingTarget(),
          "scripts/native/text-accessibility-native.test.ts:72",
        ).caret;
        expect(probe.symbols.ax_frame(id, 7, 0, frame, frame)).toBe(1);
        expect(required(frame[0], "expected accessibility frame slot")).toBeCloseTo(caret.left, 5);
        expect(required(frame[1], "expected accessibility frame slot")).toBeCloseTo(caret.top, 5);
        expect(required(frame[2], "expected accessibility frame slot")).toBe(caret.width);
        expect(required(frame[3], "expected accessibility frame slot")).toBe(caret.height);
        expect(probe.symbols.ax_frame(id, 0, 1, frame, frame)).toBe(1);
        for (const fraction of [0.2, 0.8]) {
          expect(
            probe.symbols.ax_hit(
              id,
              required(frame[0], "expected accessibility frame slot") +
                required(frame[2], "expected accessibility frame slot") * fraction,
              required(frame[1], "expected accessibility frame slot") +
                required(frame[3], "expected accessibility frame slot") / 2,
              lineRange,
              lineRange,
            ),
          ).toBe(1);
          expect([...lineRange]).toEqual([0, 1]);
        }
        expect(probe.symbols.ax_hit(id, -100, -100, lineRange, lineRange)).toBe(0);
        expect(probe.symbols.ax_line(id, 4, lineRange, lineRange)).toBe(0);
        expect([...lineRange]).toEqual([0, 7]);
        expect(probe.symbols.ax_line(id, -1, lineRange, lineRange)).toBe(-1);
        expect(probe.symbols.ax_line(id, 8, lineRange, lineRange)).toBe(-1);
        // In-process AppKit selector calls exercise the real peer/queue/FFI.
        // This is synthetic acceptance, not VoiceOver or physical input.
        expect(probe.symbols.ax_select(id, 4, 3)).toBe(1);
        const selected = required(
          host.window.events().find((event) => event.values[0] === 17),
          "scripts/native/text-accessibility-native.test.ts:99",
        );
        expect(selected).toBeDefined();
        expect(host.accessibility.event(selected.values, selected.text)).toBe(true);
        expect(input.textSelection()).toEqual({ start: 4, end: 7, direction: "forward" });
        host.accessibility.update(true);
        // Exceeds the first event-transfer buffer and includes an embedded NUL.
        const replacement = "three\0" + "tail".repeat(100);
        const bytes = new TextEncoder().encode(replacement);
        expect(probe.symbols.ax_replace(id, bytes, bytes)).toBe(1);
        const event = required(
          host.window.events().find((value) => value.values[0] === 18),
          "scripts/native/text-accessibility-native.test.ts:108",
        );
        expect(event).toBeDefined();
        expect(event.text).toBe(replacement);
        expect(host.accessibility.event(event.values, event.text)).toBe(true);
        expect(input.getValue()).toBe("one " + replacement);
        expect(host.accessibility.event(event.values, event.text)).toBe(false);
        host.host.renderer.textInput({ type: "command", action: { type: "undo" } });
        expect(input.getValue()).toBe("one two");
        host.accessibility.update(true);
        expect(probe.symbols.ax_select_multiple(id)).toBe(1);
        const multiple = required(
          host.window.events().find((value) => value.values[0] === 19),
          "scripts/native/text-accessibility-native.test.ts:118",
        );
        expect(multiple).toBeDefined();
        expect(host.accessibility.event(multiple.values, multiple.text)).toBe(true);
        host.accessibility.update(true);
        const ranges = new Float64Array(4);
        expect(probe.symbols.ax_ranges(id, ranges, ranges)).toBe(2);
        expect([...ranges]).toEqual([4, 3, 0, 3]);
        const insert = new TextEncoder().encode("X");
        expect(probe.symbols.ax_replace(id, insert, insert)).toBe(1);
        const multiEdit = required(
          host.window.events().find((value) => value.values[0] === 18),
          "scripts/native/text-accessibility-native.test.ts:127",
        );
        expect(host.accessibility.event(multiEdit.values, multiEdit.text)).toBe(true);
        expect(input.getValue()).toBe("X X");
        host.host.renderer.textInput({ type: "command", action: { type: "undo" } });
        expect(input.getValue()).toBe("one two");
        host.accessibility.update(true);
        expect(probe.symbols.ax_ranges(id, ranges, ranges)).toBe(2);
        expect([...ranges]).toEqual([4, 3, 0, 3]);
        mount.dispose();
        host.accessibility.update(true);
        expect(probe.symbols.ax_select(id, 0, 0)).toBe(0);
        const editor = new CodeEditor().grow().lineWrap(true);
        const source =
          Array.from({ length: 270 }, (_, i) =>
            `${String(i)}:\talpha café e\u0301 😀 אבג gamma delta `.repeat(3),
          ).join("\r\n") + "\r\n";
        editor.doc(source).inlayHints([{ line: 1, col: 5, kind: "parameter", label: "value:" }]);
        const codeWindow = new Window({
          frame: { name: "Accessible wrapped text", width: 320, height: 240 },
        })
          .flexCol()
          .children([editor]);
        const codeMount = host.host.environment.mount(codeWindow);
        codeWindow.reveal(false);
        codeWindow.applyFrameState({ active: true });
        editor.focus();
        host.scheduler.advance(16);
        host.accessibility.update(true);
        const defaultLabel = new TextEncoder().encode("Text editor");
        expect(probe.symbols.ax_label(id, defaultLabel, defaultLabel)).toBe(1);
        editor.ariaLabel("Document source");
        host.scheduler.advance(16);
        host.accessibility.update(true);
        const authoredLabel = new TextEncoder().encode("Document source");
        expect(probe.symbols.ax_label(id, authoredLabel, authoredLabel)).toBe(1);
        expect(probe.symbols.ax_line(id, 0, lineRange, lineRange)).toBe(-2);
        expect(probe.symbols.ax_frame(id, 0, 1, frame, frame)).toBe(0);
        for (let step = 0; step < 4; step++) host.accessibility.update(true);
        const rows = required(
          required(
            host.host.renderer.editingAccessibility(),
            "scripts/native/text-accessibility-native.test.ts:165",
          ).lines,
          "scripts/native/text-accessibility-native.test.ts:165",
        );
        expect(rows.length).toBeGreaterThan(271);
        for (let index = 0; index < rows.length; index++) {
          const row = required(rows[index], "expected accessibility row");
          const from = required(row[0], "expected row start"),
            to = required(row[1], "expected row end");
          expect(probe.symbols.ax_line(id, from, lineRange, lineRange)).toBe(index);
          expect([...lineRange]).toEqual([from, to - from]);
        }
        expect(rows.at(-1)).toEqual([source.length, source.length]);
        // The hint follows the first 'a': the source range's enclosing frame
        // includes it, but the hint itself is not a document glyph.
        expect(probe.symbols.ax_frame(id, 3, 1, frame, frame)).toBe(1);
        expect(
          probe.symbols.ax_hit(
            id,
            required(frame[0], "expected accessibility frame slot") +
              required(frame[2], "expected accessibility frame slot") * 0.8,
            required(frame[1], "expected accessibility frame slot") +
              required(frame[3], "expected accessibility frame slot") / 2,
            lineRange,
            lineRange,
          ),
        ).toBe(0);
        for (const [start, length] of [
          [2, 1],
          [source.indexOf("e\u0301"), 2],
          [source.indexOf("😀"), 2],
          [source.indexOf("א"), 1],
          [source.indexOf("ג"), 1],
        ]) {
          expect(probe.symbols.ax_frame(id, start, length, frame, frame)).toBe(1);
          for (const fraction of [0.2, 0.8]) {
            expect(
              probe.symbols.ax_hit(
                id,
                required(frame[0], "expected accessibility frame slot") +
                  required(frame[2], "expected accessibility frame slot") * fraction,
                required(frame[1], "expected accessibility frame slot") +
                  required(frame[3], "expected accessibility frame slot") / 2,
                lineRange,
                lineRange,
              ),
            ).toBe(1);
            expect([...lineRange]).toEqual([start, length]);
          }
        }
        const published = required(
          host.host.renderer.editingAccessibility(),
          "scripts/native/text-accessibility-native.test.ts:206",
        );
        const expectedFrame = required(
          host.host.renderer.editingAccessibilityFrame(published, 3, source.length - 3),
          "scripts/native/text-accessibility-native.test.ts:207",
        );
        expect(probe.symbols.ax_frame(id, 3, source.length - 6, frame, frame)).toBe(1);
        expect([...frame]).toEqual([
          expectedFrame.left,
          expectedFrame.top,
          expectedFrame.width,
          expectedFrame.height,
        ]);
        expect(probe.symbols.ax_frame(id, source.length + 1, 0, frame, frame)).toBe(0);
        editor.doc("changed before the next AX publication");
        expect(probe.symbols.ax_frame(id, 0, 1, frame, frame)).toBe(0);
        expect(
          probe.symbols.ax_hit(
            id,
            required(frame[0], "expected accessibility frame slot"),
            required(frame[1], "expected accessibility frame slot"),
            lineRange,
            lineRange,
          ),
        ).toBe(0);
        host.accessibility.update(true);
        expect(probe.symbols.ax_frame(id, 0, 1, frame, frame)).toBe(1);
        // A callback must never unwind through Objective-C. The next host
        // boundary propagates the exact failure, even a thrown undefined.
        host.window.textAccessibilityGeometry(() => {
          // oxlint-disable-next-line typescript/only-throw-error -- Verify the native boundary preserves an explicitly thrown undefined.
          throw undefined;
        });
        expect(probe.symbols.ax_frame(id, 0, 1, frame, frame)).toBe(0);
        let caught = false;
        try {
          host.window.poll();
        } catch (error) {
          caught = true;
          expect(error).toBeUndefined();
        }
        expect(caught).toBe(true);
        codeMount.dispose();
        host.accessibility.update(true);
        expect(probe.symbols.ax_line(id, 0, lineRange, lineRange)).toBe(-2);
        expect(probe.symbols.ax_frame(id, 0, 1, frame, frame)).toBe(0);
      } finally {
        await host.dispose();
        await host.host.environment.retirement.settled();
      }
      expect(host.native.resources).toBe(0);
    } finally {
      probe.close();
    }
  } finally {
    await rm(scratch, { recursive: true });
  }
});
