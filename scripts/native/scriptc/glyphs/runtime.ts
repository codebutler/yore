import { mkdirSync } from "node:fs";
import { createStaticNativeSkia } from "../skia/bindings.ts";
import { createScriptcStorage } from "../preferences.ts";
import { appOptions } from "./options.ts";
import { runSingleApp, type SingleAppFactory } from "./app.ts";

export async function startScriptcApp(
  id: "toolkit" | "glyphs",
  factory: SingleAppFactory,
): Promise<void> {
  const options = appOptions(process.argv.slice(2), id);
  if (options.app !== id) throw new Error(`This executable runs ${id}`);
  mkdirSync(options.profile, { recursive: true });
  const storage = createScriptcStorage(options.profile);
  try {
    await runSingleApp(
      () => createStaticNativeSkia(undefined, { systemFontFallback: true }),
      storage,
      options,
      factory,
      "scriptc",
    );
  } finally {
    storage.dispose();
  }
}
