// Shared Wrench libraries used by installed projects and templates.
import type { UiEnvironment } from "../../sdk/gui/environment.ts";
import { mkdir, stat, write } from "../../sdk/system/files.ts";
import { SAMPLE_CONTROLS, SAMPLE_LIBRARIES, SAMPLES } from "./sample-catalog.ts";

export async function seedWrenchLibraries(
  assets: UiEnvironment["services"]["assets"],
): Promise<void> {
  const files = new Map<string, string>();
  for (const sample of SAMPLES) {
    for (const [path, source] of Object.entries(sample.libraries ?? {})) files.set(path, source);
    if (sample.category !== "libraries") continue;
    const folder = sample.file === "review-controls.wrench" ? SAMPLE_CONTROLS : SAMPLE_LIBRARIES;
    if (![...files.values()].includes(sample.file))
      files.set(`${folder}/${sample.title}.wrench`, sample.file);
  }
  await mkdir("/Home/Library/Wrench");
  for (const [path, source] of files) {
    await mkdir(path.slice(0, path.lastIndexOf("/")));
    if (await stat(path)) continue;
    const body = new TextDecoder().decode(await assets.read(`apps/wrench/samples/${source}`));
    await write(path, { type: "wrench", creator: "wrench", body });
  }
}
