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
  frameworks: z.array(z.string()).optional(),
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
  wren?: boolean;
  profileArgs?: string[];
}) {
  const [renderer, destination, yoga] = options.profileArgs ?? process.argv.slice(2);
  if (!renderer || !destination)
    throw new Error("Expected a Skia FFI profile, build directory and optional Yoga FFI profile");
  const out = resolve(destination);
  const base = readProfile(resolve(renderer));
  const profiles = [base];
  if (yoga) profiles.push(readProfile(resolve(yoga)));
  profiles.push(readProfile(packAssets(repository, join(out, "fonts"), options.assets)));
  if (options.wren) {
    const root = process.env.YORE_NATIVE_ROOT;
    if (!root) throw new Error("Set YORE_NATIVE_ROOT to the Wasmtime library build directory");
    const path = fileURLToPath(new URL("../probes/wasmtime/ffi-api.json", import.meta.url));
    const profile = schema.parse(JSON.parse(readFileSync(path, "utf8")));
    profiles.push({
      ...profile,
      libraries: profile.libraries.map((library) => resolve(root, library)),
    });
  }
  if (options.sqlite) {
    const sdk = execFileSync("xcrun", ["--show-sdk-path"], { encoding: "utf8" }).trim();
    for (const unit of ["preferences", "database"]) {
      const source = fileURLToPath(new URL("../sqlite/" + unit + ".c", import.meta.url));
      const object = join(out, unit + ".o");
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
      const profile = readProfile(
        fileURLToPath(
          new URL(
            unit === "database" ? "../sqlite/database-ffi.json" : "../sqlite/ffi.json",
            import.meta.url,
          ),
        ),
      );
      profile.libraries.push(object);
      profiles.push(profile);
    }
    base.libraries.push(join(sdk, "usr/lib/libsqlite3.tbd"));
    // The real-file calls (scripts/native/scriptc/real-files.ts): Yore
    // attributes and inode paths, the packaged app's file stack that comes
    // with its SQLite records.
    const realFiles = join(out, "real-files.o");
    execFileSync("xcrun", [
      "clang",
      "-O2",
      "-Wall",
      "-Wextra",
      "-Werror",
      "-c",
      fileURLToPath(new URL("../real-files/real-files.c", import.meta.url)),
      "-o",
      realFiles,
    ]);
    const profile = readProfile(fileURLToPath(new URL("../real-files/ffi.json", import.meta.url)));
    profile.libraries.push(realFiles);
    profiles.push(profile);
  }
  const path = join(out, options.name + ".ffi.json");
  writeFileSync(
    path,
    JSON.stringify(
      {
        ...base,
        frameworks: [...new Set(profiles.flatMap((profile) => profile.frameworks ?? []))],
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
