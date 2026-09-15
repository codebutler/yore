#!/usr/bin/env bun
// Replay upstream fixtures against the actual vendored bundle. Source checkouts
// are inputs; this checker neither fetches code nor modifies those checkouts.
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const [current, proposal] = process.argv.slice(2).map((path) => resolve(path));
if (!current || !proposal)
  throw new Error("Usage: check-yoga-upstream.mjs <current source> <grid proposal source>");
const temp = await mkdtemp(join(tmpdir(), "yore-yoga-tests-"));
try {
  for (const [name, source] of [
    ["current", current],
    ["grid", proposal],
  ]) {
    const from = join(source, "javascript/tests");
    await cp(join(from, "tools"), join(temp, name, "tools"), { recursive: true });
    await cp(join(from, "generated"), join(temp, name, "generated"), { recursive: true });
    for (const file of await readdir(join(temp, name, "generated"))) {
      const path = join(temp, name, "generated", file);
      if (name === "grid" && !file.startsWith("grid")) {
        await rm(path, { recursive: true });
      } else if (name === "grid" && file.endsWith(".ts")) {
        // Only adapt explicit teardown names. Preserve every layout assertion.
        const source = await readFile(path, "utf8");
        await writeFile(
          path,
          source
            .replaceAll(".freeRecursive()", ".dispose()")
            .replaceAll("config.free()", "config.dispose()"),
        );
      }
    }
  }
  const bundle = fileURLToPath(new URL("../../vendor/yoga/yoga.mjs", import.meta.url));
  const moduleDir = join(temp, "node_modules/yoga-layout");
  await mkdir(moduleDir, { recursive: true });
  await writeFile(
    join(moduleDir, "package.json"),
    JSON.stringify({ name: "yoga-layout", type: "module", exports: "./index.mjs" }),
  );
  await writeFile(
    join(moduleDir, "index.mjs"),
    `export {default} from ${JSON.stringify(bundle)};\nexport * from ${JSON.stringify(bundle)};\n`,
  );
  const child = Bun.spawn(
    [process.execPath, "test", join(temp, "current/generated"), join(temp, "grid/generated")],
    { stdout: "inherit", stderr: "inherit" },
  );
  process.exitCode = await child.exited;
} finally {
  await rm(temp, { recursive: true, force: true });
}
