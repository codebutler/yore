import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { packAssets } from "../fonts/pack.ts";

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

export const repository = fileURLToPath(new URL("../../../../", import.meta.url));

export function buildStandalone(options: {
  name: string;
  entry: URL;
  assets: readonly string[];
  sqlite?: boolean;
}) {
  const [renderer, destination, yoga] = process.argv.slice(2);
  if (!renderer || !destination)
    throw new Error("Expected a Skia FFI profile, build directory and optional Yoga FFI profile");
  const out = resolve(destination);
  const base = readProfile(resolve(renderer));
  const profiles = [base];
  if (yoga) profiles.push(readProfile(resolve(yoga)));
  profiles.push(readProfile(packAssets(repository, join(out, "fonts"), options.assets)));
  if (options.sqlite) {
    const source = fileURLToPath(new URL("../sqlite/preferences.c", import.meta.url));
    const object = join(out, "preferences.o");
    execFileSync("xcrun", [
      "clang",
      "-O2",
      "-Wall",
      "-Wextra",
      "-Werror",
      "-c",
      source,
      "-o",
      object,
    ]);
    const sdk = execFileSync("xcrun", ["--show-sdk-path"], { encoding: "utf8" }).trim();
    const preferences = readProfile(fileURLToPath(new URL("../sqlite/ffi.json", import.meta.url)));
    preferences.libraries.push(object, join(sdk, "usr/lib/libsqlite3.tbd"));
    profiles.push(preferences);
  }
  const path = join(out, options.name + ".ffi.json");
  writeFileSync(
    path,
    JSON.stringify(
      {
        ...base,
        functions: profiles.flatMap((profile) => profile.functions),
        libraries: profiles.flatMap((profile) => profile.libraries),
        system_libraries: [
          ...new Set(profiles.flatMap((profile) => profile.system_libraries ?? [])),
        ],
      },
      null,
      2,
    ) + "\n",
  );
  execFileSync(
    process.env.SCRIPTC ?? "scriptc",
    [
      "build",
      fileURLToPath(options.entry),
      "--node-islands=off",
      "--ffi",
      path,
      "-o",
      join(out, options.name),
    ],
    { stdio: "inherit" },
  );
}
