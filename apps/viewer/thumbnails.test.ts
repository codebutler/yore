import { expect, test } from "bun:test";
import type { PdfDocument, PdfDocumentId } from "../../sdk/platform/pdf.ts";
import { recordingEnvironment, testSessionHost } from "../../sdk/gui/test-environment.ts";
import { PdfPages } from "../../sdk/gui/toolkit.ts";
import { PdfThumbnails } from "./thumbnails.ts";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("Viewer rebuilds its lazy page strip when the document changes", async () => {
  const documents = [1, 2].map(
    (pages, index): PdfDocument => ({
      id: (index + 1) as PdfDocumentId,
      pageSizes: Array.from({ length: pages }, () => ({ width: 612, height: 792 })),
      outline: async () => [],
      pageText: async () => "",
      close() {},
    }),
  );
  const host = recordingEnvironment(320, true, {
    host: { sessions: testSessionHost({ pdf: { open: async () => documents.shift()! } }) },
  });
  const pdf = new PdfPages();
  pdf.mount(host.renderer, "pdf", host.environment);
  const thumbs = new PdfThumbnails(pdf);
  expect(thumbs.childNodes).toHaveLength(0);

  pdf.open(new Uint8Array([1]));
  await settle();
  expect(thumbs.childNodes).toHaveLength(1);
  const first = thumbs.childNodes[0]!;
  expect(first.childNodes[0]!.childNodes).toHaveLength(0); // no raster until near the view

  pdf.open(new Uint8Array([2]));
  await settle();
  expect(thumbs.childNodes).toHaveLength(2);
  expect(first.lifecycle).toBe("disposed");
  pdf.close();
  expect(thumbs.childNodes).toHaveLength(0);
  thumbs.dispose();
  pdf.dispose();
  host.environment.dispose();
});
