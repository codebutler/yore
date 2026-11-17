import { fixturePromise } from "../../std/testing/promise.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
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
import { Window } from "../../gui/internal/widgets/window.ts";
import { runEditOperation } from "../../gui/internal/widgets/widget.ts";
import { bindClipboardHost } from "../clipboard.ts";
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

async function cutWith(
  answer: (text: string, html: string) => boolean | Promise<boolean>,
  selected = true,
) {
  const text = new SkiaText(kit, singleFaceFontAssets({ ui: face, mono: face }));
  const scheduler = new ManualUiScheduler();
  const keyboard = new UiKeyboard();
  const surface = requireFixture(
    kit.MakeSurface(320, 200),
    "skia-rich-clipboard.test.ts:36: expected kit.MakeSurface(320, 200)",
  );
  const written: Array<[string, string]> = [];
  let emptySelections = 0;
  const host = await createSkiaDesktopEnvironment({
    kit,
    editingHost: {
      readClipboard: () => null,
      writeClipboard: () => false,
      writeClipboardRich: (plain, html) => {
        written.push([plain, html]);
        return answer(plain, html);
      },
      emptyRichSelection: () => emptySelections++,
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
      surfacePixels: { width: 320, height: 200 },
      geometry: { width: 320, height: 200, scale: 1 },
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
            palette: themePalette("light"),
            colorScheme: "light",
            reducedMotion: true,
          }),
          subscribe: () => () => {},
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
  const editor = new RichTextEditor("text-box").grow().minH(0);
  const mount = host.environment.mount(new Box().flexCol().w(320).h(200).child(editor));
  try {
    scheduler.advance(0);
    host.drawNow();
    await editor.loadHtml("<p>keep <b>gone</b></p>");
    const inputs: string[] = [];
    editor.onInput((sample) => inputs.push(sample.inputType));
    if (selected) editor.select({ from: 5, to: 9 });
    await editor.checkpointHtml();
    editor.format(selected ? "cut" : "copy");
    for (let wait = 0; wait < 100 && written.length === 0 && emptySelections === 0; wait++)
      await Bun.sleep(5);
    await Bun.sleep(20);
    return { html: await editor.checkpointHtml(), written, inputs, emptySelections };
  } finally {
    mount.dispose();
    host.dispose();
    await host.environment.retirement.settled();
  }
}

test("a Cut the browser's clipboard confirms later deletes the selection", async () => {
  const { html, written, inputs } = await cutWith(() => fixturePromise(() => true));
  expect(written.map(([plain]) => plain)).toEqual(["gone"]);
  expect(written[0][1]).toContain("<b>");
  expect(html).toContain("keep ");
  expect(html).not.toContain("gone");
  expect(inputs).toEqual(["deleteByCut"]);
});

test("an empty rich copy refuses the browser's pending write immediately", async () => {
  const { html, written, emptySelections } = await cutWith(() => true, false);
  expect(html).toBe("<p>keep <b>gone</b></p>");
  expect(written).toEqual([]);
  expect(emptySelections).toBe(1);
});

test("a Cut the clipboard refuses, now or later, keeps the selection", async () => {
  for (const answer of [() => false, () => fixturePromise(() => false)]) {
    const { html, inputs } = await cutWith(answer);
    expect(html).toBe("<p>keep <b>gone</b></p>");
    expect(inputs).toEqual([]);
  }
});

// The paste key and a Paste command (menu row, palette) land foreign HTML the
// same way: both are the session's paste, which says it in Page's vocabulary.
const FOREIGN =
  '<article class="post"><p class="lede" style="font-size:18px;letter-spacing:.02em">A <mark>marked</mark> <ins>new</ins> word</p><dl><dt>Term</dt><dd>Def</dd></dl></article>';

async function pasteBy(route: "key" | "command") {
  const text = new SkiaText(kit, {
    ...singleFaceFontAssets({ ui: face, mono: face }),
    documentFamilies: { "Times New Roman": ["single-ui"] },
  });
  const scheduler = new ManualUiScheduler();
  const keyboard = new UiKeyboard();
  const surface = requireFixture(
    kit.MakeSurface(320, 200),
    "skia-rich-clipboard.test.ts:137: expected kit.MakeSurface(320, 200)",
  );
  const host = await createSkiaDesktopEnvironment({
    kit,
    editingHost: {
      readClipboard: () => "A marked new word Term Def",
      readClipboardHtml: () => FOREIGN,
      writeClipboard: () => false,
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
      surfacePixels: { width: 320, height: 200 },
      geometry: { width: 320, height: 200, scale: 1 },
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
            palette: themePalette("light"),
            colorScheme: "light",
            reducedMotion: true,
          }),
          subscribe: () => () => {},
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
  const unbind = bindClipboardHost({
    readText: () => fixturePromise(() => "A marked new word Term Def"),
    readRich: () => fixturePromise(() => ({ text: "A marked new word Term Def", html: FOREIGN })),
    writeText: () => fixturePromise(() => false),
    readImage: () => fixturePromise(() => null),
    writeImage: () => fixturePromise(() => false),
  });
  const editor = new RichTextEditor("word-processor").grow().minH(0);
  const frame = new Window({
    frame: { name: "rich-paste", width: 320, height: 200, noTitlebar: true, noResize: true },
  }).child(editor);
  const mount = host.environment.mount(frame);
  frame.reveal(false).selectInputLead(true);
  try {
    scheduler.advance(0);
    host.drawNow();
    await editor.loadHtml("<p>Start here.</p>");
    editor.focus();
    editor.select({ from: 5, to: 5 });
    await editor.checkpointHtml();
    if (route === "key")
      keyboard.dispatch({
        kind: "down",
        key: "v",
        code: "KeyV",
        keyCode: 0,
        location: 0,
        repeat: false,
        shift: false,
        alt: false,
        ctrl: true,
        meta: false,
        inText: true,
        composing: false,
        preventDefault() {},
        stopPropagation() {},
        consume() {},
      });
    else runEditOperation(editor, "paste");
    const start = await editor.checkpointHtml();
    let html = start;
    for (let wait = 0; wait < 100 && html === "<p>Start here.</p>"; wait++) {
      await Bun.sleep(5);
      html = await editor.checkpointHtml();
    }
    return html;
  } finally {
    unbind();
    mount.dispose();
    host.dispose();
    await host.environment.retirement.settled();
  }
}

test("foreign HTML pasted by a Paste command lands as the paste key lands it", async () => {
  const key = await pasteBy("key");
  const command = await pasteBy("command");
  expect(key).not.toBe("<p>Start here.</p>");
  expect(command).toBe(key);
  expect(command).not.toMatch(/<(article|mark|ins|dl)\b|class=/);
});
