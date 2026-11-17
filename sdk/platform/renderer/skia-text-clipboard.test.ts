import { required as requireFixture } from "../../std/testing/required.ts";
// Clipboard chords in a Skia text field are the editing session's (#1507,
// audit B11): the session recognizes the chord and says what to copy, the
// editor carries it out with the host clipboard, and the renderer keeps no
// chord table of its own.

import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Input } from "../../gui/internal/widgets/input.ts";
import { themePalette } from "../theme-palette.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

test("Ctrl+C/X/V in a Skia text field go through the shared session", async () => {
  const field = new Input().value("hello world").w(200);
  const root = new Box().flow("column").w(240).h(60).child(field);
  const surface = requireFixture(
    kit.MakeSurface(240, 60),
    "skia-text-clipboard.test.ts:23: expected kit.MakeSurface(240, 60)",
  );
  const font = await Bun.file(
    fileURLToPath(new URL("../../../fonts/gf-22.woff2", import.meta.url)),
  ).arrayBuffer();
  const text = new SkiaText(kit, { ui: font, mono: font });
  const renderer = new SkiaWidgetRenderer();
  const written: string[] = [];
  let board = "PASTED";
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    palette: themePalette("light"),
    scale: 1,
    editingHost: {
      keyboardPlatform: "other",
      readClipboard: () => board,
      writeClipboard: (value) => {
        written.push(value);
        board = value;
        return true;
      },
      textInput: () => {},
    },
    environment: {
      metrics: {
        viewportWidth: 240,
        viewportHeight: 60,
        containingWidth: 240,
        containingHeight: 60,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui", size: 14 },
    },
  });
  try {
    const tree = renderer.tree(root.id);
    field.focus();
    mounted.flush();
    const ctrl = (key: string, shift = false) =>
      renderer.key(tree, key, { shift, alt: false, ctrl: true, meta: false });
    // Select "world" (Ctrl+Shift+Left), copy it.
    renderer.key(tree, "End", { shift: false, alt: false, ctrl: false, meta: false });
    expect(ctrl("ArrowLeft", true)).toBe(true);
    expect(ctrl("c")).toBe(true);
    expect(written).toEqual(["world"]);
    expect(field.getValue()).toBe("hello world");
    // Cut removes it once the host took it.
    expect(ctrl("x")).toBe(true);
    expect(written).toEqual(["world", "world"]);
    expect(field.getValue()).toBe("hello ");
    // Paste reads the host clipboard; one undo removes the paste.
    board = "there";
    expect(ctrl("v")).toBe(true);
    expect(field.getValue()).toBe("hello there");
    expect(ctrl("z")).toBe(true);
    expect(field.getValue()).toBe("hello ");
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("browser cut waits for queued navigation and confirmed clipboard write", async () => {
  const field = new Input().value("hello world").w(200);
  const root = new Box().flow("column").w(240).h(60).child(field);
  const surface = requireFixture(
    kit.MakeSurface(240, 60),
    "skia-text-clipboard.test.ts:92: expected kit.MakeSurface(240, 60)",
  );
  const font = await Bun.file(
    fileURLToPath(new URL("../../../fonts/gf-22.woff2", import.meta.url)),
  ).arrayBuffer();
  const text = new SkiaText(kit, { ui: font, mono: font });
  const renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    palette: themePalette("light"),
    scale: 1,
    editingHost: {
      keyboardPlatform: "other",
      readClipboard: () => null,
      writeClipboard: () => {
        throw new Error("late synchronous clipboard write");
      },
      textInput: () => {},
    },
    environment: {
      metrics: {
        viewportWidth: 240,
        viewportHeight: 60,
        containingWidth: 240,
        containingHeight: 60,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui", size: 14 },
    },
  });
  try {
    const tree = renderer.tree(root.id);
    field.focus();
    mounted.flush();
    const editor = tree.editor(field.id);
    renderer.key(tree, "End", { shift: false, alt: false, ctrl: false, meta: false });
    let releaseLayout!: () => void;
    const layout = new Promise<void>((resolve) => {
      releaseLayout = resolve;
    });
    let activeLayout = layout;
    Object.defineProperty(editor, "prepareNavigation", { value: () => activeLayout });
    const modifiers = { shift: true, alt: false, ctrl: false, meta: false };
    expect(renderer.key(tree, "ArrowLeft", modifiers)).toBe(true);
    expect(editor.layoutPending).toBe(true);
    expect(renderer.key(tree, "x", { shift: false, alt: false, ctrl: true, meta: false })).toBe(
      true,
    );
    let releaseWrite!: () => void;
    const write = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    let copied: Promise<string> | null = null;
    const readCopied = (): Promise<string> | null => copied;
    expect(
      renderer.deferFocusedEditorClipboard("cut", (value) => {
        copied = value;
        return value.then(() => write);
      }),
    ).toBe(true);
    expect(renderer.deferFocusedEditorClipboard("cut", () => Promise.resolve())).toBe(false);
    expect(field.getValue()).toBe("hello world");
    releaseLayout();
    expect(
      await requireFixture(readCopied(), "skia-text-clipboard.test.ts:157: expected copied"),
    ).toBe("d");
    expect(field.getValue()).toBe("hello world");
    releaseWrite();
    await editor.layoutsSettled();
    expect(field.getValue()).toBe("hello worl");

    // A rejected OS publication leaves the selection and document intact.
    renderer.key(tree, "End", { shift: false, alt: false, ctrl: false, meta: false });
    let releaseSecondLayout!: () => void;
    activeLayout = new Promise<void>((resolve) => {
      releaseSecondLayout = resolve;
    });
    renderer.key(tree, "ArrowLeft", modifiers);
    renderer.key(tree, "x", { shift: false, alt: false, ctrl: true, meta: false });
    let rejectedCopy: Promise<string> | null = null;
    const readRejectedcopy = (): Promise<string> | null => rejectedCopy;
    const warning = console.warn;
    console.warn = () => {};
    try {
      expect(
        renderer.deferFocusedEditorClipboard("cut", (value) => {
          rejectedCopy = value;
          return value.then(() => Promise.reject(new Error("OS clipboard denied")));
        }),
      ).toBe(true);
      releaseSecondLayout();
      expect(
        await requireFixture(
          readRejectedcopy(),
          "skia-text-clipboard.test.ts:182: expected rejectedCopy",
        ),
      ).toBe("l");
      await editor.layoutsSettled();
      expect(field.getValue()).toBe("hello worl");
    } finally {
      console.warn = warning;
    }

    // A replacement arriving while the OS write is unresolved must not cut
    // the replacement document using the old selection.
    renderer.key(tree, "End", { shift: false, alt: false, ctrl: false, meta: false });
    let releaseThirdLayout!: () => void;
    activeLayout = new Promise<void>((resolve) => {
      releaseThirdLayout = resolve;
    });
    renderer.key(tree, "ArrowLeft", modifiers);
    renderer.key(tree, "x", { shift: false, alt: false, ctrl: true, meta: false });
    let releaseThirdWrite!: () => void;
    const thirdWrite = new Promise<void>((resolve) => {
      releaseThirdWrite = resolve;
    });
    let staleCopy: Promise<string> | null = null;
    const readStalecopy = (): Promise<string> | null => staleCopy;
    expect(
      renderer.deferFocusedEditorClipboard("cut", (value) => {
        staleCopy = value;
        return value.then(() => thirdWrite);
      }),
    ).toBe(true);
    releaseThirdLayout();
    expect(
      await requireFixture(readStalecopy(), "skia-text-clipboard.test.ts:210: expected staleCopy"),
    ).toBe("l");
    field.value("outside");
    mounted.flush();
    releaseThirdWrite();
    await editor.layoutsSettled();
    expect(field.getValue()).toBe("outside");
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});
