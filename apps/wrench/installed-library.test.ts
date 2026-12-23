// A made Hearts keeps the Card Table Library it imports as
// `@libraries/Card Table.wrench`: Make App snapshots it from the user's
// library folder, and the installed app finds it there by that name.
import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNativeVfs } from "../../sdk/system/apps/internal/native-app-vfs.ts";
import { bindFileSystem } from "../../sdk/system/files/internal/files-binding.ts";
import { registerDesktopImportRoots } from "../../sdk/wren/import-roots.ts";
import { snapshotLibraries } from "../../sdk/wren/runtime/libraries.ts";
import { installedAppProgram } from "../../sdk/wren/runtime/made-app.ts";
import { parseProject } from "../../sdk/wren/runtime/project-model.ts";
import { wrenchLibraryFiles } from "./sample-files.ts";

const SAMPLES = join(import.meta.dir, "samples");

test("an installed card game keeps the library its @libraries/ import names", async () => {
  const rootDirectory = await mkdtemp(join(tmpdir(), "yore-installed-hearts-"));
  const vfs = createNativeVfs({ rootDirectory, catalog: {} });
  await vfs.init();
  const unbind = bindFileSystem(vfs);
  registerDesktopImportRoots();
  try {
    const library = "/Home/Library/wrench/Libraries/Card Table.wrench";
    expect(wrenchLibraryFiles().get(library)).toBe("card-table-library.wrench");
    const libraryText = await readFile(join(SAMPLES, "card-table-library.wrench"), "utf8");
    await vfs.mkdir("/Home/Library/wrench");
    await vfs.mkdir("/Home/Library/wrench/Libraries");
    await vfs.write(library, { type: "wrench", body: libraryText });
    const heartsText = await readFile(join(SAMPLES, "hearts.wrench"), "utf8");
    const sourcePath = "/Home/Documents/Hearts.wrench";
    await vfs.write(sourcePath, { type: "wrench", body: heartsText });
    const hearts = parseProject(heartsText);
    const snapshot = await snapshotLibraries(hearts, sourcePath, (path) =>
      vfs.readText(path).catch(() => null),
    );
    expect(snapshot.problems).toEqual([]);
    expect(Object.keys(snapshot.texts)).toEqual([library]);
    await vfs.mkdir("/Home/Library/apps");
    await vfs.mkdir("/Home/Library/apps/Installed Apps");
    await vfs.write("/Home/Library/apps/Installed Apps/Hearts.wap", {
      type: "wap",
      body: heartsText,
      sourcePath,
      libraries: snapshot.texts,
    });
    const program = await installedAppProgram(
      "/Apps/Hearts.wap",
      "Hearts",
      "/Apps",
      "hearts-example",
      undefined,
      false,
      () => Promise.resolve(),
    )();
    expect(Object.keys(program.libraries ?? {})).toEqual([library]);
  } finally {
    unbind();
    await vfs.dispose();
    await rm(rootDirectory, { recursive: true, force: true });
  }
});
