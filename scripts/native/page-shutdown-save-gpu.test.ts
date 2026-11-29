import { required } from "../../sdk/std/testing/required.ts";
// Closing the native desktop right after typing in Page keeps what was typed:
// the edit is still inside Page's save debounce when the desktop shuts down,
// and shutdown lets each app finish quitting (Page's onQuit flushes the save)
// before its windows go (`retireApp`, shell/installed-apps.ts). Before, the
// installed-apps provider killed every app first, and the flush found its
// editor retired ("Skia rich-text editor is retired"), so the edit was lost.
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeRichTextDocument, richTextDocumentPolicy } from "../../sdk/gui/rich-text-codec.ts";
import { TEXT_INPUT, startPageJourney } from "./page-journey.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const gpu = library && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;

gpu(
  "a Page edit made just before the native desktop closes is saved",
  async () => {
    const profile = await mkdtemp(join(tmpdir(), "yore-page-shutdown-"));
    const path = "/Home/Documents/Last words.page";
    const errors: unknown[] = [];
    const original = console.error;
    console.error = (...values: unknown[]) => {
      errors.push(values.map(String).join(" "));
      original(...values);
    };
    try {
      const first = await startPageJourney(
        required(library, "scripts/native/page-shutdown-save-gpu.test.ts:29"),
        "page-shutdown",
        { profile },
      );
      await first.openPage(path, "<p>Before.</p>");
      const end = first.read("read-offset-text").indexOf(".");
      first.command({ type: "set-selection", selection: { from: end, to: end } });
      await first.settle();
      first.text(TEXT_INPUT, " and after");
      await first.until("the edit", () => first.read("read-html").includes("and after"));
      // Inside the save debounce (400 ms): nothing is on disk yet.
      await first.dispose();
      expect(errors.filter((line) => /retired/.test(String(line)))).toEqual([]);

      const second = await startPageJourney(
        required(library, "scripts/native/page-shutdown-save-gpu.test.ts:40"),
        "page-shutdown",
        { profile },
      );
      try {
        expect(
          decodeRichTextDocument(
            await (await second.files.readBlob(path)).text(),
            richTextDocumentPolicy(() => false),
          ),
        ).toMatchObject({ source: "tree-v1", html: "<p>Before and after.</p>" });
      } finally {
        await second.dispose();
      }
    } finally {
      console.error = original;
      await rm(profile, { recursive: true });
    }
  },
  120_000,
);
