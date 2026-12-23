import { expect, test } from "bun:test";
import { contentOf, sendableRecord } from "./written-content.ts";

test("content in each of its forms, and an error for any other", async () => {
  const text = (content: Blob | string | null) =>
    content instanceof Blob ? content.text() : content;
  const blob = new Blob(["a"]);
  const bytes = new TextEncoder().encode("c");
  expect(await text(contentOf({ blobs: [blob, new Blob(["b"])] }))).toBe("ab");
  expect(await text(contentOf({ blob }))).toBe("a");
  expect(await text(contentOf({ blob, blobs: [] }))).toBe("a");
  expect(await text(contentOf({ body: blob }))).toBe("a");
  expect(await text(contentOf({ body: bytes }))).toBe("c");
  expect(await text(contentOf({ body: bytes.buffer }))).toBe("c");
  expect(contentOf({ body: "" })).toBe("");
  expect(contentOf({ type: "folder", blob: null })).toBeNull();
  for (const odd of [
    { blob: "a" },
    { blob: bytes },
    { blobs: blob },
    { blobs: [bytes] },
    { body: 1 },
  ])
    expect(() => contentOf(odd)).toThrow(TypeError);
});

test("a record goes to another computer with its content, or not at all", () => {
  const blob = new Blob(["a"]);
  expect(sendableRecord({ type: "file", blobs: [blob], size: 1 })).toEqual({
    type: "file",
    size: 1,
    blob,
  });
  expect(sendableRecord({ type: "note", body: "" })).toEqual({ type: "note", body: "" });
  expect(sendableRecord({ type: "folder" })).toEqual({ type: "folder" });
  for (const record of [{ type: "alias", target: "/x" }, { type: "file", size: 9 }, {}])
    expect(() => sendableRecord(record)).toThrow("no content of its own");
});
