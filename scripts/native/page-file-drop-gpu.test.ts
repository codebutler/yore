import { required } from "../../sdk/std/testing/required.ts";
// Files dragged from Filer onto Page on the native Skia desktop, from SDL
// mouse events: an image becomes a picture (its bytes in the document, drawn
// natively), any other file a link, and clicking the link opens the file with
// its default app through Filer's `file:` URLs. The drag is the renderer's
// own file drag (FileDragSource → FileDropTarget), as in the browser.
import { expect, test } from "bun:test";
import { startPageJourney } from "./page-journey.ts";
import {
  PAGE_DROP_PNG,
  PAGE_DROP_RESULT,
  PAGE_DROP_START,
  PAGE_DROP_TEXT,
} from "../../docs/repros/page-drop-fixture.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const gpu = library && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;
const shots = process.env.YORE_NATIVE_PAGE_SCREENSHOTS;

gpu(
  "a file dragged from Filer onto Page becomes a picture or a link on Skia",
  async () => {
    const j = await startPageJourney(
      required(library, "scripts/native/page-file-drop-gpu.test.ts:22"),
      "page-file-drop-gpu",
    );
    const { mouse, read, settle, capture, until, find, files } = j;
    const centre = (rect: { left: number; top: number; width: number; height: number }) => ({
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
    });
    const drag = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
      mouse(0x400, from.x, from.y);
      mouse(0x401, from.x, from.y);
      await settle();
      for (let step = 1; step <= 12; step++) {
        mouse(
          0x400,
          from.x + ((to.x - from.x) * step) / 12,
          from.y + ((to.y - from.y) * step) / 12,
        );
        await Bun.sleep(30);
      }
      mouse(0x402, to.x, to.y);
      await settle();
    };
    try {
      await files.mkdir("/Home/Documents/Drop").catch(() => {});
      await files.write("/Home/Documents/Drop/dot.png", {
        type: "image",
        body: `data:image/png;base64,${PAGE_DROP_PNG}`,
      });
      await files.write("/Home/Documents/Drop/notes.txt", { type: "note", body: PAGE_DROP_TEXT });
      await j.openPage("/Home/Documents/Dropped.page", PAGE_DROP_START);
      const { appWindows, loadAppModule } = await import("../../sdk/system/apps.ts");
      appWindows("page")[0].move(560, 40, 640, 600);
      const filer = await loadAppModule("filer");
      if (!filer.openFile) throw new Error("Filer openFile handler is absent");
      filer.openFile({ path: "/Home/Documents/Drop" });
      await until("Filer's tiles", () => !!find((content) => content.text === "dot.png"));
      appWindows("filer")[0].move(20, 40, 500, 400);
      await settle();
      await Bun.sleep(600);

      // The picture, dropped after "Start".
      const end = read("read-offset-text").indexOf(" here");
      const target = await j.pointAt(end);
      const dot = find((content) => content.text === "dot.png");
      if (!dot?.rect) throw new Error("No dot.png tile");
      await drag(centre(dot.rect), target);
      await until("the picture", () => read("read-html").includes('class="picture"'));
      expect(read("read-html")).toContain('alt="dot.png" class="picture"');
      expect(j.editor().port.refusal).toBeNull();
      await capture(shots, "page-dropped-picture");

      // Any other file is a link to it.
      const notes = find((content) => content.text === "notes.txt");
      if (!notes?.rect) throw new Error("No notes.txt tile");
      const flat = read("read-offset-text");
      await drag(centre(notes.rect), await j.pointAt(flat.indexOf("End.") + 4));
      await until("the link", () =>
        read("read-html").includes("file:///Home/Documents/Drop/notes.txt"),
      );
      // Both renderers end in the same document (page-file-drop-browser.ts).
      expect(read("read-html")).toBe(PAGE_DROP_RESULT);
      await capture(shots, "page-dropped-link");

      // A file: link shows its file in Filer (its folder's window, here the
      // open Drop window) and never runs what it names: a link may be
      // anyone's.
      const { dispatchUrl } = await import("../../sdk/system/urls.ts");
      const filers = appWindows("filer").length;
      expect(await dispatchUrl("file:///Home/Documents/Drop/notes.txt")).toBe(true);
      await settle();
      expect(appWindows("filer").length).toBe(filers);
      expect(appWindows("text").length + appWindows("stickies").length).toBe(0);

      // A file in a folder with no window opens a new Filer window with the
      // file selected, its preview breaking the long name anywhere
      // (`break-all`, which Skia lays out since #1688).
      const long = "a-very-long-file-name-without-any-spaces-to-break-at.txt";
      await files.mkdir("/Home/Documents/Elsewhere");
      await files.write(`/Home/Documents/Elsewhere/${long}`, { type: "note", body: "hello" });
      expect(await dispatchUrl(`file:///Home/Documents/Elsewhere/${long}`)).toBe(true);
      await until("the new Filer window", () => appWindows("filer").length === filers + 1);
      await until("the preview's name", () => {
        const name = find((content) => content.text === long);
        return !!name?.rect && name.rect.height > 20; // wrapped onto lines
      });
      // It stays selected once the window has settled (Filer's find used to
      // clear it as the window opened, in both renderers).
      await Bun.sleep(800);
      const name = find((content) => content.text === long);
      expect(name?.rect.height ?? 0).toBeGreaterThan(20);
      await capture(shots, "page-dropped-reveal");
      expect(appWindows("text").length + appWindows("stickies").length).toBe(0);
    } finally {
      await j.dispose();
    }
  },
  120_000,
);
