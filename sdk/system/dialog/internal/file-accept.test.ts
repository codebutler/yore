import { expect, test } from "bun:test";
import { acceptsFile } from "./file-accept.ts";
test("accept filters combine extensions and MIME types without depending on file kind", () => {
  expect(acceptsFile(".txt,image/*", "NOTES.TXT")).toBe(true);
  expect(acceptsFile(".txt,image/*", "photo.png")).toBe(true);
  expect(acceptsFile("image/*", "image-without-extension", "image/webp")).toBe(true);
  expect(acceptsFile("application/pdf", "document.pdf")).toBe(true);
  expect(acceptsFile(".txt,image/*", "payload.bin", "application/octet-stream")).toBe(false);
  expect(acceptsFile(".tar.gz", "archive.TAR.GZ")).toBe(true);
  expect(acceptsFile("invalid", "anything.bin")).toBe(true);
  expect(acceptsFile(undefined, "anything.bin")).toBe(true);
});
