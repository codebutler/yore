import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const schema = z.looseObject({
  ffi_format: z.literal(7),
  functions: z.array(z.unknown()),
  libraries: z.array(z.string()),
  system_libraries: z.array(z.string()).optional(),
});
function readProfile(path: string) {
  const profile = schema.parse(JSON.parse(readFileSync(path, "utf8")));
  return {
    ...profile,
    libraries: profile.libraries.map((library) => resolve(dirname(path), library)),
  };
}
const [renderer, destination, yogaProfile] = process.argv.slice(2);
if (!renderer || !destination)
  throw new Error("Expected a Skia FFI profile, build directory and optional Yoga FFI profile");
const iconDirectory = "img/icons/pixelarticons";
const icons = readdirSync(fileURLToPath(new URL("../../../../" + iconDirectory, import.meta.url)))
  .filter((file) => file.endsWith(".svg"))
  .sort()
  .map((file) => iconDirectory + "/" + file);
const entry = fileURLToPath(new URL("./main.ts", import.meta.url));
const out = resolve(destination);
const fonts = join(out, "fonts");
execFileSync(
  process.execPath,
  [fileURLToPath(new URL("../fonts/build.ts", import.meta.url)), fonts, ...icons],
  { stdio: "inherit" },
);
const base = readProfile(resolve(renderer));
const yoga = yogaProfile ? readProfile(resolve(yogaProfile)) : undefined;
const embedded = readProfile(join(fonts, "fonts.ffi.json"));
const profilePath = join(out, "calc.ffi.json");
writeFileSync(
  profilePath,
  JSON.stringify(
    {
      ...base,
      system_libraries: [
        ...new Set([...(base.system_libraries ?? []), ...(yoga?.system_libraries ?? [])]),
      ],
      functions: [...base.functions, ...(yoga?.functions ?? []), ...embedded.functions],
      libraries: [...base.libraries, ...(yoga?.libraries ?? []), ...embedded.libraries],
    },
    null,
    2,
  ) + "\n",
);
execFileSync(
  process.env.SCRIPTC ?? "scriptc",
  ["build", entry, "--node-islands=off", "--ffi", profilePath, "-o", join(out, "calc")],
  { stdio: "inherit" },
);
