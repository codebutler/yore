import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNativeVfs } from "../../system/apps/internal/native-app-vfs.ts";
import { setCode } from "./form-model.ts";
import { editableInstalledCopy, snapshotLibraries } from "./libraries.ts";
import {
  addModule,
  blankProject,
  parseProject,
  serializeProject,
  setModuleCode,
} from "./project-model.ts";

test("Save a Copy restores nested libraries after the installed app's source is deleted", async () => {
  const rootDirectory = await mkdtemp(join(tmpdir(), "yore-installed-copy-"));
  const vfs = createNativeVfs({ rootDirectory, catalog: {} });
  await vfs.init();
  try {
    const sourcePath = "/Home/Documents/Program.wrench";
    const firstPath = "/Home/Documents/First.wrench";
    const secondPath = "/Home/Documents/Second.wrench";
    const copyPath = "/Home/Documents/Wrench/Program %(1).wrench";
    const libraryFolder = "/Home/Documents/Wrench/Program %(1) Libraries";
    const source = blankProject();
    const project = {
      ...source,
      forms: source.forms.map((form) => ({
        ...form,
        doc: setCode(form.doc, 'import "First.wrench" for First\nclass Window1 is Window {}'),
      })),
    };
    const moduleProject = () => addModule({ ...blankProject(), forms: [] });
    const first = moduleProject();
    const second = moduleProject();
    const firstText = serializeProject(
      setModuleCode(first.project, first.id, 'import "Second.wrench" for Second\nclass First {}'),
    );
    const secondText = serializeProject(
      setModuleCode(second.project, second.id, "class Second {}"),
    );
    await vfs.write(firstPath, { type: "wrench", body: firstText });
    await vfs.write(secondPath, { type: "wrench", body: secondText });
    const snapshot = await snapshotLibraries(project, sourcePath, (path) =>
      vfs.readText(path).catch(() => null),
    );
    expect(snapshot.problems).toHaveLength(0);
    await vfs.remove(firstPath);
    await vfs.remove(secondPath);

    const copy = editableInstalledCopy(
      serializeProject(project),
      sourcePath,
      libraryFolder,
      snapshot.texts,
    );
    expect(copy.body).toContain("Program \\%(1) Libraries");
    await vfs.mkdir("/Home/Documents/Wrench");
    await vfs.mkdir(libraryFolder);
    for (const [path, body] of copy.libraries) await vfs.write(path, { type: "wrench", body });
    await vfs.write(copyPath, { type: "wrench", body: copy.body });

    const copiedSnapshot = await snapshotLibraries(
      parseProject(await vfs.readText(copyPath)),
      copyPath,
      (path) => vfs.readText(path).catch(() => null),
    );
    expect(copiedSnapshot.problems).toHaveLength(0);
    expect(Object.keys(copiedSnapshot.texts).sort()).toEqual([...copy.libraries.keys()].sort());
    expect(
      Object.values(copiedSnapshot.texts).some((text) => text.includes("class First {}")),
    ).toBe(true);
    expect(
      Object.values(copiedSnapshot.texts).some((text) => text.includes("class Second {}")),
    ).toBe(true);
  } finally {
    await vfs.dispose();
    await rm(rootDirectory, { recursive: true, force: true });
  }
});
