import { expect, test } from "bun:test";
import { recordFor } from "./doc-export-record.ts";

test("binary document exports remain byte-for-byte intact", async () => {
  const bytes = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55]);
  const record = recordFor(
    { label: "PDF", ext: "pdf", mime: "application/pdf", record: "file" },
    bytes,
    "slides.pdf",
  );

  expect(record.type).toBe("file");
  if (!("blob" in record)) throw new Error("expected an opaque file record");
  expect(record.mime).toBe("application/pdf");
  expect(record.origName).toBe("slides.pdf");
  expect(new Uint8Array(await record.blob.arrayBuffer())).toEqual(bytes);
});

test("new image exports are blob-backed while legacy data URLs decode to the same bytes", async () => {
  const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const meta = { label: "PNG", ext: "png", mime: "image/png", record: "image" };
  for (const source of [png, `data:image/png;base64,${Buffer.from(png).toString("base64")}`]) {
    const record = recordFor(meta, source, "image.png");
    expect(record).not.toHaveProperty("body");
    if (!("blob" in record)) throw new Error("expected a blob-backed image record");
    expect(record.blob.type).toBe("image/png");
    expect(new Uint8Array(await record.blob.arrayBuffer())).toEqual(png);
  }
});
