import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { singleFaceFontAssets } from "../../font-assets.ts";
import { Box } from "../../../gui/internal/widgets/box.ts";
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

async function mountEditor(initialHtml?: string) {
  const native = createNativeSkia(library!, undefined, { systemFontFallback: true });
  const { kit } = native;
  const face = new Uint8Array(
    readFileSync(new URL("../../../../fonts/MonaspaceKryptonVar.woff2", import.meta.url)),
  ).buffer;
  const text = new SkiaText(kit, singleFaceFontAssets({ ui: face }));
  let scheme: "light" | "dark" = "light";
  const listeners = new Set<() => void>();
  const scheduler = new ManualUiScheduler();
  const keyboard = new UiKeyboard();
  const surface = kit.MakeSurface(WIDTH, HEIGHT)!;
  const host = await createSkiaDesktopEnvironment({
    kit,
    frame: {
      surface: { ownership: "owned", value: surface, dispose: () => surface.dispose() },
      surfacePixels: { width: WIDTH, height: HEIGHT },
      geometry: { width: WIDTH, height: HEIGHT, scale: 1 },
    },
    text: { ownership: "owned", value: text, dispose: () => text.dispose() },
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
        assets: { read: async () => new Uint8Array() },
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
  const root = new Box().flexCol().w(WIDTH).h(HEIGHT).child(editor);
  const mount = host.environment.mount(root);
  const draw = () => {
    scheduler.advance(0);
    host.drawNow();
  };
  /** Pixels in the editor's box differing from its input-colour background. */
  const ink = () => {
    draw();
    const pixels = surface.getCanvas().readPixels(0, 0, {
      width: WIDTH,
      height: HEIGHT,
      colorType: kit.ColorType.RGBA_8888,
      alphaType: kit.AlphaType.Unpremul,
      colorSpace: kit.ColorSpace.SRGB,
    })!;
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

    // Commands with no native implementation yet are refused by name.
    expect(() => editor.getNodes()).toThrow('does not implement "read-nodes"');
    await expect(editor.checkpointStandaloneHtml()).rejects.toThrow(
      'does not implement "read-standalone-html"',
    );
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
    await expect(editor.loadHtml("<blockquote>quoted</blockquote>")).rejects.toThrow(
      "Native rich document layout is not implemented for BLOCKQUOTE",
    );
    // The refusal is painted in the danger colour where the document would be.
    expect(fixture.ink().red).toBeGreaterThan(50);
    // The latched owner keeps refusing; the document stays what was admitted.
    expect(editor.getHtml()).toBe("<p>fine</p>");
    await expect(editor.loadHtml("<p>again</p>")).rejects.toThrow("BLOCKQUOTE");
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
