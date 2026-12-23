import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNativeVfs } from "../../system/apps/internal/native-app-vfs.ts";
import { bindFileSystem } from "../../system/files/internal/files-binding.ts";
import { setCode } from "./form-model.ts";
import { snapshotLibraries } from "./libraries.ts";
import type { FileProgram } from "../../system/scripting/internal/script-run.ts";
import { installedAppProgram, type AdmitProgram } from "./made-app.ts";
import { setImportRoots } from "../module-names.ts";
import { addModule, blankProject, serializeProject, setModuleCode } from "./project-model.ts";

test("an installed app runs its saved relative libraries after the Home library changes", async () => {
  const rootDirectory = await mkdtemp(join(tmpdir(), "yore-installed-library-"));
  const vfs = createNativeVfs({ rootDirectory, catalog: {} });
  await vfs.init();
  const unbind = bindFileSystem(vfs);
  try {
    const sourcePath = "/Home/Documents/Program.wrench";
    const libraryPath = "/Home/Documents/Library.wrench";
    const source = blankProject();
    const project = {
      ...source,
      forms: source.forms.map((form) => ({
        ...form,
        doc: setCode(form.doc, 'import "Library.wrench" for Library\nclass Window1 is Window {}'),
      })),
    };
    const added = addModule({ ...blankProject(), forms: [] });
    const library = setModuleCode(added.project, added.id, "class Library {}");
    const originalLibrary = serializeProject(library);
    await vfs.write(libraryPath, { type: "wrench", body: originalLibrary });
    await vfs.write(sourcePath, { type: "wrench", body: serializeProject(project) });
    const libraries = await snapshotLibraries(project, sourcePath, (path) =>
      vfs.readText(path).catch(() => null),
    );
    expect(libraries.problems).toHaveLength(0);
    await vfs.mkdir("/Home/Library/apps");
    await vfs.mkdir("/Home/Library/apps/Installed Apps");
    await vfs.write("/Home/Library/apps/Installed Apps/Program.wap", {
      type: "wap",
      body: serializeProject(project),
      sourcePath,
      libraries: libraries.texts,
    });
    await vfs.remove(libraryPath);

    const asked: FileProgram[] = [];
    const load = (admit?: AdmitProgram) =>
      installedAppProgram(
        "/Apps/Program.wap",
        "Program",
        "/Apps",
        undefined,
        undefined,
        false,
        admit,
      )();
    const program = await load((it) => {
      asked.push(it);
      return Promise.resolve();
    });
    // Asked about all it runs, before it has it.
    expect(asked).toEqual([
      {
        kind: "app",
        name: "Program",
        path: "/Apps/Program.wap",
        text: serializeProject(project),
        libraries: { [libraryPath]: originalLibrary },
      },
    ]);
    const refused = new Error("no");
    expect(await load(() => Promise.reject(refused)).catch((e: unknown) => e)).toBe(refused);
    expect(await load().catch(String)).toContain("nothing here can ask");
    expect(program.file).toBe(sourcePath);
    expect(program.libraries).toEqual({ [libraryPath]: originalLibrary });
  } finally {
    unbind();
    await vfs.dispose();
    await rm(rootDirectory, { recursive: true, force: true });
  }
});

test("a carried project runs its carried libraries, under this realm's import roots, reading no file", async () => {
  // A packaged app: no file system is bound, so a read would throw.
  const source = blankProject();
  const project = {
    ...source,
    forms: source.forms.map((form) => ({
      ...form,
      doc: setCode(
        form.doc,
        'import "@libraries/Library.wrench" for Library\nclass Window1 is Window {}',
      ),
    })),
  };
  const text = serializeProject(project);
  setImportRoots({ libraries: "/Users/someone/Libraries" });
  try {
    const carried = {
      text: () => Promise.resolve(text),
      libraries: { "@libraries/Library.wrench": "class Library {}" },
    };
    const load = (shipped?: boolean) =>
      installedAppProgram("/Apps/Program.wap", "Program", "/Apps", undefined, carried, shipped)();
    const program = await load();
    // Trusted only when the package says it is the desktop's own.
    expect(program.shipped).toBeUndefined();
    expect((await load(true)).shipped).toBe(true);
    expect(program.file).toBeUndefined();
    expect(program.libraries).toEqual({
      "/Users/someone/Libraries/Library.wrench": "class Library {}",
    });
  } finally {
    setImportRoots(null);
  }
});

test("a shipped project is trusted only when every library it runs ships too", async () => {
  const rootDirectory = await mkdtemp(join(tmpdir(), "yore-shipped-library-"));
  const plain = serializeProject(blankProject());
  const source = blankProject();
  const importing = serializeProject({
    ...source,
    forms: source.forms.map((form) => ({
      ...form,
      doc: setCode(
        form.doc,
        'import "/Home/Documents/Library.wrench" for Library\nclass Window1 is Window {}',
      ),
    })),
  });
  const bodies: Record<string, string> = { "plain.wap": plain, "importing.wap": importing };
  const vfs = createNativeVfs({
    rootDirectory,
    catalog: {},
    bundledWaps: ["Plain", "Importing"].map((name) => ({
      path: `/Apps/Accessories/${name}.wap`,
      url: `file:///${name.toLowerCase()}.wap`,
      icon: "px-wrench",
      present: () => ({}),
    })),
    readBundledBody: (url) => Promise.resolve(bodies[url.slice("file:///".length)] ?? ""),
  });
  await vfs.init();
  const unbind = bindFileSystem(vfs);
  try {
    const added = addModule({ ...blankProject(), forms: [] });
    const library = setModuleCode(added.project, added.id, "class Library {}");
    await vfs.write("/Home/Documents/Library.wrench", {
      type: "wrench",
      body: serializeProject(library),
    });
    const asked: string[] = [];
    const load = (name: string, shipped: boolean) =>
      installedAppProgram(
        `/Apps/Accessories/${name}.wap`,
        name,
        "/Apps/Accessories",
        undefined,
        undefined,
        shipped,
        (it) => {
          asked.push(it.name);
          return Promise.resolve();
        },
      )();
    expect((await load("Plain", true)).shipped).toBe(true);
    expect(asked).toEqual([]);
    // The user's library is the user's code: the program is not trusted.
    expect((await load("Importing", true)).shipped).toBeUndefined();
    expect((await load("Plain", false)).shipped).toBeUndefined();
    expect(asked).toEqual(["Importing", "Plain"]);
  } finally {
    unbind();
    await vfs.dispose();
    await rm(rootDirectory, { recursive: true, force: true });
  }
});

test("only an app built with its project is a package; a file run as a program is asked about", async () => {
  const text = serializeProject(blankProject());
  const libraries = { "@libraries/Cards.wrench": "" };
  const carried = { text: () => Promise.resolve(text), libraries };
  const load = (admit?: AdmitProgram) =>
    installedAppProgram("/a/Feeds.wap", "Feeds", "/a", undefined, carried, false, admit)();
  const built = await load();
  expect([built.packaged, built.source]).toEqual([true, undefined]);
  const file = await load(() => Promise.resolve());
  expect([file.packaged, file.source]).toEqual([undefined, { text, libraries }]);
});
