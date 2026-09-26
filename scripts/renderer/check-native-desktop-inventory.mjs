#!/usr/bin/env bun
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import {
  BASELINE,
  EXPECTED_STATIC_APPS,
  buildInventory,
  compareFrozenInventory,
  sha256,
} from "./native-desktop-inventory-core.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const artifactPath = join(root, "docs/native-desktop-inventory.json");
const reviewPath = join(root, "docs/native-desktop-inventory-review.json");
const args = new Set(process.argv.slice(2));
if ([...args].some((arg) => arg !== "--write"))
  throw new Error("Usage: bun scripts/renderer/check-native-desktop-inventory.mjs [--write]");

function git(args, options = {}) {
  const run = spawnSync("git", args, {
    cwd: root,
    encoding: options.binary ? undefined : "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  if (run.error) throw run.error;
  if (run.status !== 0)
    throw new Error(`git ${args.join(" ")} failed: ${String(run.stderr).trim()}`);
  return run.stdout;
}

function trackedPaths(revision = null) {
  const output = revision
    ? git(["ls-tree", "-r", "--name-only", revision])
    : git(["ls-files", "--cached", "--others", "--exclude-standard"]);
  return new Set(String(output).trim().split("\n").filter(Boolean));
}

function worktreeProvider() {
  const paths = trackedPaths();
  return {
    paths,
    read(path) {
      if (!paths.has(path)) throw new Error(`${path}: not tracked in the worktree`);
      return readFileSync(join(root, path), "utf8");
    },
  };
}

function baselineProvider() {
  const directory = mkdtempSync(join(tmpdir(), "yore-native-inventory-"));
  const archive = git(["archive", "--format=tar", BASELINE, "js", "sdk"], { binary: true });
  const extract = spawnSync("tar", ["-xf", "-", "-C", directory], {
    input: archive,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  if (extract.error) throw extract.error;
  if (extract.status !== 0) throw new Error(`tar extraction failed: ${extract.stderr.trim()}`);
  const paths = trackedPaths(BASELINE);
  return {
    paths,
    read(path) {
      const file = join(directory, path);
      if (!existsSync(file)) throw new Error(`${path}: outside the baseline code boundary`);
      return readFileSync(file, "utf8");
    },
    dispose() {
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

function canonical(value) {
  const render = (key, item) => {
    if ((key === "evidence" || key === "apps") && Array.isArray(item))
      return `[\n${item.map((record) => `    ${JSON.stringify(record)}`).join(",\n")}\n  ]`;
    return JSON.stringify(item, null, 2).replaceAll("\n", "\n  ");
  };
  return `{\n${Object.entries(value)
    .map(([key, item]) => `  ${JSON.stringify(key)}: ${render(key, item)}`)
    .join(",\n")}\n}\n`;
}

const baseline = baselineProvider();
try {
  const generated = buildInventory({
    read: baseline.read,
    paths: baseline.paths,
    sourceRevision: BASELINE,
  });
  if (generated.apps.length !== EXPECTED_STATIC_APPS)
    throw new Error(
      `baseline scanner found ${generated.apps.length} static apps, expected ${EXPECTED_STATIC_APPS}`,
    );
  if (args.has("--write")) {
    writeFileSync(artifactPath, canonical(generated));
    console.log(
      `Wrote docs/native-desktop-inventory.json: ${generated.apps.length} apps, ${generated.evidence.length} evidence records`,
    );
  } else {
    if (!existsSync(artifactPath))
      throw new Error("docs/native-desktop-inventory.json is missing; run with --write");
    const frozen = JSON.parse(readFileSync(artifactPath, "utf8"));
    if (canonical(frozen) !== canonical(generated))
      throw new Error(
        "generated baseline artifact drifted; regenerate and review docs/native-desktop-inventory.json",
      );
    const currentProvider = worktreeProvider();
    const current = buildInventory({
      read: currentProvider.read,
      paths: currentProvider.paths,
      sourceRevision: BASELINE,
    });
    if (!existsSync(reviewPath))
      throw new Error("docs/native-desktop-inventory-review.json is missing");
    const reviewLedger = JSON.parse(readFileSync(reviewPath, "utf8"));
    const reviewedSourcePaths = new Set(
      (reviewLedger.reviews ?? []).flatMap((review) =>
        (review.apps ?? []).flatMap((app) =>
          (Array.isArray(app.sources) ? app.sources : [app.source])
            .map((source) => source?.path)
            .filter((path) => typeof path === "string"),
        ),
      ),
    );
    const baselineSourceHashes = new Map(
      [...reviewedSourcePaths].map((path) => [path, sha256(baseline.read(path))]),
    );
    const currentSourceHashes = new Map(
      [...reviewedSourcePaths].map((path) => [path, sha256(currentProvider.read(path))]),
    );
    const errors = compareFrozenInventory(generated, current, {
      reviewLedger,
      baselineSourceHashes,
      currentSourceHashes,
    });
    if (errors.length) throw new Error(`native desktop inventory drift:\n- ${errors.join("\n- ")}`);
    const reviewedApps = (reviewLedger.reviews ?? []).reduce(
      (count, review) => count + (review.apps?.length ?? 0),
      0,
    );
    console.log(
      `Native desktop inventory OK: ${frozen.apps.length} frozen apps, ${frozen.evidence.length} evidence records, ${reviewedApps} exact reviewed app deltas, dynamic Wren tracked separately`,
    );
  }
} finally {
  baseline.dispose();
}
