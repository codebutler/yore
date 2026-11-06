// External Bun-native reference driver. The real host owns rendering, factory,
// services and input decoding; this file supplies SDL samples and checks output.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { inventoryAssets, repository } from "./assets.mjs";
import { fileRecord, sourceRecord } from "./provenance.mjs";
import { toolkitScenario, glyphsFilterScenario } from "./scenario.mjs";
import { verifyNativeScenario } from "./assertions.mjs";

const args = process.argv.slice(2);
const arg = (name) => args.find((value) => value.startsWith(`--${name}=`))?.slice(name.length + 3);
for (const name of ["source-root", "library", "out"])
  if (!arg(name)) throw new Error(`Required --${name}=/absolute/path`);
const root = resolve(arg("source-root"));
const out = resolve(arg("out"));
const library = resolve(arg("library"));
const app = arg("app") ?? "glyphs";
if (!["toolkit", "glyphs"].includes(app)) throw new Error("--app must be toolkit or glyphs");
for (const source of [root, repository])
  if (out === source || out.startsWith(source + "/"))
    throw new Error("Evidence must be outside source checkouts");
if (existsSync(out) && readdirSync(out).length)
  throw new Error("Use a fresh empty evidence directory; preserve previous runs");
mkdirSync(out, { recursive: true });
const assets = inventoryAssets(root);
const before = sourceRecord(root);
const runs = [];
let verification;
function run(name, scenario) {
  const scenarioPath = join(out, `${name}-scenario.json`);
  writeFileSync(scenarioPath, JSON.stringify(scenario, null, 2) + "\n");
  const argv = [
    join(
      root,
      "scripts/native/scriptc/glyphs",
      app === "toolkit" ? "toolkit.bun.ts" : "main.bun.ts",
    ),
    `--library=${library}`,
    `--assets=${root}`,
    `--app=${app}`,
    `--profile=${join(out, name + "-profile")}`,
    `--scenario=${scenarioPath}`,
  ];
  const startedAt = new Date().toISOString();
  const result = spawnSync(process.execPath, argv, {
    cwd: out,
    encoding: "utf8",
    timeout: 120000,
    maxBuffer: 1 << 24,
  });
  writeFileSync(join(out, `${name}.stdout.log`), result.stdout ?? "");
  writeFileSync(join(out, `${name}.stderr.log`), result.stderr ?? "");
  runs.push({
    name,
    command: { executable: process.execPath, argv, cwd: out },
    startedAt,
    finishedAt: new Date().toISOString(),
    exitCode: result.status,
    signal: result.signal,
    error: result.error ? String(result.error) : null,
  });
  if (result.status !== 0) throw new Error(`${name} failed; inspect ${name}.stderr.log`);
  if (!result.stdout.includes("[bun-native-reference] clean shutdown"))
    throw new Error(`${name} did not report cleanup`);
}
try {
  run("baseline", {
    steps: [
      {
        type: "wait-for-text",
        text: app === "glyphs" ? `${assets.total} icons` : "Ready",
        maxFrames: 120,
      },
      ...(app === "glyphs" ? [{ type: "wait-for-assets", maxFrames: 120 }] : []),
      {
        type: "checkpoint",
        image: join(out, "baseline.png"),
        snapshot: join(out, "baseline.json"),
      },
    ],
  });
  const baseline = JSON.parse(readFileSync(join(out, "baseline.json"), "utf8"));
  const scenario =
    app === "toolkit" ? toolkitScenario(baseline, out) : glyphsFilterScenario(baseline, out);
  run("interaction", scenario);
  const snapshots = Object.fromEntries(
    scenario.steps
      .filter((step) => step.type === "checkpoint")
      .map((step) => [
        step.snapshot
          .split("/")
          .at(-1)
          .replace(/\.json$/, ""),
        JSON.parse(readFileSync(step.snapshot, "utf8")),
      ]),
  );
  verification = verifyNativeScenario(app, snapshots, assets);
} catch (error) {
  verification = {
    schema: 1,
    runtime: "bun-native-reference",
    app,
    passed: false,
    error: String(error),
  };
} finally {
  const after = sourceRecord(root);
  const unchangedSource = before.sha256 === after.sha256;
  if (!unchangedSource)
    verification = {
      ...verification,
      passed: false,
      sourceError: "Source changed during reference run",
    };
  const artifacts = readdirSync(out)
    .filter((path) => /\.(?:png|json|log)$/.test(path) && path !== "reference-evidence.json")
    .map((path) => fileRecord(join(out, path)));
  writeFileSync(
    join(out, "reference-evidence.json"),
    JSON.stringify(
      {
        schema: 1,
        runtime: "bun-native-reference",
        before,
        after,
        unchangedSource,
        bun: fileRecord(process.execPath),
        library: fileRecord(library),
        assetSha256: assets.sha256,
        runs,
        artifacts,
        verification,
      },
      null,
      2,
    ) + "\n",
  );
  console.log(JSON.stringify({ runtime: "bun-native-reference", app, out, verification }));
  if (!verification.passed) process.exitCode = 1;
}
