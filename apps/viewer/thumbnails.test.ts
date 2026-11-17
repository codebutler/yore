import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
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
      outline: () => fixturePromise(() => []),
      pageText: () => fixturePromise(() => ""),
      close() {},
    }),
  );
  const host = recordingEnvironment(320, true, {
    host: {
      sessions: testSessionHost({
        pdf: {
          open: () =>
            fixturePromise(() =>
              requiredFixtureValue(
                documents.shift(),
                "Viewer rebuilds its lazy page strip when the document changes requires documents.shift()",
              ),
            ),
        },
      }),
    },
  });
  const pdf = new PdfPages();
  pdf.mount(host.renderer, "pdf", host.environment);
  const thumbs = new PdfThumbnails(pdf);
  expect(thumbs.childNodes).toHaveLength(0);

  pdf.open(new Uint8Array([1]));
  await settle();
  expect(thumbs.childNodes).toHaveLength(1);
  const first = thumbs.childNodes[0];
  expect(first.childNodes[0].childNodes).toHaveLength(0); // no raster until near the view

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

test("Enter on a thumbnail turns to its page, and the strip claims only Enter and Space", async () => {
  const document: PdfDocument = {
    id: 1 as PdfDocumentId,
    pageSizes: [1, 2, 3].map(() => ({ width: 612, height: 792 })),
    outline: () => fixturePromise(() => []),
    pageText: () => fixturePromise(() => ""),
    close() {},
  };
  const host = recordingEnvironment(320, true, {
    host: { sessions: testSessionHost({ pdf: { open: () => fixturePromise(() => document) } }) },
  });
  const pdf = new PdfPages();
  pdf.mount(host.renderer, "pdf", host.environment);
  const thumbs = new PdfThumbnails(pdf);
  const renderer = host.renderer;
  const mounted = thumbs.mount(renderer, "thumbs", host.environment);
  pdf.open(new Uint8Array([1]));
  await settle();
  // Every other plain key (Zoom's `+`) reaches the window's commands.
  expect(thumbs.state.interactions.localKeys).toEqual(["Enter", " "]);
  for (const item of thumbs.childNodes) expect(item.state.interactions.keyboard).toBeUndefined();
  const response = renderer.emit({
    type: "key",
    id: thumbs.childNodes[2].id,
    kind: "down",
    inText: false,
    key: "Enter",
    code: "Enter",
    modifiers: { shift: false, ctrl: false, meta: false, alt: false },
    repeat: false,
    composing: false,
  });
  expect(response).toMatchObject({ type: "consume" });
  expect(pdf.getPage()).toBe(2);
  mounted.dispose();
  thumbs.dispose();
  pdf.dispose();
  host.environment.dispose();
});
