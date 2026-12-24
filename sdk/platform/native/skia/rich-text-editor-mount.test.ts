import { fixturePromise } from "../../../std/testing/promise.ts";
import { required as requireFixture } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { singleFaceFontAssets } from "../../font-assets.ts";
import { Box } from "../../../gui/internal/widgets/box.ts";
import { Window } from "../../../gui/internal/widgets/window.ts";
import { RichTextEditor } from "../../../gui/internal/widgets/rich-text-editor.ts";
import type { RichTextFailure } from "../../../gui/internal/rich-text-failure.ts";
import { createSkiaDesktopEnvironment } from "../../renderer/skia-desktop-environment.ts";
import { SkiaText } from "../../renderer/skia-text.ts";
import { themePalette } from "../../theme-palette.ts";
import { UiKeyboard } from "../../ui-keyboard.ts";
import { ManualUiScheduler } from "../../ui-scheduler.ts";
import { createNativeSkia } from "./ffi.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const nativeTest = library ? test : test.skip;

const WIDTH = 320,
  HEIGHT = 200;

async function mountEditor(
  initialHtml?: string,
  framed = false,
  keyboardPlatform: "mac" | "other" = "other",
) {
  const native = createNativeSkia(
    requireFixture(library, "rich-text-editor-mount.test.ts:26: expected library"),
    undefined,
    { systemFontFallback: true },
  );
  const { kit } = native;
  const face = new Uint8Array(
    readFileSync(new URL("../../../../fonts/MonaspaceKryptonVar.woff2", import.meta.url)),
  ).buffer;
  const text = new SkiaText(kit, singleFaceFontAssets({ ui: face }));
  let scheme: "light" | "dark" = "light";
  const listeners = new Set<() => void>();
  const scheduler = new ManualUiScheduler();
  const keyboard = new UiKeyboard();
  const surface = requireFixture(
    kit.MakeSurface(WIDTH, HEIGHT),
    "rich-text-editor-mount.test.ts:36: expected kit.MakeSurface(WIDTH, HEIGHT)",
  );
  const clipboard = { text: "kept" as string | null, writes: 0, html: null as string | null };
  const host = await createSkiaDesktopEnvironment({
    kit,
    editingHost: {
      keyboardPlatform,
      readClipboard: () => clipboard.text,
      writeClipboard: (text) => {
        clipboard.writes++;
        clipboard.text = text;
        clipboard.html = null;
        return true;
      },
      readClipboardHtml: () => clipboard.html,
      writeClipboardRich: (text, html) => {
        clipboard.writes++;
        clipboard.text = text;
        clipboard.html = html;
        return true;
      },
      textInput: () => {},
    },
    frame: {
      surface: {
        ownership: "owned",
        value: surface,
        dispose: () => {
          surface.dispose();
        },
      },
      surfacePixels: { width: WIDTH, height: HEIGHT },
      geometry: { width: WIDTH, height: HEIGHT, scale: 1 },
    },
    text: {
      ownership: "owned",
      value: text,
      dispose: () => {
        text.dispose();
      },
    },
    services: {
      ownership: "owned",
      value: {
        preferences: {
          read: () => ({
            palette: themePalette(scheme),
            colorScheme: scheme,
            reducedMotion: true,
          }),
          subscribe: (listener: () => void) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
        },
        scheduler,
        keyboard,
        assets: { read: () => fixturePromise(() => new Uint8Array()) },
        fonts: { ready: async () => {} },
      },
      dispose: () => {
        scheduler.dispose();
        keyboard.dispose();
      },
    },
  });
  const editor = new RichTextEditor("word-processor").grow().minH(0);
  if (initialHtml !== undefined) editor.setHtml(initialHtml);
  // Keyboard input reaches the input lead's window, so a test that types
  // mounts the editor in one.
  const frame = framed
    ? new Window({
        frame: {
          name: "rich-input",
          width: WIDTH,
          height: HEIGHT,
          noTitlebar: true,
          noResize: true,
        },
      }).child(editor)
    : null;
  const root = frame ?? new Box().flexCol().w(WIDTH).h(HEIGHT).child(editor);
  const mount = host.environment.mount(root);
  frame?.reveal(false).selectInputLead(true);
  const rootId = frame ? frame.frameId() : root.id;
  const draw = () => {
    scheduler.advance(0);
    host.drawNow();
  };
  /** Pixels in the editor's box differing from its input-colour background. */
  const ink = () => {
    draw();
    const pixels = requireFixture(
      surface.getCanvas().readPixels(0, 0, {
        width: WIDTH,
        height: HEIGHT,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      }),
      "rich-text-editor-mount.test.ts:115: expected surface.getCanvas().readPixels(0, 0, { width: WIDTH, height: HEIGHT, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace",
    );
    const background = themePalette("light").input.rgb;
    let red = 0,
      dark = 0,
      light = 0;
    for (let at = 0; at < pixels.length; at += 4) {
      const [r, g, b] = [pixels[at], pixels[at + 1], pixels[at + 2]];
      if (r > 150 && g < 90 && b < 90) red++;
      else if (Math.abs(r - background[0]) + Math.abs(g - background[1]) > 60 && r < 120) dark++;
      if (r > 170 && g > 170 && b > 170) light++;
    }
    return { red, dark, light };
  };
  return {
    kit,
    surface,
    clipboard,
    host,
    keyboard,
    rootId,
    editor,
    text,
    draw,
    ink,
    setScheme(next: "light" | "dark") {
      scheme = next;
      for (const listener of listeners) listener();
    },
    async dispose() {
      mount.dispose();
      host.dispose();
      await host.environment.retirement.settled();
    },
  };
}

nativeTest("RichTextEditor mounts on the Skia renderer through the shared owner", async () => {
  const fixture = await mountEditor();
  const { editor } = fixture;
  try {
    const inputs: string[] = [];
    const selections: unknown[] = [];
    const errors: RichTextFailure[] = [];
    editor.onInput((sample) => inputs.push(sample.inputType));
    editor.onSelectionChange((selection) => selections.push(selection));
    editor.onError((error) => errors.push(error));
    fixture.draw();
    const source = "<p>Hello <b>Skia</b></p><h1>Page</h1><p>last  line</p>";
    expect(await editor.loadHtml(source)).toBe(source);
    expect(editor.getHtml()).toBe(source);
    expect(editor.getText()).toBe("Hello Skia\nPage\nlast  line\n");
    // innerText: two line breaks around a P, collapsed white space.
    expect(editor.plainText()).toBe("Hello Skia\n\nPage\n\nlast line");
    expect(editor.length()).toBe(editor.getText().length);
    expect(fixture.ink().dark).toBeGreaterThan(50);

    editor.select({ from: 0, to: 5 });
    await editor.checkpointHtml();
    await Promise.resolve();
    expect(editor.selection()).toEqual({ from: 0, to: 5, direction: "forward" });
    expect(editor.selectedText()).toBe("Hello");
    expect(selections.at(-1)).toEqual({ from: 0, to: 5, direction: "forward" });
    expect(editor.formatState(["bold", "italic"])).toEqual({ active: [], block: "P" });

    editor.format("italic");
    const italic = await editor.checkpointHtml();
    expect(italic).toContain("<i>Hello</i>");
    expect(inputs).toEqual(["formatItalic"]);
    expect(editor.formatState(["bold", "italic"]).active).toEqual(["italic"]);
    expect(editor.history()?.undo.length).toBe(1);

    expect(await editor.historyAction("undo")).toBe(source);
    expect(inputs).toEqual(["formatItalic", "historyUndo"]);

    // The renderer-neutral tree and standalone HTML come from the admitted document.
    const tree = await editor.checkpointTree();
    const equivalentHistory = editor.history();
    expect(await editor.receiveOver({ tree }, "<p>not this one</p>")).toBeNull();
    expect(await editor.receiveOver({ tree }, source)).toBe(source);
    expect(editor.history()).toEqual(equivalentHistory);
    const first = requireFixture(tree.childNodes[0], "the first paragraph");
    const firstText = requireFixture(first.childNodes[0], "its text");
    const split = {
      ...tree,
      childNodes: [
        {
          ...first,
          childNodes: [
            { ...firstText, data: "He" },
            { ...firstText, data: "llo " },
            ...first.childNodes.slice(1),
          ],
        },
        ...tree.childNodes.slice(1),
      ],
    };
    const selectionBeforeRevision = editor.selection();
    expect(await editor.receiveOver({ tree: split, adoptEquivalentStructure: true }, source)).toBe(
      source,
    );
    expect(await editor.checkpointTree()).toEqual(split);
    expect(editor.selection()).toEqual(selectionBeforeRevision);
    expect(editor.history()?.undo).toEqual([]);
    expect(editor.history()?.redo).toEqual([]);
    editor.format("italic");
    const edited = await editor.checkpointHtml();
    expect(edited).toContain("<i>He</i><i>llo</i>");
    expect(await editor.receiveOver({ tree }, edited)).toBe(source);
    expect(editor.history()?.undo).toEqual([]);
    expect(editor.history()?.redo).toEqual([]);
    // Others' letters come in where they are, and go again.
    const { at } = await editor.checkpointState();
    const change = { type: "text", path: [0, 0], from: 0 } as const;
    const added = await editor.applyChange({ at, edits: [{ ...change, to: 0, text: "Oh " }] });
    expect(added?.html).toBe(source.replace("Hello", "Oh Hello"));
    expect(await editor.applyChange({ at, edits: [{ ...change, to: 3, text: "" }] })).toBeNull();
    const again = { at: added?.at ?? at, edits: [{ ...change, to: 3, text: "" }] };
    expect((await editor.applyChange(again))?.html).toBe(source);
    const document = await editor.checkpointDocument();
    expect(document.html).toBe(source);
    expect(document.tree).toEqual(tree);
    const captured = editor.checkpointDocument();
    const laterLoad = editor.loadHtml("<p>Later revision</p>");
    expect((await captured).html).toBe(source);
    expect((await captured).tree).toEqual(tree);
    expect(await laterLoad).toBe("<p>Later revision</p>");
    await editor.loadHtml(source);
    expect(tree.childNodes[0]).toMatchObject({ tagName: "P" });
    expect(tree.childNodes[0].childNodes[0]).toMatchObject({ data: "Hello " });
    expect(tree.childNodes[0].childNodes[1]).toMatchObject({ tagName: "B" });
    expect(await editor.loadTree(tree)).toBe(await editor.checkpointHtml());
    expect(await editor.checkpointTree()).toEqual(tree);
    expect(editor.history()?.undo).toEqual([]);
    expect(await editor.checkpointStandaloneHtml()).toContain("Hello");
    expect(errors).toEqual([]);
  } finally {
    await fixture.dispose();
  }
});

nativeTest("a document the native profile cannot draw is refused visibly", async () => {
  const fixture = await mountEditor();
  const { editor } = fixture;
  try {
    const errors: RichTextFailure[] = [];
    editor.onError((error) => errors.push(error));
    fixture.draw();
    await editor.loadHtml("<p>fine</p>");
    {
      expect(editor.loadHtml("<p>some <code>code</code></p>")).rejects.toThrow(
        "Native rich document layout is not implemented for CODE",
      );
      await Promise.resolve();
    }
    // The refusal is painted in the danger colour where the document would be.
    expect(fixture.ink().red).toBeGreaterThan(50);
    // The latched owner keeps refusing; the document stays what was admitted.
    expect(editor.getHtml()).toBe("<p>fine</p>");
    {
      expect(editor.loadHtml("<p>again</p>")).rejects.toThrow("CODE");
      await Promise.resolve();
    }
    expect(errors.length).toBe(0);
  } finally {
    await fixture.dispose();
  }
});

nativeTest("a colour-scheme change lays the document out again in the new colours", async () => {
  const fixture = await mountEditor();
  const { editor } = fixture;
  try {
    fixture.draw();
    await editor.loadHtml("<p>Light and dark text</p><p>A second paragraph of text.</p>");
    expect(fixture.ink().dark).toBeGreaterThan(50);
    fixture.setScheme("dark");
    // The first dark frame notices the new theme and asks the owner to lay the
    // same revision out again; the following frame paints the new layout.
    fixture.draw();
    await editor.checkpointHtml();
    // Dark-scheme text is light ink on the dark input colour.
    expect(fixture.ink().light).toBeGreaterThan(50);
    expect(editor.history()?.undo).toEqual([]);
  } finally {
    await fixture.dispose();
  }
});

nativeTest("a colour-scheme change during the first layout is not lost", async () => {
  const fixture = await mountEditor("<p>One paragraph of light and dark text</p>");
  const { editor, text } = fixture;
  try {
    // Hold the first layout after it has been built (its colours resolved in
    // the light scheme), switch to dark while it is in flight, then let it land.
    const layout = text.editingLayoutAsync.bind(text);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let started!: () => void;
    const preparing = new Promise<void>((resolve) => (started = resolve));
    text.editingLayoutAsync = (async (...args: Parameters<typeof layout>) => {
      const built = await layout(...args);
      started();
      await gate;
      return built;
    }) as typeof layout;
    const opened = editor.checkpointHtml(); // attaches the editor and opens it
    await preparing;
    fixture.setScheme("dark");
    fixture.draw(); // no layout is on screen yet
    release();
    await opened;
    fixture.draw(); // the light layout landed: it is laid out again in dark
    await editor.checkpointHtml();
    expect(fixture.ink().light).toBeGreaterThan(50);
  } finally {
    await fixture.dispose();
  }
});

function keyInput(
  key: string,
  modifiers: Partial<{ shift: boolean; ctrl: boolean; meta: boolean; alt: boolean }> = {},
) {
  return {
    key,
    code: key,
    keyCode: 0,
    location: 0,
    repeat: false,
    shift: false,
    alt: false,
    ctrl: false,
    meta: false,
    ...modifiers,
    inText: true,
    composing: false,
    preventDefault() {},
    stopPropagation() {},
    consume() {},
  };
}

nativeTest("typing, IME, keyboard navigation and pointer selection edit natively", async () => {
  const fixture = await mountEditor(undefined, true);
  const { editor, host, keyboard } = fixture;
  try {
    const inputs: string[] = [];
    const errors: RichTextFailure[] = [];
    editor.onInput((sample) => inputs.push(sample.inputType));
    editor.onError((error) => errors.push(error));
    fixture.draw();
    await editor.loadHtml("<p>first line</p><p>second</p>");
    editor.focus();
    const tree = host.renderer.tree(fixture.rootId);
    expect(tree.focus).toBe(editor.id);
    const press = async (key: string, modifiers = {}) => {
      keyboard.dispatch({ kind: "down", ...keyInput(key, modifiers) });
      keyboard.dispatch({ kind: "up", ...keyInput(key, modifiers) });
      await editor.checkpointHtml();
    };
    // The caret starts at the document's start. End, then type.
    await press("End");
    expect(host.renderer.textInput({ type: "text", text: "!" })).toBe(true);
    expect(await editor.checkpointHtml()).toBe("<p>first line!</p><p>second</p>");
    // An input method composes, then commits its final text once.
    host.renderer.textInput({ type: "preedit", text: "か", start: 1, length: 0 });
    expect(host.renderer.editingTarget()?.composing).toBe(true);
    host.renderer.textInput({ type: "preedit", text: "", start: 0, length: 0 });
    host.renderer.textInput({ type: "text", text: "火" });
    expect(await editor.checkpointHtml()).toBe("<p>first line!火</p><p>second</p>");
    expect(host.renderer.editingTarget()?.composing).toBe(false);
    // Word and character movement with Shift extend the selection.
    await press("ArrowLeft", { ctrl: true, shift: true });
    expect(editor.selectedText()).toBe("火");
    await press("ArrowLeft", { ctrl: true });
    await press("ArrowLeft", { ctrl: true, shift: true });
    // "!" is a word step of its own, as in the browser.
    expect(editor.selectedText()).toBe("line");
    await press("Backspace");
    await press("Enter");
    expect(await editor.checkpointHtml()).toBe("<p>first </p><p>!火</p><p>second</p>");
    await press("ArrowDown");
    await press("Delete");
    expect(await editor.checkpointHtml()).toBe("<p>first </p><p>!火</p><p>econd</p>");
    await press("z", { ctrl: true });
    expect(await editor.checkpointHtml()).toBe("<p>first </p><p>!火</p><p>second</p>");
    expect(inputs).toEqual([
      "insertText",
      "insertFromComposition",
      "deleteContentBackward",
      "insertParagraph",
      "deleteContentForward",
      "historyUndo",
    ]);
    // A double-click selects a word; a drag from it extends by the pointer.
    const caretOf = (offset: number) => {
      editor.select({ from: offset, to: offset });
      return editor
        .checkpointHtml()
        .then(() =>
          requireFixture(
            requireFixture(
              host.renderer.editingTarget(),
              "rich-text-editor-mount.test.ts:400: expected host.renderer.editingTarget()",
            ).caret,
            "rich-text-editor-mount.test.ts:400: expected host.renderer.editingTarget()!.caret",
          ),
        );
    };
    const at = await caretOf(2); // inside "first"
    const x = at.left + 1,
      y = at.top + at.height / 2;
    for (const type of ["down", "up", "down", "up"] as const)
      host.renderer.pointer(tree, { type, x, y, pointerId: 1, button: 0 });
    await editor.checkpointHtml();
    expect(editor.selectedText()).toBe("first");
    expect(errors).toEqual([]);
  } finally {
    await fixture.dispose();
  }
});

nativeTest("a read-only document ignores editing input without errors", async () => {
  const fixture = await mountEditor(undefined, true);
  const { editor, host, keyboard } = fixture;
  try {
    const errors: RichTextFailure[] = [];
    const inputs: string[] = [];
    editor.onError((error) => errors.push(error));
    editor.onInput((sample) => inputs.push(sample.inputType));
    fixture.draw();
    await editor.loadHtml("<p>fixed</p>");
    editor.setEditable(false);
    editor.focus();
    host.renderer.textInput({ type: "text", text: "x" });
    host.renderer.textInput({ type: "preedit", text: "か", start: 1, length: 0 });
    for (const key of ["Backspace", "Enter", "Delete"]) {
      keyboard.dispatch({ kind: "down", ...keyInput(key) });
      keyboard.dispatch({ kind: "up", ...keyInput(key) });
    }
    // Navigation and selection still work.
    keyboard.dispatch({ kind: "down", ...keyInput("End", { shift: true }) });
    expect(await editor.checkpointHtml()).toBe("<p>fixed</p>");
    expect(editor.selectedText()).toBe("fixed");
    expect(errors).toEqual([]);
    expect(inputs).toEqual([]);
  } finally {
    await fixture.dispose();
  }
});

nativeTest("others' changes leave a reader who has scrolled away where they read", async () => {
  const fixture = await mountEditor(undefined, true);
  const { editor, host } = fixture;
  try {
    fixture.draw();
    await editor.loadHtml(
      Array.from({ length: 60 }, (_, n) => `<p>Paragraph ${String(n)}</p>`).join(""),
    );
    editor.focus();
    const tree = host.renderer.tree(fixture.rootId);
    const box = tree.rect(editor.id);
    const caretTop = () =>
      requireFixture(
        requireFixture(host.renderer.editingTarget(), "expected an editing target").caret,
        "expected a caret",
      ).top;
    const { at } = await editor.checkpointState();
    const letters = (text: string) =>
      [{ type: "text", path: [59, 0], from: 0, to: 0, text }] as const;
    // With the caret on screen it stays there.
    const seen = caretTop();
    const first = await editor.applyChange({ at, edits: letters("One ") });
    expect(caretTop()).toBeCloseTo(seen, 3);
    host.renderer.wheel(tree, {
      x: box.left + 20,
      y: box.top + 20,
      deltaX: 0,
      deltaY: box.height + 60,
      unit: "pixel",
      lineStep: 16,
    });
    const away = caretTop();
    expect(away).toBeLessThan(box.top);
    await editor.applyChange({ at: first?.at ?? at, edits: letters("Two ") });
    expect(caretTop()).toBeCloseTo(away, 3);
    // What the user does brings the caret back.
    editor.select({ from: 0, to: 0 });
    await editor.checkpointHtml();
    expect(caretTop()).toBeGreaterThanOrEqual(box.top);
  } finally {
    await fixture.dispose();
  }
});

nativeTest("the wheel scrolls a long document and the caret stays in the editor", async () => {
  const fixture = await mountEditor(undefined, true);
  const { editor, host } = fixture;
  try {
    fixture.draw();
    const paragraphs = Array.from({ length: 30 }, (_, n) => `<p>Paragraph ${String(n)}</p>`).join(
      "",
    );
    await editor.loadHtml(paragraphs);
    editor.focus();
    const tree = host.renderer.tree(fixture.rootId);
    const box = tree.rect(editor.id);
    const before = requireFixture(
      requireFixture(
        host.renderer.editingTarget(),
        "rich-text-editor-mount.test.ts:454: expected host.renderer.editingTarget()",
      ).caret,
      "rich-text-editor-mount.test.ts:454: expected host.renderer.editingTarget()!.caret",
    );
    expect(before.top).toBeGreaterThanOrEqual(box.top);
    expect(before.bottom).toBeLessThanOrEqual(box.bottom);
    host.renderer.wheel(tree, {
      x: box.left + 20,
      y: box.top + 20,
      deltaX: 0,
      deltaY: 3,
      unit: "line",
      lineStep: 16,
    });
    const after = requireFixture(
      requireFixture(
        host.renderer.editingTarget(),
        "rich-text-editor-mount.test.ts:465: expected host.renderer.editingTarget()",
      ).caret,
      "rich-text-editor-mount.test.ts:465: expected host.renderer.editingTarget()!.caret",
    );
    expect(after.top).toBeCloseTo(before.top - 48, 3);
  } finally {
    await fixture.dispose();
  }
});

nativeTest("copy and cut with nothing selected leave the clipboard alone", async () => {
  const fixture = await mountEditor(undefined, true);
  const { editor, keyboard, clipboard } = fixture;
  try {
    fixture.draw();
    await editor.loadHtml("<p>words here</p>");
    editor.focus();
    for (const key of ["c", "x"]) {
      keyboard.dispatch({ kind: "down", ...keyInput(key, { ctrl: true }) });
      keyboard.dispatch({ kind: "up", ...keyInput(key, { ctrl: true }) });
    }
    expect(await editor.checkpointHtml()).toBe("<p>words here</p>");
    expect(clipboard).toEqual({ text: "kept", writes: 0, html: null });
    // A selection is copied.
    editor.select({ from: 0, to: 5 });
    keyboard.dispatch({ kind: "down", ...keyInput("c", { ctrl: true }) });
    for (let wait = 0; wait < 100 && clipboard.writes === 0; wait++) await Bun.sleep(10);
    expect(clipboard).toMatchObject({ text: "words", writes: 1 });
  } finally {
    await fixture.dispose();
  }
});

nativeTest("Left and Right follow the paragraph's direction, as in Chromium", async () => {
  const fixture = await mountEditor(undefined, true, "mac");
  const { editor, keyboard } = fixture;
  try {
    fixture.draw();
    // Measured in Chromium (macOS selection.modify): in a right-to-left
    // paragraph Left moves forward and Right back, by character and by word,
    // and Cmd+Left reaches the logical end; a left-to-right paragraph moves
    // through a right-to-left run in logical order.
    await editor.loadHtml('<p dir="rtl">אבג דהו</p><p>ab אבג cd</p>');
    editor.focus();
    const walk = async (start: number, key: string, modifiers: object, steps: number) => {
      editor.select({ from: start, to: start });
      await editor.checkpointHtml();
      const seen: number[] = [];
      for (let step = 0; step < steps; step++) {
        keyboard.dispatch({ kind: "down", ...keyInput(key, modifiers) });
        await editor.checkpointHtml();
        seen.push(
          requireFixture(
            editor.selection(),
            "rich-text-editor-mount.test.ts:513: expected editor.selection()",
          ).from,
        );
      }
      return seen;
    };
    expect(await walk(0, "ArrowLeft", {}, 4)).toEqual([1, 2, 3, 4]);
    expect(await walk(0, "ArrowRight", {}, 2)).toEqual([0, 0]);
    expect(await walk(0, "ArrowLeft", { alt: true }, 3)).toEqual([3, 7, 8]);
    expect(await walk(7, "ArrowRight", { alt: true }, 2)).toEqual([4, 0]);
    expect(await walk(2, "ArrowLeft", { meta: true }, 1)).toEqual([7]);
    expect(await walk(2, "ArrowRight", { meta: true }, 1)).toEqual([0]);
    // "ab אבג cd" starts at offset 8 (after the first paragraph's newline).
    expect(await walk(8, "ArrowRight", {}, 9)).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17]);
  } finally {
    await fixture.dispose();
  }
});

nativeTest("rich copy, rich paste, the context menu and find marks", async () => {
  const fixture = await mountEditor(undefined, true);
  const { editor, keyboard, clipboard, host } = fixture;
  try {
    const menus: unknown[] = [];
    editor.onContextMenu((request) => menus.push(request));
    fixture.draw();
    await editor.loadHtml(
      '<p>plain <b>bold</b> <span data-yore-text-color=\'{"token":"accent","opacity":1}\'>tinted</span></p>',
    );
    editor.focus();
    editor.select({ from: 6, to: 17 });
    keyboard.dispatch({ kind: "down", ...keyInput("c", { ctrl: true }) });
    // The write is published after the owner captures the selection.
    for (let wait = 0; wait < 100 && clipboard.writes === 0; wait++) await Bun.sleep(10);
    expect(clipboard.text).toBe("bold tinted");
    // Theme colours are written as the colour they paint now.
    expect(clipboard.html).toMatch(
      /^<b>bold<\/b> <span style="color: rgba\(\d+, \d+, \d+, 1\)">tinted<\/span>$/,
    );
    // Rich paste inserts sanitized HTML; Shift pastes the text.
    clipboard.html = "<i>it</i><script>bad()</script>";
    clipboard.text = "it";
    editor.select({ from: 0, to: 0 });
    keyboard.dispatch({ kind: "down", ...keyInput("v", { ctrl: true }) });
    expect(await editor.checkpointHtml()).toStartWith("<p><i>it</i>plain");
    // A secondary press outside the selection moves the caret there first.
    editor.select({ from: 0, to: 2 });
    await editor.checkpointHtml();
    const tree = host.renderer.tree(fixture.rootId);
    editor.select({ from: 10, to: 10 });
    await editor.checkpointHtml();
    const caret = requireFixture(
      requireFixture(
        host.renderer.editingTarget(),
        "rich-text-editor-mount.test.ts:562: expected host.renderer.editingTarget()",
      ).caret,
      "rich-text-editor-mount.test.ts:562: expected host.renderer.editingTarget()!.caret",
    );
    editor.select({ from: 0, to: 2 });
    await editor.checkpointHtml();
    host.renderer.pointer(tree, {
      type: "down",
      x: caret.left + 1,
      y: caret.top + caret.height / 2,
      pointerId: 1,
      button: 2,
      pointerType: "mouse",
    });
    expect(menus.length).toBe(1);
    expect(menus[0]).toMatchObject({ selection: { from: 10, to: 10 }, editable: true });
    // Find marks paint without changing the document.
    const before = fixture.ink();
    editor.setHighlights([{ from: 2, to: 7 }], 0);
    const marked = fixture.ink();
    expect(marked.dark).not.toBe(before.dark);
    editor.clearHighlights();
    expect(await editor.checkpointHtml()).toStartWith("<p><i>it</i>plain");
  } finally {
    await fixture.dispose();
  }
});

nativeTest("find's replace edits through the owner and clears its marks", async () => {
  const fixture = await mountEditor(undefined, true);
  const { editor } = fixture;
  try {
    fixture.draw();
    await editor.loadHtml("<p>the fox and the fox</p>");
    editor.setHighlights(
      [
        { from: 4, to: 7 },
        { from: 16, to: 19 },
      ],
      1,
    );
    editor.revealHighlight(1);
    await editor.checkpointHtml();
    expect(editor.selection()).toEqual({ from: 16, to: 19, direction: "forward" });
    expect(
      await editor.replaceRanges(
        [
          { from: 4, to: 7 },
          { from: 16, to: 19 },
        ],
        "cat",
      ),
    ).toBe("<p>the cat and the cat</p>");
    // The text the marks were found in changed: they are dropped, not misplaced.
    const before = fixture.ink();
    editor.setHighlights([], 0);
    expect(fixture.ink()).toEqual(before);
  } finally {
    await fixture.dispose();
  }
});

nativeTest("the current find match reads in the foreground, whatever its text colour", async () => {
  const fixture = await mountEditor(undefined, true);
  const { editor, kit, surface } = fixture;
  try {
    fixture.draw();
    // Coloured text keeps its colour under a mark, except the current match,
    // which is repainted in the foreground (red is easy to count).
    await editor.loadHtml(
      '<p><span data-yore-text-color=\'{"rgb":[220,0,0],"opacity":1}\'>fox fox</span></p>',
    );
    const red = () => {
      fixture.draw();
      const pixels = requireFixture(
        surface.getCanvas().readPixels(0, 0, {
          width: WIDTH,
          height: HEIGHT,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "rich-text-editor-mount.test.ts:633: expected surface.getCanvas().readPixels(0, 0, { width: WIDTH, height: HEIGHT, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace",
      );
      let count = 0;
      for (let at = 0; at < pixels.length; at += 4)
        if (
          pixels[at] > requireFixture(pixels[at + 1], "Missing green channel") + 60 &&
          pixels[at] > requireFixture(pixels[at + 2], "Missing blue channel") + 30
        )
          count++;
      return count;
    };
    const plain = red();
    expect(plain).toBeGreaterThan(40);
    editor.setHighlights(
      [
        { from: 0, to: 3 },
        { from: 4, to: 7 },
      ],
      0,
    );
    // The current "fox" is no longer red; the other match still is.
    const marked = red();
    expect(marked).toBeLessThan(plain * 0.7);
    expect(marked).toBeGreaterThan(plain * 0.3);
  } finally {
    await fixture.dispose();
  }
});
