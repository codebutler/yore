// bun build.ts <Skia and Yoga FFI profile> <build directory>
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const [renderer, destination] = process.argv.slice(2);
if (!renderer || !destination) throw new Error("Expected renderer FFI profile and build directory");
const out = resolve(destination);
const fonts = join(out, "fonts");
execFileSync(
  process.execPath,
  [fileURLToPath(new URL("../../fonts/build.ts", import.meta.url)), fonts],
  { stdio: "inherit" },
);
const schema = z.looseObject({
  ffi_format: z.literal(7),
  functions: z.array(z.unknown()),
  libraries: z.array(z.string()),
});
function readProfile(path: string) {
  const profile = schema.parse(JSON.parse(readFileSync(path, "utf8")));
  return {
    ...profile,
    libraries: profile.libraries.map((library) => resolve(dirname(path), library)),
  };
}
const base = readProfile(resolve(renderer));
const embedded = readProfile(join(fonts, "fonts.ffi.json"));
const profilePath = join(out, "calc-painter.ffi.json");
writeFileSync(
  profilePath,
  JSON.stringify(
    {
      ...base,
      functions: [...base.functions, ...embedded.functions],
      libraries: [...base.libraries, ...embedded.libraries],
    },
    null,
    2,
  ) + "\n",
);
execFileSync(
  process.env.SCRIPTC ?? "scriptc",
  [
    "build",
    fileURLToPath(new URL("./main.ts", import.meta.url)),
    "--ffi",
    profilePath,
    "-o",
    join(out, "calc-painter"),
  ],
  { stdio: "inherit" },
);
