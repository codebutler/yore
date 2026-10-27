// A rich editor's Cut on the Skia renderer deletes only once the host's
// clipboard has taken the content. The browser's clipboard confirms a write
// later (a promise), so a menu Cut there used to be refused outright: the
// text stayed and the editor reported "Could not apply the editor operation".
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { singleFaceFontAssets } from "../font-assets.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import { RichTextEditor } from "../../gui/internal/widgets/rich-text-editor.ts";
import { createSkiaDesktopEnvironment } from "./skia-desktop-environment.ts";
import { SkiaText } from "./skia-text.ts";
import { themePalette } from "../theme-palette.ts";
import { UiKeyboard } from "../ui-keyboard.ts";
import { ManualUiScheduler } from "../ui-scheduler.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(
  readFileSync(new URL("../../../fonts/MonaspaceKryptonVar.woff2", import.meta.url)),
).buffer;

async function cutWith(answer: (text: string, html: string) => boolean | Promise<boolean>) {
  const text = new SkiaText(kit, singleFaceFontAssets({ ui: face, mono: face }));
  const scheduler = new ManualUiScheduler();
  const keyboard = new UiKeyboard();
  const surface = kit.MakeSurface(320, 200)!;
  const written: Array<[string, string]> = [];
  const host = await createSkiaDesktopEnvironment({
    kit,
    editingHost: {
      readClipboard: () => null,
      writeClipboard: () => false,
      writeClipboardRich: (plain, html) => {
        written.push([plain, html]);
        return answer(plain, html);
      },
      textInput: () => {},
    },
    frame: {
      surface: { ownership: "owned", value: surface, dispose: () => surface.dispose() },
      surfacePixels: { width: 320, height: 200 },
      geometry: { width: 320, height: 200, scale: 1 },
    },
    text: { ownership: "owned", value: text, dispose: () => text.dispose() },
    services: {
      ownership: "owned",
      value: {
        preferences: {
          read: () => ({
            palette: themePalette("light"),
            colorScheme: "light",
            reducedMotion: true,
          }),
          subscribe: () => () => {},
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
  const editor = new RichTextEditor("text-box").grow().minH(0);
  const mount = host.environment.mount(new Box().flexCol().w(320).h(200).child(editor));
  try {
    scheduler.advance(0);
    host.drawNow();
    await editor.loadHtml("<p>keep <b>gone</b></p>");
    const inputs: string[] = [];
    editor.onInput((sample) => inputs.push(sample.inputType));
    editor.select({ from: 5, to: 9 });
    await editor.checkpointHtml();
    editor.format("cut");
    for (let wait = 0; wait < 100 && written.length === 0; wait++) await Bun.sleep(5);
    await Bun.sleep(20);
    return { html: await editor.checkpointHtml(), written, inputs };
  } finally {
    mount.dispose();
    host.dispose();
    await host.environment.retirement.settled();
  }
}

test("a Cut the browser's clipboard confirms later deletes the selection", async () => {
  const { html, written, inputs } = await cutWith(async () => true);
  expect(written.map(([plain]) => plain)).toEqual(["gone"]);
  expect(written[0]![1]).toContain("<b>");
  expect(html).toContain("keep ");
  expect(html).not.toContain("gone");
  expect(inputs).toEqual(["deleteByCut"]);
});

test("a Cut the clipboard refuses, now or later, keeps the selection", async () => {
  for (const answer of [() => false, async () => false]) {
    const { html, inputs } = await cutWith(answer);
    expect(html).toBe("<p>keep <b>gone</b></p>");
    expect(inputs).toEqual([]);
  }
});
