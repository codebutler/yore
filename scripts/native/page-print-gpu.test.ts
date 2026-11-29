import { required } from "../../sdk/std/testing/required.ts";
// Page's Print… on the native Skia desktop: the title palette's Print… row
// (a click on the document title opens the palette, whose curated list
// carries `page.print`) prints the document through the host's print seam
// (`SkiaTarget.printDocument`), which hands a PDF of its pages to the macOS
// print panel. With no one to answer a panel, the harness saves the job to a
// file instead (`printDestination`); the job is the same NSPrintOperation the
// panel runs.
import { expect, test } from "bun:test";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startPageJourney } from "./page-journey.ts";
import {
  PAGE_PRINT_BROWSER_PAGES,
  PAGE_PRINT_FIXTURE,
} from "../../docs/repros/page-blocks-fixture.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const gpu = library && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;
const shots = process.env.YORE_NATIVE_PAGE_SCREENSHOTS;

/** The pages of a PDF and the size of the first one. */
async function pdfPages(path: string) {
  const text = new TextDecoder("latin1").decode(await Bun.file(path).bytes());
  const pages = text.match(/\/Type\s*\/Page(?![a-z])/g)?.length ?? 0;
  const box = text.match(/\/MediaBox\s*\[\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\]/);
  return { pages, width: box ? Number(box[3]) : 0, height: box ? Number(box[4]) : 0 };
}

gpu(
  "Page's Print… prints the document natively",
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "yore-page-print-"));
    const destination = join(directory, "print.pdf");
    const j = await startPageJourney(
      required(library, "scripts/native/page-print-gpu.test.ts:35"),
      "page-print-gpu",
      { printDestination: destination },
    );
    const { settle, mouse, until, find, capture } = j;
    const click = async (rect: { left: number; top: number; width: number; height: number }) => {
      const x = rect.left + rect.width / 2,
        y = rect.top + rect.height / 2;
      for (const type of [0x400, 0x401, 0x402] as const) mouse(type, x, y);
      await settle();
    };
    try {
      await j.openPage("/Home/Documents/Printed.page", PAGE_PRINT_FIXTURE);
      if (shots) {
        const document = j.command({ type: "export-pdf", page: { margin: "normal" } });
        if (document?.type !== "bytes-task") throw new Error("No print document");
        await Bun.write(join(shots, "page-print-document.pdf"), await document.value);
      }

      const title = find((content) => content.windowTitleLabel !== undefined);
      if (!title?.rect) throw new Error("No document title");
      await click(title.rect);
      await until("the title palette", () => !!find((content) => content.text === "Print…"));
      await capture(shots, "page-print-menu");
      const row = find((content) => content.text === "Print…");
      if (!row?.rect) throw new Error("No Print… row");
      await click(row.rect);
      await until(
        "the printed file",
        async () => ((await stat(destination).catch(() => null))?.size ?? 0) > 0,
        30_000,
      );
      // Laid out at the page's width in Page's printed type, as browser Page
      // prints it: as many US letter pages, portrait.
      if (shots) await Bun.write(join(shots, "page-print.pdf"), Bun.file(destination));
      const printed = await pdfPages(destination);
      expect(printed.pages).toBe(PAGE_PRINT_BROWSER_PAGES);
      expect(Math.round(printed.width)).toBe(612);
      expect(Math.round(printed.height)).toBe(792);

      // Landscape, narrow margins: the widget's print options reach the paper.
      await rm(destination);
      const { tree, id } = j.editor();
      const task = j.desktop.renderer.host.renderer.command(tree, {
        type: "print",
        id,
        options: { orientation: "landscape", margin: "narrow" },
      });
      if (task.type !== "print-task") throw new Error("Native print returned no task");
      await task.value;
      if (shots) await Bun.write(join(shots, "page-print-landscape.pdf"), Bun.file(destination));
      const landscape = await pdfPages(destination);
      expect(Math.round(landscape.width)).toBe(792);
      expect(Math.round(landscape.height)).toBe(612);
      expect(landscape.pages).toBeGreaterThan(0);
    } finally {
      await j.dispose();
      await rm(directory, { recursive: true });
    }
  },
  120_000,
);
