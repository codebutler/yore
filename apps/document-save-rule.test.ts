// Every app that writes documents says how (`DocumentCfg.save`): the document
// window runs it as it closes, and closes only once it succeeded. An app
// without one would lose the edits of a save that fails then. A reader
// (`canCreate: false`) writes nothing. An app that shares its documents says how
// a window leaves its session (`stopSharing`) too, which it does before that
// save, and makes the same last saves as it quits (`saveForQuit`).
import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const DECLARED = /: DocumentCfg = \{\n([\s\S]*?)\n {2}\};/g;

const configs = readdirSync(import.meta.dir, { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
  .flatMap((file) =>
    [...readFileSync(join(import.meta.dir, file), "utf8").matchAll(DECLARED)].map((found) => ({
      app: file.split(/[\\/]/)[0],
      text: found[1] ?? "",
    })),
  );

test("the document apps are found", () => {
  const apps = configs.map((config) => config.app);
  for (const app of ["brush", "burst", "groove", "page", "scribe", "sheet", "slide", "text"])
    expect(apps).toContain(app);
  expect(apps).toContain("viewer");
  expect(apps).toContain("wrench");
});

test("every app that writes its documents saves them as the window closes", () => {
  const without = configs
    .filter(({ text }) => !/^ {4}canCreate: false,/m.test(text) && !/^ {4}save: /m.test(text))
    .map((config) => config.app);
  expect(without).toEqual([]);
});

const sharing = configs.filter(({ app }) =>
  existsSync(join(import.meta.dir, app ?? "", "share.ts")),
);

test("every app that shares its documents ends the sharing before the last save", () => {
  const apps = sharing.map((config) => config.app);
  for (const app of ["brush", "burst", "page", "sheet", "slide", "text", "wrench"])
    expect(apps).toContain(app);
  const without = sharing
    .filter(({ text }) => !/^ {4}stopSharing: /m.test(text))
    .map((config) => config.app);
  expect(without).toEqual([]);
});

test("every app that shares its documents saves them as it quits", () => {
  const without = sharing
    .filter(({ app }) => {
      const source = readFileSync(join(import.meta.dir, app ?? "", "index.ts"), "utf8");
      const quit = source.slice(source.indexOf("function onQuit("));
      return !/saveForQuit\(/.test(quit.slice(0, quit.indexOf("\n  }\n")));
    })
    .map((config) => config.app);
  expect(without).toEqual([]);
});

const sources = readdirSync(import.meta.dir, { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
  .map((file) => ({
    app: file.split(/[\\/]/)[0] ?? "",
    text: readFileSync(join(import.meta.dir, file), "utf8"),
  }));
const having = (pattern: RegExp) =>
  [...new Set(sources.filter(({ text }) => pattern.test(text)).map(({ app }) => app))].sort();

test("every app that writes a file's text asks before it replaces another program's", () => {
  const writing = having(/\b(patch|write)ById\([^;]*?\bbody\b/);
  for (const app of ["stickies", "text", "wrench"]) expect(writing).toContain(app);
  const saving = having(/\bdocumentSaves\(/);
  // (Champagne's guest is a computer with its own programs and its own files.)
  expect(writing.filter((app) => !saving.includes(app))).toEqual(["champagne"]);
});

test("every app that writes documents can show the file again, as another program left it", () => {
  const saving = having(/\bdocumentSaves\(/);
  expect(saving).toContain("brush");
  const showing = having(/\bset(Window|Document)Revert\(/);
  expect(saving.filter((app) => !showing.includes(app))).toEqual([]);
});
