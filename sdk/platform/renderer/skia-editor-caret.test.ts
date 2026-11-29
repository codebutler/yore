import { expect, test } from "bun:test";
import { required } from "../../std/testing/required.ts";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { TextEditingSession } from "../../gui/internal/text-editing.ts";
import { SkiaEditorSurface } from "./skia-editor.ts";
import { EditorInputPending } from "./editor-input-queue.ts";
import { SkiaText } from "./skia-text.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;

test("blank caret cells retain their width and exclude leading, including scrolled line endings", async () => {
  for (const document of ["", " ", "\t", "\n", "Long line ".repeat(20)]) {
    const text = new SkiaText(kit, { ui: face });
    const session = new TextEditingSession(document);
    const editor = new SkiaEditorSurface(
      kit,
      text,
      (request) => session.apply(request),
      () => {},
    );
    const surface = required(kit.MakeSurface(100, 40), "CanvasKit editor-caret surface");
    const canvas = surface.getCanvas();
    editor.style = { family: "ui", size: 16, lineHeight: 1.4 };
    editor.inset = { x: 0, y: 0 };
    editor.reducedMotion = true;
    editor.caretStyle = "block";
    // The beginning covers a blank; long text covers its final insertion cell.
    const offset = document.length > 1 ? document.length : 0;
    editor.apply({ type: "select", anchor: offset, focus: offset });
    const draw = (focused: boolean) => {
      canvas.clear(kit.WHITE);
      editor.draw(
        canvas,
        { left: 0, top: 0, right: 100, bottom: 40, width: 100, height: 40 },
        kit.BLACK,
        kit.WHITE,
        focused,
      );
      return required(
        canvas.readPixels(0, 0, {
          width: 100,
          height: 40,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "CanvasKit editor-caret pixels",
      );
    };
    try {
      draw(false);
      await editor.layoutsSettled();
      const without = draw(false);
      const withCaret = draw(true);
      const changed: { x: number; y: number }[] = [];
      for (let y = 0; y < 40; y++)
        for (let x = 0; x < 100; x++) {
          const at = (y * 100 + x) * 4;
          if (without[at] !== withCaret[at]) changed.push({ x, y });
        }
      expect(changed.length).toBeGreaterThan(60);
      const left = Math.min(...changed.map((point) => point.x));
      const right = Math.max(...changed.map((point) => point.x));
      const top = Math.min(...changed.map((point) => point.y));
      const bottom = Math.max(...changed.map((point) => point.y));
      expect(right - left + 1).toBeGreaterThanOrEqual(6);
      expect(bottom - top + 1).toBeLessThanOrEqual(17);
      expect(top).toBeGreaterThanOrEqual(3);
      expect(right).toBeLessThan(99);
    } finally {
      editor.dispose();
      text.dispose();
      surface.dispose();
    }
  }
});

test("a character typed while earlier input waits is left to the host's text, which waits its turn", async () => {
  // A press still placing the caret while the text shapes holds the input
  // queue. A character key that comes then is not claimed (claiming it
  // suppressed the browser's text, and its turn as a key types nothing), so
  // the host's text input follows and is typed in its place. A command
  // chord is still claimed, and Alt+letter types nothing off a Mac.
  const text = new SkiaText(kit, { ui: face });
  const session = new TextEditingSession("ab");
  const editor = new SkiaEditorSurface(
    kit,
    text,
    (request) => session.apply(request),
    () => {},
  );
  editor.style = { family: "ui", size: 16, lineHeight: 1.4 };
  editor.inset = { x: 0, y: 0 };
  editor.keyboardPlatform = "other";
  editor.apply({ type: "select", anchor: 2, focus: 2 });
  let open!: () => void;
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  let held = true;
  editor.dispatchInput(() => {
    // oxlint-disable-next-line typescript/only-throw-error -- the queue's own suspension token
    if (held) throw new EditorInputPending(gate);
  });
  const none = { shift: false, alt: false, ctrl: false, meta: false };
  expect(editor.key("c", none).handled).toBe(false);
  editor.apply({ type: "text", text: "c" });
  // AltGr (Ctrl+Alt off a Mac) types a character: "{" on a German or
  // Hungarian keyboard is left to the host's text too.
  expect(editor.key("{", { ...none, ctrl: true, alt: true }).handled).toBe(false);
  editor.apply({ type: "text", text: "{" });
  // Its arrow, a key name, is not typing: a Ctrl+Alt arrow stays claimed.
  expect(editor.key("ArrowLeft", { ...none, ctrl: true, alt: true }).handled).toBe(true);
  expect(editor.key("a", { ...none, ctrl: true }).handled).toBe(true);
  expect(editor.key("q", { ...none, alt: true }).handled).toBe(true);
  expect(session.apply({ input: { type: "read" } }).document).toBe("ab");
  held = false;
  open();
  await gate;
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(session.apply({ input: { type: "read" } }).document).toBe("abc{");
});

test("a Mac's Ctrl+Alt is a chord while earlier input waits, not AltGr", async () => {
  const text = new SkiaText(kit, { ui: face });
  const session = new TextEditingSession("ab");
  const editor = new SkiaEditorSurface(
    kit,
    text,
    (request) => session.apply(request),
    () => {},
  );
  editor.style = { family: "ui", size: 16, lineHeight: 1.4 };
  editor.inset = { x: 0, y: 0 };
  editor.keyboardPlatform = "mac";
  editor.apply({ type: "select", anchor: 2, focus: 2 });
  let open!: () => void;
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  let held = true;
  editor.dispatchInput(() => {
    // oxlint-disable-next-line typescript/only-throw-error -- the queue's own suspension token
    if (held) throw new EditorInputPending(gate);
  });
  const none = { shift: false, alt: false, ctrl: false, meta: false };
  // "∑" is ⌃⌥W's key on a Mac: a chord, claimed (and edits nothing when its
  // turn comes). Option alone still types.
  expect(editor.key("∑", { ...none, ctrl: true, alt: true }).handled).toBe(true);
  expect(editor.key("å", { ...none, alt: true }).handled).toBe(false);
  editor.apply({ type: "text", text: "å" });
  held = false;
  open();
  await gate;
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(session.apply({ input: { type: "read" } }).document).toBe("abå");
});
