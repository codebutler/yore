import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import {
  EXPECTED_STATIC_APPS,
  FROZEN_REGISTRY_PATH,
  REGISTRY_PATH,
  REVIEWED_REGISTRY_RELOCATIONS,
  compareFrozenInventory,
  parseManifest,
  parseRegistry,
  scanAppGraph,
  sha256,
} from "./native-desktop-inventory-core.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));

test("the AST roster discovery and generated artifact cover exactly the frozen 92 IDs", () => {
  const registry = parseRegistry(readFileSync(`${root}/${REGISTRY_PATH}`, "utf8"), REGISTRY_PATH);
  const artifact = JSON.parse(readFileSync(`${root}/docs/native-desktop-inventory.json`, "utf8"));
  expect(registry.apps).toHaveLength(EXPECTED_STATIC_APPS);
  expect(artifact.apps).toHaveLength(EXPECTED_STATIC_APPS);
  expect(artifact.apps.map((app: { id: string }) => app.id)).toEqual(
    registry.apps.map((app) => app.id),
  );
  expect(new Set(artifact.apps.map((app: { id: string }) => app.id)).size).toBe(
    EXPECTED_STATIC_APPS,
  );
});

test("TSX scanning separates type-only edges, availability, observed use, and worker resolution", () => {
  const files = new Map([
    [
      "js/apps/example/index.tsx",
      `import type { Model } from "./types.ts";
       export type { Other } from "./types.ts";
       import { Canvas, TerminalSurface } from "../../../sdk/gui/toolkit.ts";
       const first = second;
       const second = first;
       const workerUrl = new URL("./worker.ts", import.meta.url);
       new Canvas();
       new Worker(workerUrl);
       new Worker(first);
       export const view = <div data-kind="fixture" />;`,
    ],
    ["js/apps/example/types.ts", "export interface Model {}; export interface Other {};"],
    ["js/apps/example/worker.ts", "export {};"],
    ["sdk/gui/toolkit.ts", "export class Canvas {}; export class TerminalSurface {};"],
  ]);
  const graph = scanAppGraph({
    entry: "js/apps/example/index.tsx",
    paths: new Set(files.keys()),
    read: (path: string) => files.get(path)!,
  });
  expect(graph.typeOnlyEdges).toBe(2);
  expect(graph.evidence.some((item) => item.type === "type-only-edge")).toBe(false);
  expect(
    graph.evidence.some(
      (item) => item.type === "special-surface-import-available" && item.name === "TerminalSurface",
    ),
  ).toBe(true);
  expect(
    graph.evidence.some(
      (item) => item.type === "special-surface-use" && item.name === "TerminalSurface",
    ),
  ).toBe(false);
  expect(
    graph.evidence.some((item) => item.type === "special-surface-use" && item.name === "Canvas"),
  ).toBe(true);
  expect(
    graph.evidence.some(
      (item) => item.type === "worker-entry" && item.target === "js/apps/example/worker.ts",
    ),
  ).toBe(true);
  expect(
    graph.evidence.some((item) => item.type === "unresolved-dynamic" && item.name === "worker"),
  ).toBe(true);
});

test("conditional manifest imports retain every branch as unresolved routing evidence", () => {
  const path = "js/apps/conditional/manifest.ts";
  const paths = new Set([path, "js/apps/conditional/first.ts", "js/apps/conditional/second.ts"]);
  const manifest = parseManifest(
    `export const manifest = {
       kind: "app",
       module: () => enabled ? import("./first.ts") : import("./second.ts"),
     };`,
    path,
    "manifest",
    paths,
  );
  expect(manifest.entry).toBeNull();
  expect(manifest.unresolved.map((item) => item.expression).join(" ")).toContain("first.ts");
  expect(manifest.unresolved.map((item) => item.expression).join(" ")).toContain("second.ts");
});

test("frozen comparison fails missing entries, changed manifests, and new worker evidence", () => {
  const frozen = JSON.parse(readFileSync(`${root}/docs/native-desktop-inventory.json`, "utf8"));
  const missing = structuredClone(frozen);
  missing.apps = missing.apps.slice(1);
  expect(compareFrozenInventory(frozen, missing).join("\n")).toContain(
    `current roster is missing ${frozen.apps[0].id}`,
  );

  const changed = structuredClone(frozen);
  changed.apps[0].manifest.sha256 = "changed";
  expect(compareFrozenInventory(frozen, changed).join("\n")).toContain(
    `${frozen.apps[0].id}: manifest changed from frozen baseline`,
  );

  const dependencyDrift = structuredClone(frozen);
  const evidenceId = 1_000_000;
  dependencyDrift.evidence.push({
    id: evidenceId,
    type: "worker-entry",
    name: "Worker",
    at: "js/apps/calc/new-worker.ts:1:1",
    target: "js/apps/calc/new-worker.ts",
  });
  dependencyDrift.apps[0].evidence.push(evidenceId);
  expect(compareFrozenInventory(frozen, dependencyDrift).join("\n")).toContain(
    `${frozen.apps[0].id}: unreviewed dependency evidence drift (+1/-0)`,
  );

  const lineOnly = structuredClone(frozen);
  const originalAt = lineOnly.evidence[0].at.split(":");
  lineOnly.evidence[0].at = `${originalAt.slice(0, -2).join(":")}:999:1`;
  expect(compareFrozenInventory(frozen, lineOnly)).toEqual([]);

  const pathChanged = structuredClone(frozen);
  pathChanged.evidence[0].at = "js/apps/moved/evidence.ts:1:1";
  expect(compareFrozenInventory(frozen, pathChanged).join("\n")).toContain(
    "unreviewed dependency evidence drift",
  );
});

test("only the reviewed legacy-registry to pure-catalog relocation bypasses source hash drift", () => {
  const frozen = JSON.parse(readFileSync(`${root}/docs/native-desktop-inventory.json`, "utf8"));
  const relocated = structuredClone(frozen);
  const review = REVIEWED_REGISTRY_RELOCATIONS[0];
  expect(review.from.path).toBe(FROZEN_REGISTRY_PATH);
  expect(review.to.path).toBe(REGISTRY_PATH);
  const catalogSource = readFileSync(`${root}/${REGISTRY_PATH}`, "utf8");
  expect(sha256(catalogSource)).toBe(review.to.sha256);
  relocated.baseline.registry = structuredClone(review.to);
  expect(compareFrozenInventory(frozen, relocated)).toEqual([]);

  const changedAfterRelocation = structuredClone(relocated);
  changedAfterRelocation.baseline.registry.sha256 = sha256(
    `${catalogSource}\n// unreviewed drift\n`,
  );
  expect(compareFrozenInventory(frozen, changedAfterRelocation).join("\n")).toContain(
    "app registry changed from frozen baseline",
  );
});

test("an AST-discovered worker target change becomes dependency drift", () => {
  const scan = (target: string) => {
    const entry = "js/apps/fixture/index.ts";
    const files = new Map([
      [entry, `new Worker(new URL("./${target}", import.meta.url));`],
      [`js/apps/fixture/${target}`, "export {};"],
    ]);
    return scanAppGraph({
      entry,
      paths: new Set(files.keys()),
      read: (path: string) => files.get(path)!,
    }).evidence.find((item) => item.type === "worker-entry")!;
  };
  const beforeWorker = scan("worker.ts");
  const afterWorker = scan("replacement-worker.ts");
  expect(beforeWorker.target).toBe("js/apps/fixture/worker.ts");
  expect(afterWorker.target).toBe("js/apps/fixture/replacement-worker.ts");

  const frozen = JSON.parse(readFileSync(`${root}/docs/native-desktop-inventory.json`, "utf8"));
  const current = structuredClone(frozen);
  const beforeId = 1_000_001;
  const afterId = 1_000_002;
  frozen.evidence.push({
    id: beforeId,
    type: beforeWorker.type,
    name: beforeWorker.name,
    at: `${beforeWorker.evidence.path}:${beforeWorker.evidence.line}:${beforeWorker.evidence.column}`,
    target: beforeWorker.target,
  });
  frozen.apps[0].evidence.push(beforeId);
  current.evidence.push({
    id: afterId,
    type: afterWorker.type,
    name: afterWorker.name,
    at: `${afterWorker.evidence.path}:${afterWorker.evidence.line}:${afterWorker.evidence.column}`,
    target: afterWorker.target,
  });
  current.apps[0].evidence.push(afterId);
  expect(compareFrozenInventory(frozen, current).join("\n")).toContain(
    "unreviewed dependency evidence drift (+1/-1)",
  );
});

test("the regular checker regenerates the baseline and accepts the current tree", () => {
  const run = spawnSync(process.execPath, ["scripts/renderer/check-native-desktop-inventory.mjs"], {
    cwd: root,
    encoding: "utf8",
  });
  expect(run.stderr).toBe("");
  expect(run.status).toBe(0);
  expect(run.stdout).toContain("92 frozen apps");
});
