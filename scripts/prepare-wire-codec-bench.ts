// Optional developer-only setup. Installs a pinned control into /tmp, never into
// the project. Builds a standalone browser module (no native Node extension).
// Run: bun scripts/prepare-wire-codec-bench.ts
// Then in agent-browser eval import a data:text/javascript;base64 URL containing
// the printed bundle's bytes and call its exported run({ n, samples }). This is
// an offline, self-contained bundle: no CDN or production dependency.
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
const directory = await mkdtemp(join(tmpdir(), "yore-wire-codecs-"));
const version = "1.12.1";
await writeFile(
  join(directory, "package.json"),
  JSON.stringify({ private: true, dependencies: { msgpackr: version } }),
);
const install = Bun.spawn(["bun", "install", "--ignore-scripts"], {
  cwd: directory,
  stdout: "inherit",
  stderr: "inherit",
});
if (await install.exited) throw new Error("Optional msgpackr installation failed");
const entry = join(directory, "entry.ts");
await writeFile(
  entry,
  `import * as msgpackr from "msgpackr";
import { runWireCodecs } from ${JSON.stringify(new URL("./bench-wire-codecs.ts", import.meta.url).pathname)};
export function run(options = {}) { return runWireCodecs(msgpackr, { ...options, version: ${JSON.stringify(version)} }); }
`,
);
const output = await Bun.build({
  entrypoints: [entry],
  target: "browser",
  format: "esm",
  outdir: directory,
  naming: "control.mjs",
});
if (!output.success) throw new Error(output.logs.map(String).join("\n"));
console.log(join(directory, "control.mjs"));
