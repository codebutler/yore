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
if ([...args].some((arg) => arg !== "--write" && arg !== "--verify-baseline"))
  throw new Error(
    "Usage: bun scripts/renderer/check-native-desktop-inventory.mjs [--write] [--verify-baseline]",
  );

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
  const archive = git(["archive", "--format=tar", BASELINE, "apps", "sdk", "shell"], {
    binary: true,
  });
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

// Normal checks are self-contained in shallow CI checkouts. The committed
// inventory carries exact scanned-source hashes; --verify-baseline additionally
// regenerates it from its historical git revision when auditing that revision.
const currentProvider = worktreeProvider();
const current = buildInventory({
  read: currentProvider.read,
  paths: currentProvider.paths,
  sourceRevision: BASELINE,
});
if (args.has("--write")) {
  if (current.apps.length !== EXPECTED_STATIC_APPS)
    throw new Error("Unexpected shipped catalog size");
  writeFileSync(artifactPath, canonical(current));
  console.log(
    `Wrote inventory: ${current.apps.length} apps, ${current.evidence.length} evidence records`,
  );
} else {
  const frozen = JSON.parse(readFileSync(artifactPath, "utf8"));
  if (args.has("--verify-baseline")) {
    const baseline = baselineProvider();
    try {
      const generated = buildInventory({
        read: baseline.read,
        paths: baseline.paths,
        sourceRevision: BASELINE,
      });
      if (canonical(frozen) !== canonical(generated))
        throw new Error("Frozen baseline does not reproduce from its git revision");
    } finally {
      baseline.dispose();
    }
  }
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
    [...reviewedSourcePaths].map((path) => [path, frozen.sourceHashes?.[path]]),
  );
  const currentSourceHashes = new Map(
    [...reviewedSourcePaths].map((path) => [path, sha256(currentProvider.read(path))]),
  );
  const errors = compareFrozenInventory(frozen, current, {
    reviewLedger,
    baselineSourceHashes,
    currentSourceHashes,
  });
  if (errors.length) throw new Error(`native desktop inventory drift:\n- ${errors.join("\n- ")}`);
  console.log(
    `Native desktop inventory OK: ${frozen.apps.length} apps, ${frozen.evidence.length} evidence records`,
  );
}
