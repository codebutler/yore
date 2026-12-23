import { expect, test } from "bun:test";
import { openersOf, readMimeApps, readMimeDatabase } from "./mime.ts";

const files = (all: Record<string, string>) => (path: string) => all[path] ?? "";

const database = readMimeDatabase(
  ["/home/.local/share", "/usr/share"],
  files({
    "/usr/share/mime/globs2": [
      "# comment",
      "50:application/gzip:*.gz",
      "50:application/x-compressed-tar:*.tar.gz",
      "50:text/x-python:*.py",
      "50:text/x-makefile:makefile",
      "40:image/png:*.png",
      "50:text/x-readme:readme*",
    ].join("\n"),
    "/home/.local/share/mime/globs2": "50:application/x-mine:*.PNG",
    "/usr/share/mime/subclasses": [
      "text/x-python application/x-executable",
      "text/x-python text/plain",
      "application/x-compressed-tar application/gzip",
    ].join("\n"),
    "/usr/share/mime/aliases": "application/x-gzip application/gzip",
  }),
);

test("a name's longest ending says its type, and the user's own database wins", () => {
  expect(database.typeOf("a.tar.gz")).toBe("application/x-compressed-tar");
  expect(database.typeOf("a.GZ")).toBe("application/gzip");
  expect(database.typeOf("Makefile")).toBe("text/x-makefile");
  expect(database.typeOf("a.png")).toBe("application/x-mine");
  expect(database.typeOf("README")).toBeNull();
});

test("a type is also each it is a kind of", () => {
  expect(database.lineage("text/x-python")).toEqual([
    "text/x-python",
    "application/x-executable",
    "text/plain",
  ]);
  expect(database.lineage("text/x-new")).toEqual(["text/x-new", "text/plain"]);
  expect(database.lineage("application/x-gzip")).toEqual(["application/gzip"]);
});

test("the user's default opens a file, then who else can", () => {
  const apps = readMimeApps(
    { desktop: "yore", configFolders: ["/c", "/etc/xdg"], dataFolders: ["/usr/share"] },
    files({
      "/c/mimeapps.list": [
        "[Default Applications]",
        "text/plain=gone.desktop;vim.desktop;",
        "[Removed Associations]",
        "text/x-python=ide.desktop",
      ].join("\n"),
      "/etc/xdg/yore-mimeapps.list": "[Added Associations]\ntext/x-python=foot.desktop\n",
    }),
  );
  const claims = [
    { id: "computer.yore.text", types: ["text/plain"] },
    { id: "ide", types: ["text/x-python"] },
    { id: "vim", types: ["text/plain"] },
    { id: "foot", types: [] },
  ];
  expect(openersOf(database.lineage("text/x-python"), apps, claims)).toEqual([
    "foot",
    "vim",
    "computer.yore.text",
  ]);
  expect(openersOf(["image/png"], apps, claims)).toEqual([]);
});
