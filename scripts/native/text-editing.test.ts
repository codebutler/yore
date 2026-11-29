import { required } from "../../sdk/std/testing/required.ts";
import { expect, test, spyOn } from "bun:test";
import { fileURLToPath } from "node:url";
import { createNativeRenderer } from "./desktop.ts";
import { SkiaEditorParagraphs } from "../../sdk/platform/renderer/skia-editor-paragraphs.ts";
import { themePalette } from "../../sdk/platform/theme-palette.ts";
import { Window, CodeEditor, Input } from "../../sdk/gui/toolkit.ts";

const gpuTest =
  process.env.YORE_SKIA_FFI_LIBRARY && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;

gpuTest(
  "Metal editor realizes shared selection, composition and undo without leaked resources",
  async () => {
    const host = await createNativeRenderer({
      library: required(
        process.env.YORE_SKIA_FFI_LIBRARY,
        "scripts/native/text-editing.test.ts:15",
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
    // Manual logical ticks must respect actual Metal frame ownership. This
    // waits for reported capacity; it neither retries a failed draw nor raises
    // the production two-frame queue limit.
    const frameAvailable = async () => {
      const deadline = performance.now() + 2000;
      while (host.window.poll().inFlight >= 2) {
        if (performance.now() >= deadline) throw new Error("Metal frame capacity did not retire");
        await Bun.sleep(5);
      }
    };
    let activeTree: ReturnType<typeof host.host.renderer.tree> | null = null;
    const tick = async () => {
      await frameAvailable();
      host.scheduler.advance(16);
      const deadline = performance.now() + 2000;
      while ([...(activeTree?.editors.values() ?? [])].some((surface) => surface.layoutPending)) {
        if (performance.now() > deadline) throw new Error("Editor layout did not retire");
        await Promise.all(
          [...(activeTree?.editors.values() ?? [])].map((surface) => surface.layoutsSettled()),
        );
        await frameAvailable();
        host.scheduler.advance(16);
      }
    };
    const capture = async () => {
      await frameAvailable();
      return host.screenshot();
    };
    const changes: string[] = [];
    try {
      const editor = new CodeEditor()
        .doc("Native Text\r\n\tHello worl")
        .applyEdits([{ line: 2, col: 99, endLine: 2, endCol: 99, text: "d" }])
        .grow()
        .onChange((text) => changes.push(text));
      const input = new Input().flexNone().value("Suggested name");
      const win = new Window({
        frame: { name: "Text editing", width: 480, height: 300 },
      })
        .flexCol()
        .children([input, editor]);
      const mount = host.host.environment.mount(win);
      activeTree = host.host.renderer.tree(win.frameId());
      win.reveal(false);
      win.setGeometry({ left: 100, top: 80 });
      win.applyFrameState({ active: true });
      input.selectAll();
      await tick();
      expect(input.textSelection()).toMatchObject({ start: 0, end: 14 });
      host.accessibility.update(true);
      expect(host.host.renderer.editingAccessibility()).toMatchObject({
        text: "Suggested name",
        selectedText: "Suggested name",
        field: "document",
      });
      input.password();
      await tick();
      host.accessibility.update(true);
      expect(host.host.renderer.editingAccessibility()).toMatchObject({
        text: "•".repeat(14),
        selectedText: "•".repeat(14),
        protected: true,
      });
      input.type("text");
      await tick();
      const originalAccessibility = required(
        host.host.renderer.editingAccessibility(),
        "scripts/native/text-editing.test.ts:92",
      );
      expect(
        host.host.renderer.editingAccessibilityAction(originalAccessibility, {
          type: "select",
          anchor: 0,
          focus: 1,
        }),
      ).toBe(true);
      expect(
        host.host.renderer.editingAccessibilityAction(originalAccessibility, {
          type: "replace-selected-text",
          text: "stale",
        }),
      ).toBe(false);
      const selectedAccessibility = required(
        host.host.renderer.editingAccessibility(),
        "scripts/native/text-editing.test.ts:106",
      );
      expect(
        host.host.renderer.editingAccessibilityAction(selectedAccessibility, {
          type: "replace-selected-text",
          text: "X",
        }),
      ).toBe(true);
      expect(input.getValue()).toBe("Xuggested name");
      host.host.renderer.textInput({ type: "command", action: { type: "undo" } });
      expect(input.getValue()).toBe("Suggested name");
      input.selectAll();
      await tick();
      host.host.renderer.textInput({ type: "text", text: "New name" });
      expect(input.getValue()).toBe("New name");
      input.setTextSelection({ start: 1, end: 4, direction: "backward" });
      expect(input.textSelection()).toEqual({
        start: 1,
        end: 4,
        direction: "backward",
      });
      editor.focus();
      await tick();
      expect(host.host.renderer.editingTarget()).not.toBeNull();
      editor.setSelection({ line: 2, col: 2 });
      host.host.renderer.textInput({
        type: "preedit",
        text: "compose",
        start: 7,
        length: 0,
      });
      expect(editor.getValue()).toBe("Native Text\r\n\tHello world");
      expect(changes).toEqual([]);
      await tick();
      host.host.renderer.textInput({ type: "text", text: "edited " });
      expect(editor.getValue()).toBe("Native Text\r\n\tedited Hello world");
      expect(changes).toHaveLength(1);
      editor.undo();
      expect(editor.getValue()).toBe("Native Text\r\n\tHello world");
      editor.redo();
      expect(editor.getValue()).toContain("edited");
      host.host.renderer.textInput({ type: "select", anchor: 0, focus: 11 });
      const png = await capture();
      expect(png.length).toBeGreaterThan(1000);
      if (process.env.YORE_TEXT_SCREENSHOT) await Bun.write(process.env.YORE_TEXT_SCREENSHOT, png);
      const source = 'var board = List.filled(9, "")\n// Native hints are not document text\n';
      editor
        .doc(source)
        .language("wren")
        .lineNumbers()
        .inlayHints([
          { line: 1, col: 25, kind: "parameter", label: "size:" },
          { line: 1, col: 28, kind: "parameter", label: "element:" },
        ]);
      await tick();
      expect(editor.getValue()).toBe(source);
      editor.setSelection({ line: 2, col: 1 });
      editor.toggleBookmark();
      expect(editor.bookmarkCount()).toBe(1);
      host.host.renderer.textInput({
        type: "select-ranges",
        ranges: [
          { anchor: 4, focus: 9 },
          { anchor: 14, focus: 20 },
        ],
        primary: 1,
      });
      await Bun.sleep(50);
      const features = await capture();
      if (process.env.YORE_TEXT_SCREENSHOT)
        await Bun.write(process.env.YORE_TEXT_SCREENSHOT + ".features.png", features);
      expect(editor.getValue()).toBe(source);
      editor.signatureHelp({
        line: 1,
        col: 24,
        active: 0,
        activeParameter: 1,
        signatures: [
          {
            label: "List.filled(size, element)",
            parameters: [
              { start: 12, end: 16 },
              { start: 18, end: 25 },
            ],
            documentation: "Creates a list containing size copies of element.",
          },
        ],
      });
      await tick();
      if (process.env.YORE_TEXT_SCREENSHOT)
        await Bun.write(process.env.YORE_TEXT_SCREENSHOT + ".signature.png", await capture());
      host.host.renderer.textInput({
        type: "key",
        key: "Escape",
        modifiers: { shift: false, alt: false, ctrl: false, meta: false },
      });
      editor.signatureHelp(null);
      editor.openSearch();
      host.host.renderer.textInput({ type: "text", text: "board" });
      expect(editor.getValue()).toBe(source);
      host.host.renderer.textInput({
        type: "key",
        key: "Tab",
        modifiers: { shift: false, alt: false, ctrl: false, meta: false },
      });
      host.host.renderer.textInput({ type: "text", text: "grid" });
      for (let attempt = 0; attempt < 100; attempt++) {
        if (
          !host.host.renderer.tree(win.frameId()).editor(editor.id).apply({ type: "read" }).search
            .pending
        )
          break;
        await Bun.sleep(10);
      }
      expect(
        host.host.renderer.tree(win.frameId()).editor(editor.id).apply({ type: "read" }).search
          .pending,
      ).toBe(false);
      host.host.renderer.textInput({
        type: "search",
        input: { action: "replace-all" },
      });
      expect(editor.getValue()).toBe(source.replace("board", "grid"));
      await tick();
      if (process.env.YORE_TEXT_SCREENSHOT)
        await Bun.write(process.env.YORE_TEXT_SCREENSHOT + ".search.png", await capture());
      host.host.renderer.textInput({
        type: "search",
        input: { action: "close" },
      });
      editor.undo();
      expect(editor.getValue()).toBe(source);
      const submitted: string[] = [];
      const history: string[] = [];
      editor
        .commandLine()
        .onSubmit((value) => submitted.push(value))
        .onHistoryStep((direction) => history.push(direction));
      editor.setSelection({ line: 1, col: 1 });
      await tick();
      const modifiers = { shift: false, alt: false, ctrl: false, meta: false };
      host.host.renderer.textInput({ type: "key", key: "Enter", modifiers });
      expect(submitted).toEqual([source]);
      expect(editor.getValue()).toBe(source);
      host.host.renderer.textInput({ type: "key", key: "ArrowUp", modifiers });
      expect(history).toEqual(["previous"]);
      const completionChanges: boolean[] = [];
      editor
        .doc("")
        .inlayHints([])
        .completions({
          symbols: [
            {
              name: "Console",
              kind: "object",
              members: [],
              info: "Writes values to the console.",
            },
          ],
        })
        .onCompletionChange((open) => completionChanges.push(open));
      await tick();
      host.host.renderer.textInput({ type: "text", text: "Cn" });
      await tick();
      expect(completionChanges).toEqual([true]);
      if (process.env.YORE_TEXT_SCREENSHOT)
        await Bun.write(process.env.YORE_TEXT_SCREENSHOT + ".completion.png", await capture());
      host.host.renderer.textInput({ type: "key", key: "Enter", modifiers });
      expect(editor.getValue()).toBe("Console");
      expect(submitted).toEqual([source]);
      expect(completionChanges).toEqual([true, false]);
      editor.undo();
      expect(editor.getValue()).toBe("Cn");
      editor
        .doc("old\r\n")
        .completions({
          sourceDocument: "old\r\n",
          symbols: [
            {
              name: "Color",
              kind: "class",
              members: [],
              additionalEdits: [{ line: 1, col: 1, endLine: 1, endCol: 4, text: "imported" }],
            },
          ],
        })
        .setSelection({ line: 1, col: 1 });
      await tick();
      host.host.renderer.textInput({ type: "text", text: "prefix\r\n" });
      editor.setSelection({ line: 3, col: 1 });
      host.host.renderer.textInput({ type: "text", text: "Col" });
      host.host.renderer.textInput({ type: "key", key: "Enter", modifiers });
      expect(editor.getValue()).toBe("prefix\r\nimported\r\nColor");
      editor.undo();
      expect(editor.getValue()).toBe("prefix\r\nold\r\nCol");
      editor.completions({
        sourceDocument: "old\r\n",
        symbols: [
          {
            name: "Color",
            kind: "class",
            members: [],
            additionalEdits: [{ line: 1, col: 1, endLine: 1, endCol: 4, text: "stale import" }],
          },
        ],
      });
      await tick();
      host.host.renderer.textInput({
        type: "key",
        key: " ",
        modifiers: { ...modifiers, ctrl: true },
      });
      expect(editor.closeCompletion()).toBe(false);
      expect(editor.getValue()).toBe("prefix\r\nold\r\nCol");
      editor.commandLine(false).completions(null).doc("  first\r\n  second");
      editor.setSelection({ line: 1, col: 4 });
      await tick();
      host.host.renderer.textInput({
        type: "key",
        key: "Enter",
        platform: "mac",
        modifiers: { ...modifiers, meta: true },
      });
      expect(editor.getValue()).toBe("  first\r\n  \r\n  second");
      expect(editor.getSelection()).toEqual({ line: 2, col: 3 });
      host.host.renderer.textInput({
        type: "key",
        key: "l",
        platform: "mac",
        modifiers: { ...modifiers, ctrl: true },
      });
      host.host.renderer.textInput({ type: "text", text: "replacement\r\n" });
      expect(editor.getValue()).toBe("  first\r\nreplacement\r\n  second");
      editor.undo();
      expect(editor.getValue()).toBe("  first\r\n  \r\n  second");
      editor.undo();
      expect(editor.getValue()).toBe("  first\r\n  second");
      const foldSource = "class C {\n  method() {\n    value\n  }\n}";
      editor
        .commandLine(false)
        .completions(null)
        .doc(foldSource)
        .foldRanges([
          { from: 1, to: 5 },
          { from: 2, to: 4 },
        ]);
      await tick();
      editor.foldAll();
      await tick();
      expect(editor.getValue()).toBe(foldSource);
      if (process.env.YORE_TEXT_SCREENSHOT)
        await Bun.write(process.env.YORE_TEXT_SCREENSHOT + ".folds.png", await capture());
      editor.unfoldAll();
      expect(editor.getValue()).toBe(foldSource);
      const breakpointClicks: number[] = [],
        actionClicks: number[] = [];
      editor
        .breakpoints([2])
        .executionLine(3)
        .separators([2])
        .codeActions([2])
        .onToggleBreakpoint((line) => breakpointClicks.push(line))
        .onCodeActionClick((line) => actionClicks.push(line));
      await tick();
      if (process.env.YORE_TEXT_SCREENSHOT)
        await Bun.write(process.env.YORE_TEXT_SCREENSHOT + ".gutter.png", await capture());
      const bounds = { left: 100, top: 100, right: 116, bottom: 120 };
      host.host.renderer.textInput({
        type: "gutter",
        kind: "breakpoint",
        offset: 10,
        bounds,
      });
      host.host.renderer.textInput({
        type: "gutter",
        kind: "action",
        offset: 10,
        bounds,
      });
      expect(breakpointClicks).toEqual([2]);
      expect(actionClicks).toEqual([2]);
      // Synthetic native pointer samples traverse the mounted root hit-test
      // and editor coordinate transform; they are not physical HID evidence.
      win.setGeometry({ left: 180, top: 120 });
      editor.setSelection({ line: 2, col: 1 });
      await tick();
      await capture();
      const editorBox = editor.measure();
      const caret = required(editor.caretBounds(), "scripts/native/text-editing.test.ts:393");
      const root = host.host.inputRoots.snapshot().roots[0];
      const click = (x: number) => {
        const y = (caret.top + caret.bottom) / 2;
        expect(root.pointer({ type: "down", x, y, pointerId: 31, button: 0 })).toBe(true);
        expect(root.pointer({ type: "up", x, y, pointerId: 31, button: 0 })).toBe(true);
      };
      click(editorBox.left + 29);
      click(editorBox.left + 45);
      expect(breakpointClicks).toEqual([2, 2]);
      expect(actionClicks).toEqual([2, 2]);
      expect(editor.getValue()).toBe(foldSource);
      const hovered: (string | null)[] = [],
        tipLinks: number[] = [];
      editor
        .dataTips(true)
        .onHoverExpression((hover) => {
          hovered.push(hover?.expression ?? null);
          editor.dataTip(
            hover
              ? {
                  ...hover,
                  text: "A local value",
                  detail: "Expression information from the application.",
                  link: "Open in Help",
                }
              : null,
          );
        })
        .onDataTipLink((at) => tipLinks.push(at.line));
      editor.setSelection({ line: 3, col: 5 });
      await tick();
      const hoverCaret = required(editor.caretBounds(), "scripts/native/text-editing.test.ts:425");
      root.pointer({
        type: "move",
        x: hoverCaret.left + 2,
        y: (hoverCaret.top + hoverCaret.bottom) / 2,
        pointerId: 31,
      });
      await Bun.sleep(220);
      await tick();
      expect(hovered).toEqual(["value"]);
      if (process.env.YORE_TEXT_SCREENSHOT)
        await Bun.write(process.env.YORE_TEXT_SCREENSHOT + ".hover.png", await capture());
      host.host.renderer.textInput({ type: "data-tip-link" });
      expect(tipLinks).toEqual([3]);
      const linkX = hoverCaret.left + 12;
      const linkY = hoverCaret.bottom + 12 * 1.3 * 3 + 24;
      root.pointer({ type: "move", x: linkX, y: linkY, pointerId: 31 });
      expect(hovered).toEqual(["value"]);
      root.pointer({
        type: "down",
        x: linkX,
        y: linkY,
        pointerId: 31,
        button: 0,
      });
      root.pointer({
        type: "up",
        x: linkX,
        y: linkY,
        pointerId: 31,
        button: 0,
      });
      expect(tipLinks).toEqual([3, 3]);
      root.pointerLeave(31);
      expect(hovered).toEqual(["value", null]);
      root.pointer({
        type: "move",
        x: hoverCaret.left + 2,
        y: (hoverCaret.top + hoverCaret.bottom) / 2,
        pointerId: 31,
      });
      editor.doc("replacement");
      await tick();
      await Bun.sleep(220);
      expect(hovered).toEqual(["value", null]);
      editor.doc("one two three\nnext line\nlast").setSelection({ line: 1, col: 6 });
      await tick();
      const wordCaret = required(editor.caretBounds(), "scripts/native/text-editing.test.ts:472");
      const wordX = wordCaret.left + 1,
        wordY = (wordCaret.top + wordCaret.bottom) / 2;
      const clickWord = () => {
        root.pointer({
          type: "down",
          x: wordX,
          y: wordY,
          pointerId: 32,
          button: 0,
        });
        root.pointer({
          type: "up",
          x: wordX,
          y: wordY,
          pointerId: 32,
          button: 0,
        });
      };
      clickWord();
      clickWord();
      await tick();
      expect(editor.selectionRange()).toEqual({
        from: { line: 1, col: 5 },
        to: { line: 1, col: 8 },
      });
      clickWord();
      await tick();
      expect(editor.selectionRange()).toEqual({
        from: { line: 1, col: 1 },
        to: { line: 2, col: 1 },
      });
      await tick();
      if (process.env.YORE_TEXT_SCREENSHOT)
        await Bun.write(`${process.env.YORE_TEXT_SCREENSHOT}.line-selection.png`, await capture());
      editor.doc("first\r\n\r\nlast").setSelection({ line: 1, col: 1 });
      await tick();
      host.host.renderer.textInput({
        type: "key",
        key: "a",
        modifiers: { ...modifiers, meta: true },
        platform: "mac",
      });
      expect(editor.selectionRange()).toEqual({
        from: { line: 1, col: 1 },
        to: { line: 3, col: 5 },
      });
      await tick();
      if (process.env.YORE_TEXT_SCREENSHOT)
        await Bun.write(`${process.env.YORE_TEXT_SCREENSHOT}.blank-selection.png`, await capture());
      editor.doc("").setSelection({ line: 1, col: 1 });
      await tick();
      host.host.renderer.textInput({ type: "text", text: "(" });
      expect(editor.getValue()).toBe("()");
      expect(editor.getSelection()).toEqual({ line: 1, col: 2 });
      host.host.renderer.textInput({ type: "text", text: "name" });
      host.host.renderer.textInput({ type: "text", text: ")" });
      expect(editor.getValue()).toBe("(name)");
      expect(editor.getSelection()).toEqual({ line: 1, col: 7 });
      host.host.renderer.textInput({ type: "text", text: "[" });
      host.host.renderer.textInput({
        type: "key",
        key: "Backspace",
        modifiers: { shift: false, alt: false, ctrl: false, meta: false },
      });
      expect(editor.getValue()).toBe("(name)");
      editor
        .doc("Console.print([1, 2])\n([)]")
        .breakpoints(null)
        .codeActions(null)
        .executionLine(null)
        .separators([])
        .foldRanges(null)
        .setSelection({ line: 1, col: 14 });
      await tick();
      if (process.env.YORE_TEXT_SCREENSHOT)
        await Bun.write(`${process.env.YORE_TEXT_SCREENSHOT}.brackets.png`, await capture());
      expect(editor.getValue()).toBe("Console.print([1, 2])\n([)]");
      editor.doc("abcdef\nx\nuvwxyz").setSelection({ line: 1, col: 3 });
      await tick();
      const rectangleStart = required(
        editor.caretBounds(),
        "scripts/native/text-editing.test.ts:552",
      );
      editor.setSelection({ line: 3, col: 5 });
      await tick();
      const rectangleEnd = required(
        editor.caretBounds(),
        "scripts/native/text-editing.test.ts:555",
      );
      const rectangleModifiers = {
        shift: false,
        ctrl: false,
        alt: true,
        meta: false,
      };
      root.pointer({
        type: "down",
        x: rectangleStart.left + 0.1,
        y: (rectangleStart.top + rectangleStart.bottom) / 2,
        button: 0,
        pointerId: 33,
        modifiers: rectangleModifiers,
      });
      root.pointer({
        type: "move",
        x: rectangleEnd.left + 0.1,
        y: (rectangleEnd.top + rectangleEnd.bottom) / 2,
        buttons: 1,
        pointerId: 33,
        modifiers: rectangleModifiers,
      });
      root.pointer({
        type: "up",
        x: rectangleEnd.left,
        y: rectangleEnd.top,
        button: 0,
        pointerId: 33,
        modifiers: rectangleModifiers,
      });
      await tick();
      if (process.env.YORE_TEXT_SCREENSHOT)
        await Bun.write(`${process.env.YORE_TEXT_SCREENSHOT}.rectangle.png`, await capture());
      host.host.renderer.textInput({ type: "text", text: "X" });
      expect(editor.getValue()).toBe("abXef\nxX\nuvXyz");
      host.host.renderer.textInput({
        type: "command",
        action: { type: "undo" },
      });
      expect(editor.getValue()).toBe("abcdef\nx\nuvwxyz");
      editor
        .doc(Array.from({ length: 100 }, (_, i) => `Line ${String(i + 1)}`).join("\n"))
        .setSelection({ line: 1, col: 1 });
      await tick();
      const dragStart = required(editor.caretBounds(), "scripts/native/text-editing.test.ts:600");
      const dragBox = editor.measure();
      const dragX = dragStart.left + 1,
        dragY = dragBox.bottom + 60;
      root.pointer({
        type: "down",
        x: dragX,
        y: (dragStart.top + dragStart.bottom) / 2,
        button: 0,
        pointerId: 34,
      });
      root.pointer({
        type: "move",
        x: dragX,
        y: dragY,
        buttons: 1,
        pointerId: 34,
      });
      const firstDragLine = editor.getSelection().line;
      for (let frame = 0; frame < 8; frame++) {
        await Bun.sleep(20);
        await tick();
      }
      expect(editor.getSelection().line).toBeGreaterThan(firstDragLine);
      root.pointer({
        type: "up",
        x: dragX,
        y: dragY,
        button: 0,
        pointerId: 34,
      });
      const stoppedSelection = editor.selectionRange();
      for (let frame = 0; frame < 4; frame++) {
        await Bun.sleep(20);
        await tick();
      }
      expect(editor.selectionRange()).toEqual(stoppedSelection);
      if (process.env.YORE_TEXT_SCREENSHOT)
        await Bun.write(`${process.env.YORE_TEXT_SCREENSHOT}.autoscroll.png`, await capture());
      editor.setSelection({ line: 1, col: 1 });
      await tick();
      const composeStart = required(
        editor.caretBounds(),
        "scripts/native/text-editing.test.ts:641",
      );
      root.pointer({
        type: "down",
        x: composeStart.left + 10,
        y: (composeStart.top + composeStart.bottom) / 2,
        button: 0,
        pointerId: 35,
      });
      root.pointer({
        type: "move",
        x: dragX,
        y: dragY,
        buttons: 1,
        pointerId: 35,
      });
      host.host.renderer.textInput({
        type: "preedit",
        text: "pending",
        start: 7,
        length: 0,
      });
      for (let frame = 0; frame < 4; frame++) {
        await Bun.sleep(20);
        await tick();
      }
      expect(host.host.renderer.editingTarget()?.composing).toBe(true);
      host.host.renderer.textInput({ type: "cancel-composition" });
      root.pointer({ type: "cancel", x: dragX, y: dragY, pointerId: 35 });
      editor.doc("first\r\nsecond\r\nthird").setSelection({ line: 2, col: 4 });
      await tick();
      const lineKey = (key: string, keys = { ...modifiers, meta: true }) => {
        const sample = {
          key,
          code: key,
          keyCode: 0,
          location: 0,
          repeat: false,
          ...keys,
          inText: true,
          composing: false,
          preventDefault() {},
          consume() {},
        };
        const result = host.keyboard.dispatch({ ...sample, kind: "down" });
        host.keyboard.dispatch({ ...sample, kind: "up" });
        return result;
      };
      editor.doc("one\r\ntwo\r\nthree").setSelection({ line: 1, col: 1 });
      await tick();
      lineKey("g", { ...modifiers, meta: true, alt: true });
      host.host.renderer.textInput({ type: "text", text: "3:2" });
      await tick();
      expect(editor.getValue()).toBe("one\r\ntwo\r\nthree");
      if (process.env.YORE_TEXT_SCREENSHOT)
        await Bun.write(`${process.env.YORE_TEXT_SCREENSHOT}.go-to-line.png`, await capture());
      lineKey("Enter", modifiers);
      expect(editor.getSelection()).toEqual({ line: 3, col: 3 });
      expect(editor.getValue()).toBe("one\r\ntwo\r\nthree");
      lineKey("g", { ...modifiers, meta: true, alt: true });
      host.host.renderer.textInput({ type: "preedit", text: "1", start: 1, length: 0 });
      lineKey("Enter", modifiers);
      expect(editor.getSelection()).toEqual({ line: 3, col: 3 });
      host.host.renderer.textInput({ type: "text", text: "1" });
      lineKey("Enter", modifiers);
      expect(editor.getSelection()).toEqual({ line: 1, col: 1 });
      const indentationSource = '{\r\n"nested": {\r\n"value": 1\r\n}\r\n}';
      editor.doc(indentationSource).language("json");
      await tick();
      host.host.renderer.textInput({ type: "select", anchor: 0, focus: indentationSource.length });
      lineKey("\\", { ...modifiers, meta: true, alt: true });
      const indentationDeadline = performance.now() + 3000;
      while (editor.getValue() === indentationSource) {
        if (performance.now() > indentationDeadline)
          throw new Error("Native indentation did not settle");
        await Bun.sleep(5);
        await tick();
      }
      expect(editor.getValue()).toBe('{\r\n  "nested": {\r\n    "value": 1\r\n  }\r\n}');
      await tick();
      if (process.env.YORE_TEXT_SCREENSHOT)
        await Bun.write(`${process.env.YORE_TEXT_SCREENSHOT}.indentation.png`, await capture());
      editor.undo();
      expect(editor.getValue()).toBe(indentationSource);
      editor.language(null);
      editor.doc("abcdef").setSelection({ line: 1, col: 1 });
      await tick();
      lineKey("ArrowRight", modifiers);
      lineKey("ArrowRight", modifiers);
      lineKey("ArrowRight", modifiers);
      await tick();
      expect(editor.getSelection()).toEqual({ line: 1, col: 4 });
      lineKey("u");
      expect(editor.getSelection()).toEqual({ line: 1, col: 1 });
      lineKey("u", { ...modifiers, meta: true, shift: true });
      expect(editor.getSelection()).toEqual({ line: 1, col: 4 });
      expect(editor.getValue()).toBe("abcdef");
      editor.doc("abc").setSelection({ line: 1, col: 1 });
      await tick();
      host.host.renderer.textInput({ type: "text", text: "X" });
      editor.setSelection({ line: 1, col: 5 });
      expect(lineKey("u").nativeDefault).toBe("suppress");
      expect(editor.getValue()).toBe("Xabc");
      expect(editor.getSelection()).toEqual({ line: 1, col: 2 });
      lineKey("u");
      expect(editor.getValue()).toBe("abc");
      lineKey("u", { ...modifiers, meta: true, shift: true });
      expect(editor.getValue()).toBe("Xabc");
      expect(editor.getSelection()).toEqual({ line: 1, col: 2 });
      lineKey("u", { ...modifiers, meta: true, shift: true });
      expect(editor.getSelection()).toEqual({ line: 1, col: 5 });
      await tick();
      if (process.env.YORE_TEXT_SCREENSHOT)
        await Bun.write(
          `${process.env.YORE_TEXT_SCREENSHOT}.selection-history.png`,
          await capture(),
        );
      editor.doc("first\r\nsecond\r\nthird").setSelection({ line: 2, col: 4 });
      await tick();
      // Exercise the shared keyboard broker, not direct editing commands:
      // ordinary Tab indents, while Escape then Tab leaves the editor.
      const beforeTab = editor.getValue();
      lineKey("Tab", modifiers);
      expect(editor.getValue()).not.toBe(beforeTab);
      editor.undo();
      expect(editor.getValue()).toBe(beforeTab);
      lineKey("Escape", modifiers);
      expect(lineKey("Tab", { ...modifiers, shift: true }).nativeDefault).toBe("suppress");
      await tick();
      expect(input.textSelection()).toMatchObject({ start: 0, end: input.getValue().length });
      host.host.renderer.textInput({ type: "text", text: "tab destination" });
      expect(input.getValue()).toBe("tab destination");
      editor.focus();
      lineKey("m", { ...modifiers, alt: true, shift: true });
      lineKey("Tab", { ...modifiers, shift: true });
      host.host.renderer.textInput({ type: "text", text: "persistent tab mode" });
      expect(input.getValue()).toBe("persistent tab mode");
      editor.focus();
      lineKey("Tab", { ...modifiers, shift: true });
      host.host.renderer.textInput({ type: "text", text: "still enabled" });
      expect(input.getValue()).toBe("still enabled");
      editor.focus();
      lineKey("m", { ...modifiers, alt: true, shift: true });
      expect(editor.getValue()).toBe(beforeTab);
      if (process.env.YORE_TEXT_SCREENSHOT)
        await Bun.write(`${process.env.YORE_TEXT_SCREENSHOT}.focus.png`, await capture());
      lineKey("Tab", modifiers);
      await tick();
      expect(host.host.renderer.tree(win.frameId()).focus).toBe(editor.id);
      expect(editor.getValue()).not.toBe(beforeTab);
      editor.undo();
      editor.doc("one\r\ntwo").setSelection({ line: 1, col: 1 });
      lineKey("Tab", modifiers);
      expect(editor.getSelection()).toEqual({ line: 1, col: 3 });
      host.host.renderer.textInput({ type: "text", text: "X" });
      expect(editor.getValue()).toBe("  Xone\r\ntwo");
      editor.doc("<b>one</b>\r\n<p>two</p>").language("html").setSelection({ line: 1, col: 1 });
      await tick();
      lineKey("/");
      expect(editor.getValue()).toBe("<!-- <b>one</b> -->\r\n<p>two</p>");
      if (process.env.YORE_TEXT_SCREENSHOT)
        await Bun.write(`${process.env.YORE_TEXT_SCREENSHOT}.comments.png`, await capture());
      editor.undo();
      expect(editor.getValue()).toBe("<b>one</b>\r\n<p>two</p>");
      editor.doc(beforeTab).language("wren").setSelection({ line: 2, col: 4 });
      await tick();
      expect(lineKey("Backspace").nativeDefault).toBe("suppress");
      expect(editor.getValue()).toBe("first\r\nond\r\nthird");
      editor.undo();
      expect(editor.getSelection()).toEqual({ line: 2, col: 4 });
      expect(lineKey("Delete").nativeDefault).toBe("suppress");
      expect(editor.getValue()).toBe("first\r\nsec\r\nthird");
      editor.undo();
      expect(editor.getValue()).toBe("first\r\nsecond\r\nthird");
      expect(editor.getSelection()).toEqual({ line: 2, col: 4 });
      editor.doc("abcdef\r\nx\r\nuvwxyz").setSelection({ line: 1, col: 5 });
      await tick();
      const addCursor = { ...modifiers, meta: true, alt: true };
      lineKey("ArrowDown", addCursor);
      lineKey("ArrowDown", addCursor);
      expect(editor.getSelection()).toEqual({ line: 3, col: 5 });
      await tick();
      if (process.env.YORE_TEXT_SCREENSHOT)
        await Bun.write(
          `${process.env.YORE_TEXT_SCREENSHOT}.cursor-shortcuts.png`,
          await capture(),
        );
      host.host.renderer.textInput({ type: "text", text: "X" });
      expect(editor.getValue()).toBe("abcdXef\r\nxX\r\nuvwxXyz");
      editor.undo();
      lineKey("Escape", modifiers);
      host.host.renderer.textInput({ type: "text", text: "Y" });
      expect(editor.getValue()).toBe("abcdef\r\nx\r\nuvwxYyz");
      const wrappedCursorSource = "abcdef ".repeat(24) + "\nuvwxyz";
      editor.doc(wrappedCursorSource).lineWrap().setSelection({ line: 1, col: 5 });
      await tick();
      const wrappedSurface = activeTree.editor(editor.id);
      const firstRow = required(editor.caretBounds(), "scripts/native/text-editing.test.ts:837");
      let wrapOffset = 0;
      let wrapLow = 1,
        wrapHigh = wrappedCursorSource.indexOf("\n") - 1;
      while (wrapLow <= wrapHigh) {
        const offset = Math.floor((wrapLow + wrapHigh) / 2);
        wrappedSurface.apply({
          type: "select-ranges",
          ranges: [{ anchor: offset, focus: offset, bidi: { level: 0, association: 1 } }],
          primary: 0,
        });
        await tick();
        if (
          required(editor.caretBounds(), "scripts/native/text-editing.test.ts:849").top >
          firstRow.top + 1
        ) {
          wrapOffset = offset;
          wrapHigh = offset - 1;
        } else wrapLow = offset + 1;
      }
      expect(wrapOffset).toBeGreaterThan(0);
      wrappedSurface.apply({
        type: "select-ranges",
        ranges: [{ anchor: wrapOffset, focus: wrapOffset, bidi: { level: 0, association: -1 } }],
        primary: 0,
      });
      await tick();
      const wrapEnd = required(editor.caretBounds(), "scripts/native/text-editing.test.ts:861");
      expect(wrapEnd.top).toBeCloseTo(firstRow.top, 3);
      for (const type of ["down", "up"] as const)
        root.pointer({
          type,
          x: wrapEnd.left - 1,
          y: (wrapEnd.top + wrapEnd.bottom) / 2,
          pointerId: 88,
          button: 0,
        });
      await tick();
      expect(editor.getSelection()).toEqual({ line: 1, col: wrapOffset + 1 });
      expect(
        required(editor.caretBounds(), "scripts/native/text-editing.test.ts:873").top,
      ).toBeCloseTo(firstRow.top, 3);
      editor.setSelection({ line: 1, col: 5 });
      lineKey("ArrowDown", addCursor);
      expect(editor.getSelection()).toEqual({ line: 2, col: 5 });
      host.host.renderer.textInput({ type: "text", text: "Z" });
      expect(editor.getValue()).toBe("abcdZef " + "abcdef ".repeat(23) + "\nuvwxZyz");
      editor.doc("aa\r\nbb\r\ncc").setSelection({ line: 2, col: 2 });
      await tick();
      lineKey("ArrowUp", { ...modifiers, alt: true });
      expect(editor.getValue()).toBe("bb\r\naa\r\ncc");
      expect(editor.getSelection()).toEqual({ line: 1, col: 2 });
      lineKey("ArrowDown", { ...modifiers, alt: true, shift: true });
      expect(editor.getValue()).toBe("bb\r\nbb\r\naa\r\ncc");
      expect(editor.getSelection()).toEqual({ line: 2, col: 2 });
      editor.undo();
      editor.undo();
      expect(editor.getValue()).toBe("aa\r\nbb\r\ncc");
      expect(editor.getSelection()).toEqual({ line: 2, col: 2 });
      const deleteLines = { ...modifiers, meta: true, shift: true };
      lineKey("K", deleteLines);
      expect(editor.getValue()).toBe("aa\r\ncc");
      expect(editor.getSelection()).toEqual({ line: 2, col: 2 });
      editor.undo();
      expect(editor.getValue()).toBe("aa\r\nbb\r\ncc");
      editor.doc("abcdef ".repeat(24) + "\r\nuvwxyz").setSelection({ line: 1, col: 5 });
      await tick();
      lineKey("K", deleteLines);
      expect(editor.getValue()).toBe("uvwxyz");
      expect(editor.getSelection()).toEqual({ line: 1, col: 5 });
      editor.doc("foo food foo FOO foo").lineWrap(false).setSelection({ line: 1, col: 11 });
      await tick();
      lineKey("d");
      lineKey("d");
      lineKey("d");
      host.host.renderer.textInput({ type: "text", text: "bar" });
      expect(editor.getValue()).toBe("bar food bar FOO bar");
      editor.undo();
      expect(editor.getSelection()).toEqual({ line: 1, col: 13 });
      editor.doc("foo\n" + "other\n".repeat(50) + "foo").setSelection({ line: 1, col: 2 });
      await tick();
      lineKey("d");
      lineKey("d");
      await tick();
      await capture();
      expect(editor.getSelection()).toEqual({ line: 1, col: 4 });
      expect(
        required(editor.caretBounds(), "scripts/native/text-editing.test.ts:918").bottom,
      ).toBeLessThan(editor.measure().top);
      if (process.env.YORE_TEXT_SCREENSHOT)
        await Bun.write(`${process.env.YORE_TEXT_SCREENSHOT}.occurrences.png`, await capture());
      expect(
        required(editor.caretBounds(), "scripts/native/text-editing.test.ts:921").bottom,
      ).toBeLessThan(editor.measure().top);
      editor.doc("abc\r\ndef").setSelection({ line: 2, col: 2 });
      await tick();
      const control = { ...modifiers, ctrl: true };
      lineKey("a", control);
      expect(editor.getSelection()).toEqual({ line: 2, col: 1 });
      lineKey("f", control);
      await tick();
      expect(editor.getSelection()).toEqual({ line: 2, col: 2 });
      lineKey("e", control);
      expect(editor.getSelection()).toEqual({ line: 2, col: 4 });
      lineKey("h", control);
      expect(editor.getValue()).toBe("abc\r\nde");
      editor.undo();
      let clipboardReads = 0;
      // Route verification uses a controlled service result, not the user's
      // clipboard and not evidence of OS clipboard acceptance.
      const clipboard = spyOn(host.window, "readClipboardText").mockImplementation(() => {
        clipboardReads++;
        return "clipboard sentinel";
      });
      try {
        lineKey("v", control);
        expect(clipboardReads).toBe(0);
        expect(editor.getValue()).toBe("abc\r\ndef");
        lineKey("v");
        expect(clipboardReads).toBe(1);
        expect(editor.getValue()).toContain("clipboard sentinel");
        editor.doc("read only source").readOnly(true);
        await tick();
        lineKey("a");
        const writes: string[] = [];
        const write = spyOn(host.window, "writeClipboardText").mockImplementation((text) => {
          writes.push(text);
          return true;
        });
        try {
          lineKey("x");
          lineKey("v");
          expect(clipboardReads).toBe(1);
          expect(writes).toEqual([]);
          expect(editor.getValue()).toBe("read only source");
          lineKey("c");
          expect(writes).toEqual(["read only source"]);
          editor.openSearch();
          lineKey("a");
          lineKey("v");
          expect(clipboardReads).toBe(2);
          expect(activeTree.editor(editor.id).apply({ type: "read" }).search.query.text).toBe(
            "clipboard sentinel",
          );
          expect(editor.getValue()).toBe("read only source");
          lineKey("Escape", modifiers);
        } finally {
          write.mockRestore();
          editor.readOnly(false);
          await tick();
        }
      } finally {
        clipboard.mockRestore();
      }
      editor.doc("{\r\n  [1, 2]\r\n}").language("json").setSelection({ line: 1, col: 1 });
      lineKey("\\", { ...modifiers, meta: true, shift: true });
      expect(editor.getSelection()).toEqual({ line: 3, col: 2 });
      await tick();
      const bracketCaret = required(
        editor.caretBounds(),
        "scripts/native/text-editing.test.ts:986",
      );
      // commandLine() adds a frame on main; caret geometry starts at the
      // editor content box, inside that border.
      expect(bracketCaret.top).toBeCloseTo(
        editor.measure().top + 1 + 4 + 2 * bracketCaret.height,
        3,
      );
      if (process.env.YORE_TEXT_SCREENSHOT)
        await Bun.write(`${process.env.YORE_TEXT_SCREENSHOT}.bracket-jump.png`, await capture());
      lineKey("\\", { ...modifiers, meta: true, shift: true });
      expect(editor.getSelection()).toEqual({ line: 1, col: 1 });
      expect(editor.getValue()).toBe("{\r\n  [1, 2]\r\n}");
      editor.doc('{"a":[1,2]}').language("json").setSelection({ line: 1, col: 7 });
      lineKey("i");
      expect(editor.selectionRange()).toEqual({
        from: { line: 1, col: 7 },
        to: { line: 1, col: 8 },
      });
      lineKey("i");
      expect(editor.selectionRange()).toEqual({
        from: { line: 1, col: 6 },
        to: { line: 1, col: 11 },
      });
      await tick();
      if (process.env.YORE_TEXT_SCREENSHOT)
        await Bun.write(
          `${process.env.YORE_TEXT_SCREENSHOT}.parent-selection.png`,
          await capture(),
        );
      editor
        .doc("[" + Array(5000).fill('{"a":1}').join(",") + "]")
        .setSelection({ line: 1, col: 7 });
      lineKey("i");
      lineKey("i");
      const structuralSurface = host.host.renderer.tree(win.frameId()).editor(editor.id);
      expect(structuralSurface.apply({ type: "read" }).syntaxPending).toBe(true);
      const structuralDeadline = performance.now() + 3000;
      while (structuralSurface.apply({ type: "read" }).syntaxPending) {
        if (performance.now() > structuralDeadline)
          throw new Error("Native structural syntax did not settle");
        await Bun.sleep(5);
      }
      expect(editor.selectionRange()).toEqual({
        from: { line: 1, col: 3 },
        to: { line: 1, col: 8 },
      });
      editor.doc('{"a":[1,2]}').language("json").setSelection({ line: 1, col: 6 });
      lineKey("ArrowRight", { ...modifiers, meta: false, ctrl: true });
      expect(editor.getSelection()).toEqual({ line: 1, col: 11 });
      lineKey("ArrowLeft", { ...modifiers, meta: false, ctrl: true, shift: true });
      expect(editor.selectionRange()).toEqual({
        from: { line: 1, col: 6 },
        to: { line: 1, col: 11 },
      });
      await tick();
      if (process.env.YORE_TEXT_SCREENSHOT)
        await Bun.write(`${process.env.YORE_TEXT_SCREENSHOT}.syntax-move.png`, await capture());
      editor
        .doc("var board = [1, 2]\ntrue false")
        .language("wren")
        .setSelection({ line: 1, col: 1 });
      lineKey("ArrowRight", { ...modifiers, meta: false, ctrl: true });
      expect(editor.getSelection()).toEqual({ line: 1, col: 4 });
      lineKey("ArrowRight", { ...modifiers, meta: false, ctrl: true });
      expect(editor.getSelection()).toEqual({ line: 1, col: 15 });
      lineKey("ArrowLeft", { ...modifiers, meta: false, ctrl: true, shift: true });
      expect(editor.selectionRange()).toEqual({
        from: { line: 1, col: 14 },
        to: { line: 1, col: 15 },
      });
      await tick();
      if (process.env.YORE_TEXT_SCREENSHOT)
        await Bun.write(
          `${process.env.YORE_TEXT_SCREENSHOT}.wren-syntax-move.png`,
          await capture(),
        );
      editor.doc("short").setSelection({ line: 1, col: 6 });
      await tick();
      const shortCaret = required(editor.caretBounds(), "scripts/native/text-editing.test.ts:1064");
      editor.doc("W".repeat(300)).setSelection({ line: 1, col: 301 });
      await tick();
      editor.doc("short").setSelection({ line: 1, col: 6 });
      await tick();
      expect(editor.caretBounds()).toEqual(shortCaret);
      editor.doc(Array(20).fill("line").join("\n")).setSelection({ line: 20, col: 5 });
      await tick();
      win.setGeometry({ height: 600 });
      await tick();
      const resizedCaret = required(
        editor.caretBounds(),
        "scripts/native/text-editing.test.ts:1074",
      );
      expect(resizedCaret.top).toBeCloseTo(
        editor.measure().top + 1 + 4 + 19 * resizedCaret.height,
        3,
      );
      win.setGeometry({ height: 300 });
      await tick();
      const pendingCommentSource =
        "<script>\r\n" + "const value = 1;\r\n".repeat(1200) + "</script>";
      editor.doc(pendingCommentSource).language("html").setSelection({ line: 2, col: 1 });
      lineKey("/");
      expect(editor.getValue()).toBe(pendingCommentSource);
      const commentSurface = host.host.renderer.tree(win.frameId()).editor(editor.id);
      expect(commentSurface.apply({ type: "read" }).syntaxPending).toBe(true);
      const commentDeadline = performance.now() + 3000;
      while (commentSurface.apply({ type: "read" }).syntaxPending) {
        if (performance.now() > commentDeadline)
          throw new Error("Native pending comment did not settle");
        await Bun.sleep(5);
        await tick();
      }
      const commentedSource = "<script>\r\n// " + pendingCommentSource.slice(10);
      expect(editor.getValue()).toBe(commentedSource);
      expect(changes.at(-1)).toBe(commentedSource);
      expect(editor.getSelection()).toEqual({ line: 2, col: 4 });
      if (process.env.YORE_TEXT_SCREENSHOT)
        await Bun.write(`${process.env.YORE_TEXT_SCREENSHOT}.pending-comment.png`, await capture());
      editor.undo();
      expect(editor.getValue()).toBe(pendingCommentSource);
      const centeredSource = Array.from({ length: 300 }, (_, i) =>
        i === 200 ? "W".repeat(32) : "x",
      ).join("\n");
      const centeredShape = spyOn(commentSurface.text, "editingLayout");
      try {
        editor
          .doc(centeredSource)
          .language(null)
          .textAlign("center")
          .setSelection({ line: 1, col: 1 });
        await tick();
        expect(centeredShape.mock.calls.some(([value]) => value === centeredSource)).toBe(true);
        expect(editor.getValue()).toBe(centeredSource);
        if (process.env.YORE_TEXT_SCREENSHOT)
          await Bun.write(`${process.env.YORE_TEXT_SCREENSHOT}.centered.png`, await capture());
      } finally {
        centeredShape.mockRestore();
      }
      editor.textAlign("left");
      const largeSource = 'var value = "large syntax verification" // comment\r\n'.repeat(500);
      editor.doc(largeSource).language("wren").setSelection({ line: 1, col: 1 });
      await tick();
      const syntaxSurface = host.host.renderer.tree(win.frameId()).editor(editor.id);
      const syntaxDeadline = performance.now() + 3000;
      while (syntaxSurface.apply({ type: "read" }).syntaxPending) {
        if (performance.now() > syntaxDeadline)
          throw new Error("Native syntax worker did not settle");
        await Bun.sleep(5);
        await tick();
      }
      expect(syntaxSurface.apply({ type: "read" }).syntax.length).toBeGreaterThan(1000);
      expect(editor.getValue()).toBe(largeSource);
      expect(editor.getSelection()).toEqual({ line: 1, col: 1 });
      if (process.env.YORE_TEXT_SCREENSHOT)
        await Bun.write(`${process.env.YORE_TEXT_SCREENSHOT}.worker-syntax.png`, await capture());
      const resolveColor = required(
        syntaxSurface.colorFor,
        "scripts/native/text-editing.test.ts:1138",
      );
      let syntaxColorLookups = 0;
      syntaxSurface.colorFor = (color) => {
        syntaxColorLookups++;
        return resolveColor(color);
      };
      const hoverStart = performance.now();
      for (let i = 0; i < 20; i++)
        syntaxSurface.hover({
          x: syntaxSurface.box.left + 200,
          y: syntaxSurface.box.top + 15,
        });
      syntaxSurface.hover(null);
      syntaxSurface.colorFor = resolveColor;
      expect(syntaxColorLookups).toBeLessThan(100);
      if (process.env.YORE_EDITOR_PROFILE)
        console.log(
          JSON.stringify({
            operation: "unchanged-native-hover",
            samples: 20,
            elapsedMs: performance.now() - hoverStart,
            syntaxColorLookups,
          }),
        );
      editor.highlights([{ line: 1, col: 1, endCol: 4, kind: "read" }]);
      await tick();
      editor.setSelection({ line: 499, col: 5 });
      await tick();
      editor.setSelection({ line: 1, col: 1 });
      await tick();
      const shape = spyOn(syntaxSurface.text, "editingLayout");
      syntaxSurface.colorFor = (color) =>
        "token" in color && color.token === "accent" && color.opacity === 0.12
          ? syntaxSurface.kit.Color4f(1, 0, 0, 0.12)
          : resolveColor(color);
      try {
        syntaxSurface.hover({ x: syntaxSurface.box.left + 200, y: syntaxSurface.box.top + 15 });
        // Only the strut and visible block materialize on a palette change.
        // An offscreen block must use the new palette when later requested.
        expect(shape).toHaveBeenCalledTimes(2);
        editor.setSelection({ line: 499, col: 5 });
        await tick();
        expect(
          shape.mock.calls.some(
            ([value]) => value.startsWith("var value") && value.split("\n").length < 128,
          ),
        ).toBe(true);
      } finally {
        syntaxSurface.hover(null);
        syntaxSurface.colorFor = resolveColor;
        shape.mockRestore();
      }
      editor.highlights([]);
      await tick();
      editor.setSelection({ line: 499, col: 5 });
      await tick();
      const gutterCaret = spyOn(SkiaEditorParagraphs.prototype, "caret");
      const gutterText = spyOn(syntaxSurface.text, "draw");
      try {
        const gutterCapture = await capture();
        if (process.env.YORE_TEXT_SCREENSHOT)
          await Bun.write(`${process.env.YORE_TEXT_SCREENSHOT}.visible-gutter.png`, gutterCapture);
        expect(gutterCaret.mock.calls.length).toBeGreaterThan(0);
        expect(gutterCaret.mock.calls.length).toBeLessThan(150);
        const labels = gutterText.mock.calls.map((call) => call[1]);
        expect(labels).toContain("499");
        expect(labels).not.toContain("1");
      } finally {
        gutterCaret.mockRestore();
        gutterText.mockRestore();
      }
      syntaxSurface.apply({ type: "select", anchor: 0, focus: largeSource.length });
      const selectionCaret = spyOn(SkiaEditorParagraphs.prototype, "caret");
      const selectionGeometry = spyOn(SkiaEditorParagraphs.prototype, "ranges");
      try {
        const selectedCapture = await capture();
        if (process.env.YORE_TEXT_SCREENSHOT)
          await Bun.write(
            `${process.env.YORE_TEXT_SCREENSHOT}.large-selection.png`,
            selectedCapture,
          );
        expect(selectionCaret.mock.calls.length).toBeLessThan(250);
        expect(selectionGeometry.mock.calls.length).toBeGreaterThan(0);
        expect(
          selectionGeometry.mock.calls.every(([from, to]) => to - from < largeSource.length / 2),
        ).toBe(true);
        selectionGeometry.mockClear();
        syntaxSurface.hover({ x: syntaxSurface.box.left + 200, y: syntaxSurface.box.top + 15 });
        expect(selectionGeometry).not.toHaveBeenCalled();
      } finally {
        syntaxSurface.hover(null);
        selectionCaret.mockRestore();
        selectionGeometry.mockRestore();
      }
      editor.setSelection({ line: 499, col: 5 });
      await tick();
      const editedBlock = spyOn(syntaxSurface.text, "editingLayout");
      const editStarted = performance.now();
      try {
        host.host.renderer.textInput({ type: "text", text: "X" });
        await tick();
        const shapedUnits = editedBlock.mock.calls.reduce((sum, call) => sum + call[0].length, 0);
        expect(shapedUnits).toBeGreaterThan(0);
        expect(shapedUnits).toBeLessThan(largeSource.length / 2);
        expect(editor.getSelection()).toEqual({ line: 499, col: 6 });
        if (process.env.YORE_EDITOR_PROFILE)
          console.log(
            JSON.stringify({
              operation: "native-last-block-edit",
              shapedUnits,
              documentUnits: largeSource.length,
              elapsedMs: performance.now() - editStarted,
            }),
          );
        if (process.env.YORE_TEXT_SCREENSHOT)
          await Bun.write(
            `${process.env.YORE_TEXT_SCREENSHOT}.last-block-edit.png`,
            await capture(),
          );
      } finally {
        editedBlock.mockRestore();
      }
      editor.undo();
      expect(editor.getValue()).toBe(largeSource);
      editor.setSelection({ line: 1, col: 1 });
      await tick();
      host.host.renderer.textInput({ type: "text", text: "// prefix\r\n" });
      const pendingSyntax = syntaxSurface.apply({ type: "read" });
      expect(pendingSyntax.syntaxPending).toBe(true);
      expect(pendingSyntax.syntax.length).toBeGreaterThan(1000);
      expect(editor.getValue()).toBe("// prefix\r\n" + largeSource);
      editor.undo();
      expect(syntaxSurface.apply({ type: "read" }).syntax.length).toBeGreaterThan(1000);
      expect(editor.getValue()).toBe(largeSource);
      host.host.renderer.textInput({ type: "text", text: "call\r\n" });
      editor.setSelection({ line: 1, col: 5 });
      expect(syntaxSurface.apply({ type: "read" }).syntaxPending).toBe(true);
      host.host.renderer.textInput({ type: "text", text: "(" });
      expect(editor.getValue()).toBe("call()\r\n" + largeSource);
      editor.undo();
      expect(editor.getValue()).toBe("call\r\n" + largeSource);
      editor
        .doc("var value = unknown")
        .dataTips(false)
        .dataTip(null)
        .diagnostics([
          { line: 1, col: 13, endCol: 20, severity: "error", message: "Unknown variable: unknown" },
          { line: 1, col: 13, endCol: 20, severity: "warning", message: "Declare it before use" },
        ]);
      editor.setSelection({ line: 1, col: 15 });
      await tick();
      const diagnosticCaret = required(
        editor.caretBounds(),
        "scripts/native/text-editing.test.ts:1289",
      );
      root.pointer({
        type: "move",
        x: diagnosticCaret.left + 2,
        y: (diagnosticCaret.top + diagnosticCaret.bottom) / 2,
        pointerId: 77,
      });
      await Bun.sleep(220);
      await tick();
      const diagnosticView = host.host.renderer
        .tree(win.frameId())
        .editor(editor.id)
        .apply({ type: "read" });
      expect(diagnosticView.dataTip?.text).toBe(
        "error: Unknown variable: unknown\nwarning: Declare it before use",
      );
      if (process.env.YORE_TEXT_SCREENSHOT)
        await Bun.write(`${process.env.YORE_TEXT_SCREENSHOT}.diagnostic.png`, await capture());
      root.pointer({ type: "move", x: 0, y: 0, pointerId: 77 });
      expect(
        host.host.renderer.tree(win.frameId()).editor(editor.id).apply({ type: "read" }).dataTip,
      ).toBeNull();
      root.pointer({
        type: "move",
        x: editor.measure().left + 8,
        y: (diagnosticCaret.top + diagnosticCaret.bottom) / 2,
        pointerId: 77,
      });
      await Bun.sleep(220);
      await tick();
      expect(
        host.host.renderer.tree(win.frameId()).editor(editor.id).apply({ type: "read" }).dataTip
          ?.text,
      ).toContain("Unknown variable");
      editor
        .diagnostics([])
        .lineWrap(false)
        .doc(
          Array.from(
            { length: 100 },
            (_, i) => `debugger line ${String(i + 1)} ${"x".repeat(200)}`,
          ).join("\n"),
        );
      editor.setSelection({ line: 1, col: 180 });
      await tick();
      expect(
        required(editor.caretBounds(), "scripts/native/text-editing.test.ts:1334").right,
      ).toBeLessThan(editor.measure().right);
      editor.executionLine(60);
      await tick();
      expect(editor.getSelection()).toEqual({ line: 1, col: 180 });
      expect(
        required(editor.caretBounds(), "scripts/native/text-editing.test.ts:1338").bottom,
      ).toBeLessThan(editor.measure().top);
      expect(
        required(editor.caretBounds(), "scripts/native/text-editing.test.ts:1339").left,
      ).toBeGreaterThan(editor.measure().right);
      await tick();
      expect(
        required(editor.caretBounds(), "scripts/native/text-editing.test.ts:1341").bottom,
      ).toBeLessThan(editor.measure().top);
      if (process.env.YORE_TEXT_SCREENSHOT)
        await Bun.write(`${process.env.YORE_TEXT_SCREENSHOT}.execution.png`, await capture());
      // Window activation is presentation; shared focus owns text and preedit.
      // Keep the original window active while a non-activating peer takes focus.
      const backgroundBytes = editor.getValue();
      const modalInput = new Input().value("Suggested");
      const modal = new Window({ frame: { name: "Non-activating input" } }).child(modalInput);
      const modalMount = host.host.environment.mount(modal);
      try {
        modal.reveal(false);
        modal.setGeometry({ left: 650, top: 100, width: 260, height: 120 });
        modal.applyFrameState({ active: false });
        modalInput.selectAll();
        await tick();
        const modalTree = host.host.renderer.tree(modal.frameId());
        expect(modalTree.active).toBe(false);
        expect(modalTree.painter.editorFocused(modalInput.id)).toBe(true);
        expect(
          host.host.renderer.textInput({ type: "preedit", text: "Name", start: 4, length: 0 }),
        ).toBe(true);
        expect(modalInput.getValue()).toBe("Suggested");
        expect(host.host.renderer.textInput({ type: "text", text: "Name" })).toBe(true);
        expect(modalInput.getValue()).toBe("Name");
        expect(editor.getValue()).toBe(backgroundBytes);
        await tick();
        if (process.env.YORE_TEXT_SCREENSHOT)
          await Bun.write(
            `${process.env.YORE_TEXT_SCREENSHOT}.inactive-input.png`,
            await capture(),
          );
      } finally {
        modalMount.dispose();
      }
      editor.executionLine(null).language(null).doc("abc אבג xyz").focus();
      await tick();
      expect(activeTree.painter.editorFocused(editor.id)).toBe(true);
      const affinitySurface = activeTree.editor(editor.id);
      editor.setSelection({ line: 1, col: 5 });
      lineKey("ArrowRight", modifiers);
      host.host.renderer.textInput({ type: "text", text: "!" });
      await tick();
      expect(editor.getValue()).toBe("abc אב!ג xyz");
      editor.undo();
      expect(editor.getValue()).toBe("abc אבג xyz");
      editor.setSelection({ line: 1, col: 5 });
      lineKey("ArrowRight", modifiers);
      lineKey("ArrowRight", modifiers);
      await tick();
      expect(editor.getSelection()).toEqual({ line: 1, col: 6 });
      if (process.env.YORE_TEXT_BIDI_SCREENSHOT)
        await Bun.write(process.env.YORE_TEXT_BIDI_SCREENSHOT, await capture());
      const copiedBidi: string[] = [];
      const clipboardWrite = spyOn(host.window, "writeClipboardText").mockImplementation((text) => {
        copiedBidi.push(text);
        return true;
      });
      try {
        editor.setSelection({ line: 1, col: 5 });
        lineKey("ArrowRight", { ...modifiers, shift: true });
        lineKey("c");
        lineKey("x");
        host.host.renderer.textInput({ type: "text", text: "X" });
        await tick();
        expect(copiedBidi).toEqual(["אב", "אב"]);
        expect(editor.getValue()).toBe("abc Xג xyz");
        editor.undo();
        editor.undo();
        expect(editor.getValue()).toBe("abc אבג xyz");
      } finally {
        clipboardWrite.mockRestore();
      }
      for (const offset of [4, 7]) {
        const positions: number[] = [];
        for (const association of [-1, 1] as const) {
          affinitySurface.apply({
            type: "select-ranges",
            ranges: [
              {
                anchor: offset,
                focus: offset,
                bidi: { level: (offset === 4) === association > 0 ? 1 : 0, association },
              },
            ],
            primary: 0,
          });
          await tick();
          const bounds = required(editor.caretBounds(), "scripts/native/text-editing.test.ts:1428");
          expect(
            required(
              required(
                host.host.renderer.editingAccessibility(),
                "scripts/native/text-editing.test.ts:1429",
              ).caret,
              "scripts/native/text-editing.test.ts:1429",
            ).left,
          ).toBe(bounds.left);
          positions.push(bounds.left);
          expect(editor.getValue()).toBe("abc אבג xyz");
        }
        expect(positions[1] - positions[0]).toBeGreaterThan(10);
      }
      editor.doc("abc אב\nג xyz");
      affinitySurface.apply({
        type: "select-ranges",
        ranges: [{ anchor: 4, focus: 4, bidi: { level: 1, association: 1 } }],
        primary: 0,
      });
      await tick();
      const rightEdge = required(editor.caretBounds(), "scripts/native/text-editing.test.ts:1442");
      for (const type of ["down", "up"] as const)
        root.pointer({
          type,
          x: rightEdge.left + 80,
          y: (rightEdge.top + rightEdge.bottom) / 2,
          pointerId: 89,
          button: 0,
        });
      await tick();
      expect(editor.getSelection()).toEqual({ line: 1, col: 5 });
      expect(
        required(editor.caretBounds(), "scripts/native/text-editing.test.ts:1453").left,
      ).toBeCloseTo(rightEdge.left, 3);
      host.host.renderer.textInput({ type: "text", text: "!" });
      await tick();
      expect(editor.getValue()).toBe("abc !אב\nג xyz");
      editor.undo();
      expect(editor.getValue()).toBe("abc אב\nג xyz");
      editor.doc("a\r\nb");
      editor.applyEdits(
        [
          { line: 1, col: 99, endLine: 1, endCol: 99, text: "X" },
          { line: 1, col: 99, endLine: 1, endCol: 99, text: "Y" },
        ],
        "Refactor",
      );
      await tick();
      expect(editor.getValue()).toBe("aXY\r\nb");
      expect(editor.history().undo.at(-1)?.label).toBe("Refactor");
      const historyBeforeInvalid = editor.history();
      expect(() =>
        editor.applyEdits([
          { line: 1, col: 1, endLine: 1, endCol: 3, text: "!" },
          { line: 1, col: 2, endLine: 1, endCol: 4, text: "?" },
        ]),
      ).toThrow("Invalid or overlapping editing changes");
      expect(editor.getValue()).toBe("aXY\r\nb");
      expect(editor.history()).toEqual(historyBeforeInvalid);
      editor.undo();
      expect(editor.getValue()).toBe("a\r\nb");
      editor
        .doc("n")
        .language(null)
        .lineNumbers(false)
        .inlayHints([{ line: 1, col: 2, label: " as Num", kind: "type", insert: " as Num" }])
        .setSelection({ line: 1, col: 1 });
      await tick();
      const hintSurface = activeTree.editor(editor.id);
      const hintX =
        hintSurface.box.left + 6 + hintSurface.text.measure("n", hintSurface.style).width + 4;
      const hintY =
        hintSurface.box.top +
        4 +
        required(editor.caretBounds(), "scripts/native/text-editing.test.ts:1491").height / 2;
      for (let click = 0; click < 2; click++) {
        hintSurface.pointer("down", hintX, hintY, false);
        hintSurface.pointer("up", hintX, hintY, false);
      }
      await tick();
      expect(editor.getValue()).toBe("n as Num");
      editor.undo();
      expect(editor.getValue()).toBe("n");
      editor.inlayHints([]).doc("abc אב\nג xyz");
      lineKey("ArrowRight", modifiers);
      mount.dispose();
      expect(host.host.renderer.editingAccessibility()).toBeNull();
      host.accessibility.update(true);
      expect(
        host.host.renderer.editingAccessibilityAction(originalAccessibility, {
          type: "select",
          anchor: 0,
          focus: 0,
        }),
      ).toBe(false);
      expect(host.host.renderer.textInput({ type: "text", text: "late" })).toBe(false);
    } finally {
      await host.dispose();
      await host.host.environment.retirement.settled();
    }
    expect(host.native.resources).toBe(0);
  },
);
