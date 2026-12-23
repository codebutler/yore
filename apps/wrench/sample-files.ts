// Shared Wrench libraries used by installed projects and templates.
import type { UiEnvironment } from "../../sdk/gui/environment.ts";
import { appDataFolder, mkdir, stat, write } from "../../sdk/system/files.ts";
import { resolveLibraryPath } from "../../sdk/wren/runtime/libraries.ts";
import { controlsFolder, libraryImportName, SAMPLES } from "./sample-catalog.ts";

/** Where each shipped library goes: its path → the sample file. A sample's
 *  `libraries` are named as its imports name them (`@libraries/…`), so the
 *  import resolver says where they are (its roots are registered by
 *  sdk/wren/import-roots.ts, which the shell's seeding loads). */
export function wrenchLibraryFiles(): Map<string, string> {
  const files = new Map<string, string>();
  const place = (name: string) => {
    const path = resolveLibraryPath("/", name);
    if (!path.startsWith("/")) throw new Error(`wrench: no folder for the import ${name}`);
    return path;
  };
  for (const sample of SAMPLES) {
    for (const [name, source] of Object.entries(sample.libraries ?? {}))
      files.set(place(name), source);
    if (sample.category !== "libraries") continue;
    const path =
      sample.file === "review-controls.wrench"
        ? `${controlsFolder()}/${sample.title}.wrench`
        : place(libraryImportName(sample.title));
    if (![...files.values()].includes(sample.file)) files.set(path, sample.file);
  }
  return files;
}

type Assets = UiEnvironment["services"]["assets"];

async function shippedText(assets: Assets, source: string): Promise<string> {
  return new TextDecoder().decode(await assets.read(`apps/wrench/samples/${source}`));
}

/** Whether the library at `path` is still the one Yore put there: an app made
 *  with it has no more of anybody else's text in it than Yore's own. */
export async function isShippedLibrary(
  assets: Assets,
  path: string,
  text: string,
): Promise<boolean> {
  const source = wrenchLibraryFiles().get(path);
  if (!source) return false;
  return text === (await shippedText(assets, source).catch(() => null));
}

export async function seedWrenchLibraries(assets: Assets): Promise<void> {
  await mkdir(appDataFolder("wrench"));
  for (const [path, source] of wrenchLibraryFiles()) {
    await mkdir(path.slice(0, path.lastIndexOf("/")));
    if (await stat(path)) continue;
    const body = await shippedText(assets, source);
    await write(path, { type: "wrench", creator: "wrench", body });
  }
}
