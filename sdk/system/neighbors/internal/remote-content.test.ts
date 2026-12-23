import { expect, test } from "bun:test";
import { knownFields, sharedTarget, webAddress, withContent } from "./remote-content.ts";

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
    target: "/Home/x",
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

test("a shortcut leads to a web page, and to nothing else outside the shared folders", () => {
  expect(webAddress("shortcut", "https://example.com/a")).toBe("https://example.com/a");
  expect(webAddress("shortcut", "https://example.com/100%#link")).toBe(
    "https://example.com/100%#link",
  );
  // One that carries an app's address, as Yore's own share links do.
  for (const address of [
    "https://x.test/#link=settings-sync%3Ajoin%3Fs%3D1",
    "https://x.test/#link=settings-sync:join?s=1",
    "HTTPS://X.TEST/#LINK=SETTINGS-SYNC%3AJOIN%3FS%3D1",
    "https://x.test/#link=settings-sync%253Ajoin%253Fs%253D1",
    "https://x.test/#%6Cink%3Dsettings-sync%3Ajoin",
    "https://x.test/%2523link%253Dsettings-sync%253Ajoin",
    "https://x.test/a?b=%ff#link=%zz",
  ])
    expect(webAddress("shortcut", address)).toBeNull();
  expect(webAddress("shortcut", "HTTP://example.com")).toBe("http://example.com/");
  for (const [type, target] of [
    ["alias", "https://example.com/"],
    ["shortcut", "/Shared/x"],
    ["shortcut", "example.com"],
    ["shortcut", 1],
    ...[
      "settings-sync:join?s=x",
      "buzz:",
      "yfp://x/Shared",
      "javascript:x",
      "data:text/html,x",
      "file:///x",
    ].map((address) => ["shortcut", address]),
  ] as const)
    expect(webAddress(type, target)).toBeNull();
});

test("an alias leads into the folders its neighbor shares, or nowhere", () => {
  const to = (target: unknown, type = "alias") =>
    sharedTarget({ type, target }, ["/Shared", "/Documents/Work"]);
  expect(to("/Shared")).toBe("/Shared");
  expect(to("/Documents/Work/a b.txt")).toBe("/Documents/Work/a b.txt");
  expect(to("/Shared/x", "shortcut")).toBe("/Shared/x");
  expect(to("/Home/Shared/x")).toBe("/Shared/x"); // as an older host says it
  for (const target of [
    "/Home/Documents/x",
    "/Documents/x",
    "/SharedToo",
    "/Shared/../Documents/x",
    "/Home/Shared/../x",
    "/Neighbors/Me/Shared/x",
    "/",
    "Shared/x",
    "https://example.com/",
    1,
  ])
    expect(to(target)).toBeNull();
  expect(to("/Shared/x", "note")).toBeNull();
});

test("a web address is looked at for a moment only, however it is made", () => {
  const nested = (times: number) => `https://x.test/%${"25".repeat(times)}41`;
  expect(webAddress("shortcut", nested(3))).toBe(nested(3));
  // Encoded over and over, it is refused and not followed to its end.
  expect(webAddress("shortcut", nested(9))).toBeNull();
  const fits = `https://x.test/%${"25".repeat(4000)}`;
  const long = `https://x.test/%${"25".repeat(1_000_000)}`;
  const start = performance.now();
  expect(webAddress("shortcut", fits)).toBeNull();
  expect(webAddress("shortcut", long)).toBeNull();
  expect(performance.now() - start).toBeLessThan(200);
  const page = `https://x.test/${"a".repeat(8000)}`;
  expect(webAddress("shortcut", page)).toBe(page);
  expect(webAddress("shortcut", `${page}${"a".repeat(8192)}`)).toBeNull();
});
