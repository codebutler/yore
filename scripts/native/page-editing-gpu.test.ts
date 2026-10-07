import { expect, test } from "bun:test";
import { dlopen, FFIType, ptr } from "bun:ffi";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// Editing Page on the Skia renderer with SDL-level input in the real
// SDL/Metal desktop: mouse clicks, drags and double clicks; typed text; an
// input-method composition; word, line and paragraph navigation with and
// without Shift; deletion, line breaks and undo. Physical keyboard, mouse and
// IME hardware are not exercised here (docs/native-rich-text-editing.md).
const library = process.env.YORE_SKIA_FFI_LIBRARY;
const gpu = library && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;
const shots = process.env.YORE_NATIVE_PAGE_SCREENSHOTS;

// SDL3 event codes, key codes and modifier bits.
const KEY_DOWN = 0x300,
  KEY_UP = 0x301,
  TEXT_EDITING = 0x302,
  TEXT_INPUT = 0x303;
const keys = {
  ArrowRight: [0x4000004f, 79],
  ArrowLeft: [0x40000050, 80],
  ArrowDown: [0x40000051, 81],
  ArrowUp: [0x40000052, 82],
  Home: [0x4000004a, 74],
  End: [0x4000004d, 77],
  Backspace: [8, 42],
  Delete: [0x7f, 76],
  Enter: [13, 40],
  z: [0x7a, 29],
} as const;
const SHIFT = 0x0001,
  ALT = 0x0100,
  GUI = 0x0400;

gpu(
  "Page edits on the Skia renderer from SDL keyboard, text, IME and mouse input",
  async () => {
    const { startNativeDesktop, createNativeStorage } = await import("./desktop.ts");
    const files = await import("../../sdk/system/files.ts");
    const profile = await mkdtemp(join(tmpdir(), "yore-page-editing-gpu-"));
    const storage = createNativeStorage(profile);
    storage.local.setItem("yore.saver.disabled", "1");
    storage.local.setItem("yore.welcome.disabled", "1");
    storage.dispose();
    const desktop = await startNativeDesktop({ library: library!, profile, bootUser: "Page Test" });
    const sdl = dlopen(
      JSON.parse(await readFile(join(dirname(library!), "manifest.json"), "utf8")).sdl.path,
      { SDL_PushEvent: { args: [FFIType.ptr], returns: FFIType.bool } },
    );
    // SDL reads a text event's string when the desktop polls it: keep each
    // buffer alive for the whole test.
    const retained: Uint8Array[] = [];
    const push = (event: Uint8Array) => {
      if (!sdl.symbols.SDL_PushEvent(ptr(event))) throw new Error("SDL_PushEvent failed");
    };
    const mouse = (type: 0x400 | 0x401 | 0x402, x: number, y: number) => {
      const event = new Uint8Array(128),
        view = new DataView(event.buffer);
      view.setUint32(0, type, true);
      if (type === 0x400) view.setUint32(24, 0, true);
      else {
        view.setUint8(24, 1);
        view.setUint8(25, type === 0x401 ? 1 : 0);
      }
      view.setFloat32(28, x, true);
      view.setFloat32(32, y, true);
      push(event);
    };
    const key = (name: keyof typeof keys, modifiers = 0) => {
      const [code, scancode] = keys[name];
      for (const kind of [KEY_DOWN, KEY_UP]) {
        const event = new Uint8Array(128),
          view = new DataView(event.buffer);
        view.setUint32(0, kind, true);
        view.setUint32(24, scancode, true);
        view.setUint32(28, code, true);
        view.setUint16(32, modifiers, true);
        view.setUint8(36, kind === KEY_DOWN ? 1 : 0);
        push(event);
      }
    };
    const text = (type: typeof TEXT_INPUT | typeof TEXT_EDITING, value: string, start = 0) => {
      const bytes = new TextEncoder().encode(value + "\0");
      retained.push(bytes);
      const event = new Uint8Array(128),
        view = new DataView(event.buffer);
      view.setUint32(0, type, true);
      view.setBigUint64(24, BigInt(ptr(bytes)), true);
      if (type === TEXT_EDITING) {
        view.setInt32(32, start, true);
        view.setInt32(36, 0, true);
      }
      push(event);
    };
    const trees = () =>
      desktop.renderer.host.inputRoots
        .snapshot()
        .roots.map((root) => desktop.renderer.host.renderer.tree(root.rootId));
    const editor = () => {
      for (const tree of trees())
        for (const [id, port] of tree.richTexts) return { tree, id, port };
      throw new Error("No rich-text editor is mounted");
    };
    const read = (type: "read-html" | "read-selected-text") => {
      const result = editor().port.command({ type });
      if (result?.type !== "string") throw new Error(`No ${type}`);
      return result.value;
    };
    const until = async (what: string, ready: () => boolean, ms = 10_000) => {
      const end = performance.now() + ms;
      while (!ready()) {
        if (performance.now() > end) throw new Error(`Timed out waiting for ${what}`);
        await Bun.sleep(10);
      }
    };
    /** Let the pump deliver queued SDL events and the owner present them. */
    const settle = async () => {
      await Bun.sleep(150);
      const result = editor().port.command({ type: "checkpoint-html" });
      if (result?.type === "string-task") await result.value;
    };
    const capture = async (name: string) => {
      await Bun.sleep(300);
      if (shots) await Bun.write(join(shots, `${name}.png`), desktop.renderer.screenshot());
    };
    /** The window position of a document offset, from the editor's caret. */
    const pointAt = async (offset: number) => {
      editor().port.command({ type: "set-selection", selection: { from: offset, to: offset } });
      await settle();
      const caret = desktop.renderer.host.renderer.editingTarget()?.caret;
      if (!caret) throw new Error("The editor reported no caret");
      return { x: caret.left + 1, y: caret.top + caret.height / 2 };
    };
    try {
      await desktop.ready;
      await files.write("/Home/Documents/Editing.page", {
        type: "page",
        creator: "page",
        body: "<h1>Native editing</h1><p>The quick brown fox.</p><p>Last paragraph.</p>",
      });
      const page = await (await import("../../sdk/system/apps.ts")).loadAppModule("page");
      await page.openFile!({ path: "/Home/Documents/Editing.page" });
      await until("the editor", () => {
        try {
          return !!desktop.renderer.host.renderer.editingTarget()?.caret;
        } catch {
          return false;
        }
      });
      await Bun.sleep(800); // the window's opening effect
      // A test run's window need not hold the OS keyboard focus, and the
      // desktop delivers text only to a focused window: say it has it.
      const focus = new Uint8Array(128);
      new DataView(focus.buffer).setUint32(0, 0x20e, true); // SDL_EVENT_WINDOW_FOCUS_GAINED
      push(focus);

      // Click at the end of the last paragraph and type there.
      const offsets = editor().port.command({ type: "read-offset-text" });
      const flat = offsets?.type === "string" ? offsets.value : "";
      const end = await pointAt(flat.indexOf("Last paragraph.") + "Last paragraph".length);
      editor().port.command({ type: "set-selection", selection: { from: 0, to: 0 } });
      await settle();
      mouse(0x400, end.x, end.y);
      mouse(0x401, end.x, end.y);
      mouse(0x402, end.x, end.y);
      await settle();
      text(TEXT_INPUT, " typed");
      await settle();
      expect(read("read-html")).toContain("<p>Last paragraph typed.</p>");

      // An input method composes, shows its candidate, and commits once.
      text(TEXT_EDITING, "にほ", 2);
      await settle();
      expect(desktop.renderer.host.renderer.editingTarget()?.composing).toBe(true);
      await capture("page-editing-ime");
      text(TEXT_EDITING, "");
      text(TEXT_INPUT, "日本");
      await settle();
      expect(read("read-html")).toContain("<p>Last paragraph typed日本.</p>");
      expect(desktop.renderer.host.renderer.editingTarget()?.composing).toBe(false);

      // Option+Shift+Left selects word by word (Latin and CJK are separate
      // words, as in the browser); Backspace deletes the selection.
      key("ArrowLeft", ALT | SHIFT);
      await settle();
      expect(read("read-selected-text")).toBe("日本");
      key("ArrowLeft", ALT | SHIFT);
      await settle();
      expect(read("read-selected-text")).toBe("typed日本");
      key("Backspace");
      key("Enter");
      text(TEXT_INPUT, "New line");
      await settle();
      expect(read("read-html")).toContain("<p>Last paragraph </p><p>New line.</p>");
      await capture("page-editing-typed");

      // Up a line, Cmd+Left to its start and Cmd+Shift+Right selects it (on a
      // Mac keyboard, Home and End are the document's ends).
      key("ArrowUp");
      key("ArrowLeft", GUI);
      key("ArrowRight", GUI | SHIFT);
      await settle();
      expect(read("read-selected-text")).toBe("Last paragraph");

      // A double click selects a word; a drag selects across paragraphs.
      const quick = await pointAt(flat.indexOf("quick") + 2);
      mouse(0x400, quick.x, quick.y);
      for (const type of [0x401, 0x402, 0x401, 0x402] as const) mouse(type, quick.x, quick.y);
      await settle();
      expect(read("read-selected-text")).toBe("quick");
      const from = await pointAt(flat.indexOf("brown"));
      const to = await pointAt(flat.indexOf("Last") + 4);
      editor().port.command({ type: "set-selection", selection: { from: 0, to: 0 } });
      await settle();
      await Bun.sleep(600); // past the double-click interval
      mouse(0x400, from.x, from.y);
      mouse(0x401, from.x, from.y);
      for (let step = 1; step <= 8; step++)
        mouse(0x400, from.x + ((to.x - from.x) * step) / 8, from.y + ((to.y - from.y) * step) / 8);
      mouse(0x402, to.x, to.y);
      await settle();
      expect(read("read-selected-text")).toBe("brown fox.Last");
      await capture("page-editing-drag");

      // Cmd+Z undoes through Page's own history, one step per press.
      // Cmd+Z undoes exactly one step (the typed text, not the line break
      // before it): Page's history handles the key and the editor does not
      // undo a second time.
      key("z", GUI);
      await settle();
      expect(read("read-html")).toContain("<p>Last paragraph </p><p>.</p>");
      // Page saved the edited document.
      const saved = async () => (await files.readBlob("/Home/Documents/Editing.page")).text();
      const deadline = performance.now() + 10_000;
      while (!(await saved()).includes("<p>.</p>") && performance.now() < deadline)
        await Bun.sleep(50);
      expect(await saved()).toContain("<p>Last paragraph </p><p>.</p>");
    } finally {
      await desktop.dispose();
      await desktop.closed;
      sdl.close();
      await rm(profile, { recursive: true });
      retained.length = 0;
    }
  },
  120_000,
);
