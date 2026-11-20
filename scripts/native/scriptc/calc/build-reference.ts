// bun build-reference.ts <renderer FFI profile> <output executable>
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { calcAssetPaths } from "./asset-paths.ts";

const [profilePath, target] = process.argv.slice(2);
if (!profilePath || !target)
  throw new Error("Expected a renderer FFI profile and output executable");
const root = fileURLToPath(new URL("../../../../", import.meta.url));
const profile = z
  .object({
    libraries: z.array(z.string()),
    system_libraries: z.array(z.string()),
    frameworks: z.array(z.string()),
  })
  .parse(JSON.parse(readFileSync(profilePath, "utf8")));
const archives = profile.libraries
  .filter((path) => path.endsWith(".a"))
  .map((path) => resolve(dirname(profilePath), path));
const skia = archives.find((path) => path.endsWith("/libyore-skia.a"));
if (!skia) throw new Error("Renderer FFI profile has no static Yore Skia archive");
const stage = mkdtempSync(join(tmpdir(), "calc-reference-build-"));
try {
  execFileSync(
    "clang++",
    [
      "-dynamiclib",
      "-o",
      join(stage, "renderer.dylib"),
      "-Wl,-force_load," + skia,
      ...archives.filter((path) => path !== skia),
      ...profile.system_libraries.map((lib) => "-l" + lib),
      ...profile.frameworks.flatMap((fw) => ["-framework", fw]),
    ],
    { stdio: "inherit" },
  );
  const offsets: Record<string, [number, number]> = {};
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (const name of calcAssetPaths(root)) {
    const bytes = readFileSync(join(root, name));
    offsets[name] = [size, bytes.length];
    chunks.push(bytes);
    size += bytes.length;
  }
  writeFileSync(join(stage, "assets.bin"), Buffer.concat(chunks));
  writeFileSync(join(stage, "assets.json"), JSON.stringify(offsets));
  writeFileSync(
    join(stage, "main.ts"),
    [
      'import library from "./renderer.dylib" with { type: "file" };',
      'import content from "./assets.bin" with { type: "file" };',
      'import offsets from "./assets.json";',
      "import { startReference } from " +
        JSON.stringify(fileURLToPath(new URL("./reference.ts", import.meta.url))) +
        ";",
      "await startReference(library, content, offsets);",
    ].join("\n"),
  );
  mkdirSync(dirname(resolve(target)), { recursive: true });
  execFileSync(
    process.execPath,
    ["build", "--compile", "--outfile=" + resolve(target), join(stage, "main.ts")],
    { stdio: "inherit" },
  );
} finally {
  rmSync(stage, { recursive: true, force: true });
}
