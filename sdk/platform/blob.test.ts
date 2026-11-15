import { expect, test } from "bun:test";
import { blobToDataUrl, scaleImage } from "./blob.ts";

test("Blob data URLs preserve binary bytes and FileReader's default MIME", async () => {
  const bytes = new Uint8Array([0, 255, 65]);
  expect(await blobToDataUrl(new Blob([bytes]))).toBe("data:application/octet-stream;base64,AP9B");
  const text = new Blob([bytes], { type: "text/plain" });
  expect(await blobToDataUrl(text)).toBe(`data:${text.type};base64,AP9B`);
});

test("image scaling requires a selected decoder host", async () => {
  {
    expect(scaleImage(new Blob(), { maxDim: 1 })).rejects.toThrow(
      "Image scaling host is not bound",
    );
    await Promise.resolve();
  }
});
