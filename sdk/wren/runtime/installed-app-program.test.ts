import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNativeVfs } from "../../system/apps/internal/native-app-vfs.ts";
import { bindFileSystem } from "../../system/files/internal/files-binding.ts";
import { setCode } from "./form-model.ts";
import { snapshotLibraries } from "./libraries.ts";
import { installedAppProgram } from "./made-app.ts";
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

    const program = await installedAppProgram("/Apps/Program.wap", "Program", "/Apps")();
    expect(program.file).toBe(sourcePath);
    expect(program.libraries).toEqual({ [libraryPath]: originalLibrary });
  } finally {
    unbind();
    await vfs.dispose();
    await rm(rootDirectory, { recursive: true, force: true });
  }
});
