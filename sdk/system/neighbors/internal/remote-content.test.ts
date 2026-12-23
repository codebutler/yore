import { expect, test } from "bun:test";
import { withContent } from "./remote-content.ts";

const url = (text: string, mime = "text/plain") =>
  `data:${mime};base64,${btoa(String.fromCharCode(...new TextEncoder().encode(text)))}`;

test("words are words, whichever way a neighbor sent them", () => {
  for (const sent of [
    { type: "txt", body: "Milk é", text: true },
    { type: "txt", body: "Milk é" }, // a host that does not say
    { type: "txt", body: url("Milk é") }, // one that sent the bytes of it
    { type: "page", body: url("Milk é", "application/octet-stream") },
  ])
    expect(withContent(sent)).toEqual({ type: sent.type, body: "Milk é" });
  // Words that look like a data URL are taken as such only when they may be.
  const looks = url("no");
  expect(withContent({ type: "note", body: looks, text: true })).toEqual({
    type: "note",
    body: looks,
  });
  expect(withContent({ type: "note", body: "data:, or not" }).body).toBe("data:, or not");
  expect(withContent({ type: "note", body: "data:x;base64,!!" }).body).toBe("data:x;base64,!!");
});

test("bytes are a blob, and a picture stays as a picture painted here is", async () => {
  const pdf = withContent({
    type: "file",
    name: "a.pdf",
    body: url("%PDF-1.4", "application/pdf"),
  });
  expect(pdf).toMatchObject({ type: "file", name: "a.pdf", body: null });
  const blob = pdf["blob"] as Blob;
  expect(blob.type).toBe("application/pdf");
  expect(await blob.text()).toBe("%PDF-1.4");
  const song = withContent({ type: "music", body: url("words?", "audio/midi") });
  expect(song["blob"]).toBeInstanceOf(Blob);
  const picture = { type: "image", body: url("x", "image/png") };
  expect(withContent(picture)).toEqual(picture);
  expect(withContent({ type: "file", body: null })).toEqual({ type: "file", body: null });
});
