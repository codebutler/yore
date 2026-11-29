import { z } from "zod";

// Native build scripts record the SDL library used by the native host here.
// Check the serialized path before handing it to dlopen in diagnostic clients.
const manifestSchema = z.looseObject({ sdl: z.looseObject({ path: z.string() }) });

export function parseSdlBuildManifest(serialized: string) {
  return manifestSchema.parse(JSON.parse(serialized));
}
