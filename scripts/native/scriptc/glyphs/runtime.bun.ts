import { mkdirSync } from "node:fs";
import { createNativeSkia } from "../../../../sdk/platform/native/skia/ffi.ts";
import { createNativeStorage } from "../../storage.ts";
import { appOptions } from "./options.ts";
import { runSingleApp, type SingleAppFactory } from "./app.ts";

export async function startBunApp(
  id: "toolkit" | "glyphs",
  factory: SingleAppFactory,
): Promise<void> {
  const args = process.argv.slice(2);
  const library = args.find((arg) => arg.startsWith("--library="))?.slice("--library=".length);
  if (!library)
    throw new Error("Pass --library=/absolute/libyore-skia.dylib for the Bun reference");
  const options = appOptions(
    args.filter((arg) => !arg.startsWith("--library=")),
    id,
  );
  if (options.app !== id) throw new Error(`This entry runs ${id}`);
  mkdirSync(options.profile, { recursive: true });
  const storage = createNativeStorage(options.profile);
  try {
    await runSingleApp(
      () => createNativeSkia(library, undefined, { systemFontFallback: true }),
      storage,
      options,
      factory,
      "bun-native-reference",
    );
  } finally {
    storage.dispose();
  }
}
