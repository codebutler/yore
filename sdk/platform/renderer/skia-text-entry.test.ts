// The keyboard traits a native host's text input receives for what is
// focused (text-entry.ts): a prose field keeps autocorrect, a field that
// says so, a password, a code editor and a command line do not.

import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { CodeEditor } from "../../gui/internal/widgets/code-editor.ts";
import { Input } from "../../gui/internal/widgets/input.ts";
import type { Widget } from "../../gui/internal/widgets/widget.ts";
import { themePalette } from "../theme-palette.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { SkiaText } from "./skia-text.ts";
import {
  PROSE_TEXT_ENTRY,
  SECRET_TEXT_ENTRY,
  VERBATIM_TEXT_ENTRY,
  type TextEntryTraits,
} from "./text-entry.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

function focusedTraits(field: Widget): {
  target: TextEntryTraits | undefined;
  host: TextEntryTraits | undefined;
} {
  const root = new Box().flow("column").p(10).w(240).h(160).child(field);
  const surface = requireFixture(kit.MakeSurface(240, 160), "expected a CanvasKit surface");
  const text = new SkiaText(kit, {
    ui: new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url))).buffer,
  });
  const hosted: (TextEntryTraits | undefined)[] = [];
  const renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    palette: themePalette("light"),
    scale: 1,
    editingHost: {
      keyboardPlatform: "mac",
      readClipboard: () => null,
      writeClipboard: () => true,
      textInput(_rect, _active, textEntry) {
        hosted.push(textEntry);
      },
    },
    environment: {
      metrics: {
        viewportWidth: 240,
        viewportHeight: 160,
        containingWidth: 240,
        containingHeight: 160,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui", size: 14 },
    },
  });
  try {
    root.flush();
    field.focus();
    return { target: renderer.editingTarget()?.textEntry, host: hosted.at(-1) };
  } finally {
    mounted.unmount();
    root.dispose();
    text.dispose();
    surface.dispose();
  }
}

test("a prose field keeps the keyboard's autocorrect", () => {
  expect(focusedTraits(new Input().w(200))).toEqual({
    target: PROSE_TEXT_ENTRY,
    host: PROSE_TEXT_ENTRY,
  });
});

test("a field that turns them off, and a password, arrive verbatim", () => {
  const verbatim = new Input().w(200).autocorrect(false).autocapitalize("none").spellcheck(false);
  expect(focusedTraits(verbatim)).toEqual({
    target: VERBATIM_TEXT_ENTRY,
    host: VERBATIM_TEXT_ENTRY,
  });
  expect(focusedTraits(new Input().w(200).type("password"))).toEqual({
    target: SECRET_TEXT_ENTRY,
    host: SECRET_TEXT_ENTRY,
  });
});

test("a code editor and a command line are verbatim", () => {
  expect(focusedTraits(new CodeEditor().w(200).h(80))).toEqual({
    target: VERBATIM_TEXT_ENTRY,
    host: VERBATIM_TEXT_ENTRY,
  });
  expect(focusedTraits(new CodeEditor().w(200).commandLine())).toEqual({
    target: VERBATIM_TEXT_ENTRY,
    host: VERBATIM_TEXT_ENTRY,
  });
});
