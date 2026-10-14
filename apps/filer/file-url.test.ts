import { expect, test } from "bun:test";
import { filePathOfUrl } from "./file-url.ts";

test("a file: URL names a VFS path", () => {
  expect(filePathOfUrl(new URL("file:///Home/Documents/My%20Notes%20%26%20Co.txt"))).toBe(
    "/Home/Documents/My Notes & Co.txt",
  );
  expect(filePathOfUrl(new URL("file:///Home/Documents/"))).toBe("/Home/Documents");
  expect(filePathOfUrl(new URL("file:///"))).toBe("/");
  expect(filePathOfUrl(new URL("file://server/share/a.txt"))).toBeNull();
  expect(filePathOfUrl(new URL("https://example.com/a.txt"))).toBeNull();
  expect(filePathOfUrl(new URL("file:///Home/%E0%A4%A"))).toBeNull();
});

test("a path written with every segment encoded comes back", () => {
  for (const path of ["/Home/Desktop/a b.png", "/Home/Documents/100% #1?.txt", "/Home/ünï.md"]) {
    const url = "file://" + path.split("/").map(encodeURIComponent).join("/");
    expect(filePathOfUrl(new URL(url))).toBe(path);
  }
});
