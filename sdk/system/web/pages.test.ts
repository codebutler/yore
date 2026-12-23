import { expect, test } from "bun:test";
import { isPage, pageText } from "./pages.ts";

test("a page is a record of its kind, or a file named like one", () => {
  expect(isPage({ type: "webpage", name: "Home" })).toBe(true);
  expect(isPage({ type: "note", name: "Home" })).toBe(true);
  for (const name of ["index.html", "old.HTM", "a b.md", "long.markdown"])
    expect(isPage({ type: "file", name })).toBe(true);
  expect(isPage({ type: "file", name: "photo.png" })).toBe(false);
  expect(isPage({ type: "file", name: "html" })).toBe(false);
  expect(isPage({ type: "folder", name: "notes.md" })).toBe(false);
});

test("a record's text is its own", async () => {
  expect(await pageText({ type: "webpage", name: "a.md", path: "/x/a.md", body: "" })).toBe("");
  expect(await pageText({ type: "webpage", name: "a.md", body: "# A" })).toBe("# A");
});
