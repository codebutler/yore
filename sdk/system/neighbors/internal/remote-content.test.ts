import { expect, test } from "bun:test";
import { knownFields, withContent } from "./remote-content.ts";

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

test("of what a neighbor sends, only what a record from there may have is taken", () => {
  const fair = {
    name: "a.txt",
    type: "txt",
    path: "/Shared/a.txt",
    modifiedAt: 5,
    size: 3,
    icon: { base: "px-note", inside: "px-mail" },
    creator: "text",
  };
  const more = {
    id: "x",
    file: "https://example.com/a.txt",
    appId: "terminal",
    launchable: true,
    blob: {},
    blobs: [],
    forks: {},
    mime: "text/html",
    writable: true,
  };
  expect(knownFields({ ...fair, ...more, body: "words", text: true })).toEqual(fair);
  expect(withContent({ ...fair, ...more, body: "words", text: true })).toEqual({
    ...fair,
    body: "words",
  });
  expect(withContent({ ...fair, ...more })).toEqual({ ...fair, body: null });
  // Each of its own kind, or not at all.
  expect(
    knownFields({
      name: "../a",
      type: 1,
      path: "/Shared/../a",
      modifiedAt: "now",
      size: -1,
      icon: { base: "url(x)" },
      creator: {},
    }),
  ).toEqual({});
  expect(knownFields({ icon: "px-note" })).toEqual({ icon: "px-note" });
});

test("an alias points at a path, and a shortcut at one or at an address", () => {
  const target = (type: string, to: unknown) => knownFields({ type, target: to })["target"];
  expect(target("alias", "/Home/x")).toBe("/Home/x");
  expect(target("shortcut", "/Home/x")).toBe("/Home/x");
  expect(target("shortcut", "https://example.com/")).toBe("https://example.com/");
  expect(target("shortcut", "buzz:")).toBe("buzz:");
  for (const [type, to] of [
    ["alias", "https://example.com/"],
    ["alias", "/Shared/../../x"],
    ["alias", 1],
    ["shortcut", "javascript:x"],
    ["shortcut", "file:///x"],
    ["shortcut", "x"],
    ["note", "/Home/x"],
  ] as const)
    expect(target(type, to)).toBeUndefined();
});
