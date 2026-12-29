import { expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  openersOf,
  readMimeApps,
  readMimeDatabase,
  setDefaultApp,
  typeLabel,
  withDefaultApp,
} from "./mime.ts";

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

test("choosing a program for good leaves every other line of the user's list alone", () => {
  const before = [
    "# mine",
    "[Added Associations]",
    "text/plain=vim.desktop;ide.desktop;",
    "",
    "[Default Applications]",
    "image/png=gimp.desktop",
    "text/plain=vim.desktop",
    "",
    "[Removed Associations]",
    "text/plain=ide.desktop;foot.desktop;",
    "audio/mpeg=foot.desktop;",
    "",
  ].join("\n");
  expect(withDefaultApp(before, "text/plain", "ide")).toBe(
    [
      "# mine",
      "[Added Associations]",
      "text/plain=ide.desktop;vim.desktop;",
      "",
      "[Default Applications]",
      "image/png=gimp.desktop",
      "text/plain=ide.desktop;",
      "",
      "[Removed Associations]",
      "text/plain=foot.desktop;",
      "audio/mpeg=foot.desktop;",
      "",
    ].join("\n"),
  );
  expect(withDefaultApp("", "text/plain", "ide")).toBe(
    "[Default Applications]\ntext/plain=ide.desktop;\n\n[Added Associations]\ntext/plain=ide.desktop;\n",
  );
});

test("what the user chose comes before the session's own defaults", () => {
  const home = mkdtempSync(join(tmpdir(), "yore-mime-"));
  try {
    const config = join(home, "config");
    const system = join(home, "share");
    mkdirSync(config);
    mkdirSync(join(system, "applications"), { recursive: true });
    writeFileSync(
      join(system, "applications/yore-mimeapps.list"),
      "[Default Applications]\ntext/plain=computer.yore.text.desktop\n",
    );
    // Kept in another folder, as many keep such files.
    writeFileSync(join(home, "kept.list"), "[Default Applications]\nimage/png=gimp.desktop\n");
    symlinkSync(join(home, "kept.list"), join(config, "mimeapps.list"));
    const opener = () =>
      openersOf(
        ["text/plain"],
        readMimeApps({ desktop: "yore", configFolders: [config], dataFolders: [system] }),
        [
          { id: "computer.yore.text", types: ["text/plain"] },
          { id: "vim", types: [] },
        ],
      )[0];
    expect(opener()).toBe("computer.yore.text");
    setDefaultApp({ desktop: "yore", config, type: "text/plain", id: "vim" });
    expect(opener()).toBe("vim");
    expect(readFileSync(join(home, "kept.list"), "utf8")).toContain("image/png=gimp.desktop");
    // The user's list for this desktop alone would hide it.
    writeFileSync(
      join(config, "yore-mimeapps.list"),
      "[Default Applications]\ntext/plain=computer.yore.text.desktop\n",
    );
    setDefaultApp({ desktop: "yore", config, type: "text/plain", id: "vim" });
    expect(opener()).toBe("vim");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a list that cannot be read is left alone, and one that can keeps all it has", () => {
  const config = mkdtempSync(join(tmpdir(), "yore-mime-"));
  const list = join(config, "mimeapps.list");
  const choose = () => {
    setDefaultApp({ desktop: "yore", config, type: "text/plain", id: "vim" });
  };
  try {
    // A letter of an older encoding, in a comment.
    const before = Buffer.from(
      "# caf\xe9\n[Default Applications]\nimage/png=a.desktop\n",
      "latin1",
    );
    writeFileSync(list, before);
    chmodSync(list, 0o640);
    choose();
    const after = readFileSync(list);
    expect(after.subarray(0, 6)).toEqual(before.subarray(0, 6));
    expect(after.toString("latin1")).toContain("image/png=a.desktop");
    expect(statSync(list).mode & 0o777).toBe(0o640);
    // What stands there cannot be read as a file.
    rmSync(list);
    mkdirSync(list);
    expect(choose).toThrow();
    // A link to a file that is not there yet stays one.
    rmSync(list, { recursive: true });
    symlinkSync("elsewhere.list", list);
    choose();
    expect(readFileSync(join(config, "elsewhere.list"), "utf8")).toContain("vim.desktop");
    expect(readdirSync(config).sort()).toEqual(["elsewhere.list", "mimeapps.list"]);
  } finally {
    rmSync(config, { recursive: true, force: true });
  }
});

test("a group that is in the list twice says one thing", () => {
  const twice = "[Default Applications]\ntext/plain=a.desktop\n[Default Applications]\n";
  const next = withDefaultApp(`${twice}text/plain=b.desktop\n`, "text/plain", "ide");
  expect(next).toContain(
    "[Default Applications]\ntext/plain=ide.desktop;\n[Default Applications]\n",
  );
  expect(next).not.toContain("b.desktop");
});

test("a type goes by the name the system gives it", () => {
  const read = files({
    "/usr/share/mime/image/png.xml":
      '<mime-type><comment xml:lang="de">PNG-Bild</comment><comment>PNG &amp; image</comment></mime-type>',
  });
  expect(typeLabel("image/png", ["/usr/share"], read)).toBe("PNG & image");
  expect(typeLabel("text/x-new", ["/usr/share"], read)).toBe("text/x-new");
});
