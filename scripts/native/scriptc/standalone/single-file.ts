// A single macOS executable (`build-app.ts <app> --bun --single <template>`,
// build-single-desktop.ts): the fork-Bun template has every native library
// linked in (scripts/native/bun-single-file/build-template.sh), and the
// resources an app reads at run time are embedded in the executable's own
// payload, at `/$bunfs/root/app/<path>` beside its compiled entries, where
// node:fs, Bun.file and fetch read them as files. Nothing sits beside it.
import { execFileSync } from "node:child_process";
import { readdirSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** How an embedded resource is named in the executable: its path under the
 *  build's root (`app/...`), whole. An extensionless file keeps its bare
 *  name (the codebutler/bun bundler drops the dot of an empty `[ext]`). */
export const EMBEDDED_ASSET_NAMING = "[dir]/[name].[ext]";

/** The hardened runtime's entitlements: JIT for JavaScriptCore and wasm,
 *  camera and microphone (the release desktop's, release-signing.mjs). */
const ENTITLEMENTS = fileURLToPath(
  new URL("../../entitlements/yore-desktop.plist", import.meta.url),
);

/** Why `path` (a resource's path under the root) cannot be embedded, or
 *  null: native code loads only from a file on disk, so a single file
 *  cannot carry it. */
export function sidecarRefusal(path: string): string | null {
  if (/\.(?:dylib|node|so)$/.test(path) || /(?:^|\/)[^/]+\.framework\//.test(path))
    return `${path} is native code, which a single executable cannot load from its payload; link it into the template instead`;
  return null;
}

/** The module that embeds `files` (paths under `<source>/app`): one file
 *  import each, all listed in `embedded` so none is dropped as unused. */
export function embeddedResourcesModule(files: readonly string[]): string {
  const lines = files.map((file, i) => {
    // The bundler reads `?` and `#` in a specifier as a query or fragment.
    if (/[?#]/.test(file)) throw new Error(`Cannot embed ${file}: its name holds ? or #`);
    return `import r${String(i)} from ${JSON.stringify(`./app/${file}`)} with { type: "file" };`;
  });
  return [
    ...lines,
    `export const embedded: readonly string[] = [${files.map((_, i) => `r${String(i)}`).join(", ")}];`,
    "",
  ].join("\n");
}

/** Writes `<source>/resources.ts` embedding everything staged under
 *  `resources` (`<source>/app`); refuses native code. */
export function writeEmbeddedResources(source: string, resources: string): string[] {
  const files = readdirSync(resources, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(resources, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .sort();
  const refusals = files.map(sidecarRefusal).filter((why) => why !== null);
  if (refusals.length) throw new Error(refusals.join("\n"));
  writeFileSync(join(source, "resources.ts"), embeddedResourcesModule(files));
  return files;
}

/** Signs `executable` with the hardened runtime (ad hoc unless `identity`
 *  names a codesign identity) and checks the signature. */
export function signSingleExecutable(executable: string, identity = "-") {
  execFileSync(
    "/usr/bin/codesign",
    [
      "--force",
      "--options",
      "runtime",
      "--entitlements",
      ENTITLEMENTS,
      ...(identity === "-" ? [] : ["--timestamp"]),
      "--sign",
      identity,
      executable,
    ],
    { stdio: "inherit" },
  );
  execFileSync("/usr/bin/codesign", ["--verify", "--strict", "--verbose=2", executable], {
    stdio: "inherit",
  });
}
