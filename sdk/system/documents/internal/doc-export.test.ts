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
