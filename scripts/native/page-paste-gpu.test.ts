import { required } from "../../sdk/std/testing/required.ts";
// A foreign paste into Page on the native Skia desktop: a spreadsheet's HTML
// on the macOS pasteboard, Cmd+V, and the document says it in Page's own
// vocabulary (merged cells and fills kept; classes, column groups and
// foreign styles gone), laid out rather than refused. Browser Page's half is
// docs/repros/page-blocks.mjs `runPaste`; both must end in the same document.
import { expect, test } from "bun:test";
import { GUI, startPageJourney } from "./page-journey.ts";
import { PAGE_PASTE_SHEETS } from "../../docs/repros/page-blocks-fixture.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const gpu = library && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;
const shots = process.env.YORE_NATIVE_PAGE_SCREENSHOTS;

/** Browser Page's document after `runPaste` (Chromium 153). */
export const BROWSER_PASTED =
  '<table dir="ltr" style="font-size: 10pt; font-family: Arial"><tbody><tr>' +
  '<td colspan="2" style="font-weight: bold">Merged</td></tr><tr>' +
  '<td rowspan="2" style="background-color: #ffff00">Tall</td><td>B2</td></tr><tr><td>B3</td>' +
  "</tr></tbody></table><p>Start</p>";

gpu(
  "a spreadsheet pasted into Page is normalized and laid out on the Skia renderer",
  async () => {
    const j = await startPageJourney(
      required(library, "scripts/native/page-paste-gpu.test.ts:24"),
      "page-paste-gpu",
    );
    const { key, command, read, settle, capture } = j;
    try {
      await j.openPage("/Home/Documents/Pasted.page", "<p>Start</p>");
      expect(j.desktop.renderer.window.writeClipboardRich("Merged", PAGE_PASTE_SHEETS)).toBe(true);
      command({ type: "set-selection", selection: { from: 0, to: 0 } });
      await settle();
      key("v", GUI);
      await settle();
      expect(read("read-html")).toBe(BROWSER_PASTED);
      expect(j.editor().port.refusal).toBeNull();
      await capture(shots, "page-pasted-sheet");
    } finally {
      await j.dispose();
    }
  },
  120_000,
);
