// lib/store's persist with a relative path: the file is the running
// program's own, in its data folder. An app keeps it in its app data folder
// (`Files.appDataFolder(<app id>)`); a program that is no app (a script, a
// run in Wrench, a test) in a folder of its own named after it under the
// scripting service's data folder. An absolute path is kept as given.

import { afterEach, expect, test } from "bun:test";
import { createTestVM, type TestVM } from "./test-vm.ts";
import { recordSource, type RecordUnit } from "./runtime/record-model.ts";
import { instanceOf, stub } from "./bindings/define.ts";
import { Files } from "./generated/system/files/Files.ts";
import { FileWatch } from "./generated/system/files/FileWatch.ts";
import { makeProgram } from "../system/program/internal/program.ts";
import { vfsAppDataFolder } from "../system/files/internal/vfs-folders.ts";

const item: RecordUnit = {
  id: "r_item",
  name: "Item",
  fields: [{ name: "text", type: "String" }],
  rules: [],
};

let vm: TestVM | null = null;
afterEach(async () => {
  await vm?.dispose();
  vm = null;
});

/** Store.persist's Files members over an in-memory map. */
function filesIn(files: Map<string, string>) {
  return stub(Files, {
    appDataFolder: ({ id }) => vfsAppDataFolder(id),
    exists: ({ path }) => files.has(path),
    readText: ({ path }) => {
      const body = files.get(path);
      if (body === undefined) throw new Error(`ENOENT: ${path}`);
      return body;
    },
    writeText: ({ path, text }) => {
      files.set(path, text);
      return { path, id: "v_1", type: "txt", body: text };
    },
    mkdir: ({ path }) => {
      files.set(path, "<folder>");
      return { path, id: "v_2", type: "folder" };
    },
    watch: () =>
      instanceOf(FileWatch, {
        props: { active: { get: () => true } },
        methods: { cancel: () => undefined },
      }),
  });
}

async function persistedPath(spec: { title: string; app?: string }, path: string) {
  const files = new Map<string, string>();
  // The program each call is made by, as a ProgramSession supplies it.
  const program = makeProgram({ ...spec, path: "", end: () => undefined });
  vm = await createTestVM({
    stdlib: true,
    hosts: { bindings: [filesIn(files)], caller: () => ({ program }) },
  });
  await vm.interpret(
    `import "std/signal" for Signal\nimport "lib/store" for Store\n${recordSource(item)}\nSystem.print(Store.new(Item).persist(${JSON.stringify(path)}).path)`,
  );
  expect(vm.errors().map((e) => e.message)).toEqual([]);
  return vm.output().trim();
}

test("an app's relative persist path is in its app data folder", async () => {
  expect(await persistedPath({ title: "Telnet", app: "telnet" }, "Favorites.json")).toBe(
    `${vfsAppDataFolder("telnet")}/Favorites.json`,
  );
});

test("a program that is no app keeps a relative path in a folder named after it", async () => {
  expect(await persistedPath({ title: "Rolodex", app: "" }, "Data/cards.json")).toBe(
    `${vfsAppDataFolder("scripts")}/Data/Rolodex/Data/cards.json`,
  );
});

test("a program's name that is no folder name is made one", async () => {
  expect(await persistedPath({ title: "a/b", app: "" }, "x.json")).toBe(
    `${vfsAppDataFolder("scripts")}/Data/a-b/x.json`,
  );
  expect(await persistedPath({ title: "..", app: "" }, "x.json")).toBe(
    `${vfsAppDataFolder("scripts")}/Data/Untitled/x.json`,
  );
});

test("an absolute persist path is kept as given", async () => {
  const absolute = `${vfsAppDataFolder("elsewhere")}/x.json`;
  expect(await persistedPath({ title: "Telnet", app: "telnet" }, absolute)).toBe(absolute);
});
