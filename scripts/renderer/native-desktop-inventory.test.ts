import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import {
  BASELINE,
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

type Inventory = {
  baseline: { commit: string; registry: { path: string; sha256: string } };
  evidence: Array<Record<string, unknown>>;
  apps: Array<{
    id: string;
    entries: { app: string };
    evidence: number[];
    graph: { typeOnlyEdges: number };
  }>;
};

function reviewedDriftFixture() {
  const frozen = JSON.parse(
    readFileSync(`${root}/docs/native-desktop-inventory.json`, "utf8"),
  ) as Inventory;
  const current = structuredClone(frozen);
  current.baseline.registry = structuredClone(REVIEWED_REGISTRY_RELOCATIONS[0].to);
  const beforeApp = frozen.apps[0];
  const afterApp = current.apps[0];
  const sourcePath = beforeApp.entries.app;
  const evidenceId = 2_000_000;
  const addedEvidence = {
    type: "graph-boundary",
    name: "shared source outside the app entry directory",
    path: sourcePath,
    target: "sdk/system/windows/internal/toolkit-app.ts",
    expression: "",
  };
  current.evidence.push({
    id: evidenceId,
    type: addedEvidence.type,
    name: addedEvidence.name,
    at: `${sourcePath}:10:2`,
    target: addedEvidence.target,
  });
  afterApp.evidence.push(evidenceId);
  afterApp.graph.typeOnlyEdges += 1;
  const source = {
    path: sourcePath,
    beforeSha256: "a".repeat(64),
    afterSha256: "b".repeat(64),
  };
  const appReview = {
    id: beforeApp.id,
    migrationType: "fixture-factory-context-migration",
    source,
    evidence: { added: [addedEvidence], removed: [] },
    typeOnlyEdges: {
      before: beforeApp.graph.typeOnlyEdges,
      after: afterApp.graph.typeOnlyEdges,
    },
  };
  const reviewLedger = {
    schemaVersion: 1,
    baseline: { commit: BASELINE, registry: structuredClone(frozen.baseline.registry) },
    currentCatalog: structuredClone(current.baseline.registry),
    summary: {
      exactAppDeltas: 1,
      unexpectedDeltas: 0,
      migrationTypes: [
        {
          type: appReview.migrationType,
          count: 1,
          apps: [appReview.id],
        },
      ],
    },
    reviews: [
      {
        id: "fixture-context-migration",
        status: "reviewed",
        owner: "test",
        apps: [appReview],
      },
    ],
  };
  const options = {
    reviewLedger,
    baselineSourceHashes: new Map([[sourcePath, source.beforeSha256]]),
    currentSourceHashes: new Map([[sourcePath, source.afterSha256]]),
  };
  return { frozen, current, options, appReview, evidenceId };
}

function addEvidence(
  fixture: ReturnType<typeof reviewedDriftFixture>,
  evidence: Record<string, unknown>,
) {
  const id = 2_000_000 + fixture.current.evidence.length;
  fixture.current.evidence.push({ id, ...evidence });
  fixture.current.apps[0].evidence.push(id);
}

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
      "apps/example/index.tsx",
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
    ["apps/example/types.ts", "export interface Model {}; export interface Other {};"],
    ["apps/example/worker.ts", "export {};"],
    ["sdk/gui/toolkit.ts", "export class Canvas {}; export class TerminalSurface {};"],
  ]);
  const graph = scanAppGraph({
    entry: "apps/example/index.tsx",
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
      (item) => item.type === "worker-entry" && item.target === "apps/example/worker.ts",
    ),
  ).toBe(true);
  expect(
    graph.evidence.some((item) => item.type === "unresolved-dynamic" && item.name === "worker"),
  ).toBe(true);
});

test("exact scan metadata preserves same-shaped evidence at distinct source paths", () => {
  const files = new Map([
    [
      "apps/example/index.ts",
      'import "./child.ts"; import "../../gui-app.ts"; export const value = 1;',
    ],
    ["apps/example/child.ts", 'import "../../gui-app.ts"; export const child = 1;'],
    ["sdk/system/windows/toolkit-app.ts", "export {};"],
  ]);
  const graph = scanAppGraph({
    entry: "apps/example/index.ts",
    paths: new Set(files.keys()),
    read: (path: string) => files.get(path)!,
  });
  expect(graph.evidence.filter((item) => item.target === "sdk/system/windows/toolkit-app.ts")).toHaveLength(1);
  expect(
    graph.normalizedEvidence
      .filter((item) => item.target === "sdk/system/windows/toolkit-app.ts")
      .map((item) => item.path),
  ).toEqual(["apps/example/child.ts", "apps/example/index.ts"]);
});

test("conditional manifest imports retain every branch as unresolved routing evidence", () => {
  const path = "apps/conditional/manifest.ts";
  const paths = new Set([path, "apps/conditional/first.ts", "apps/conditional/second.ts"]);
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
    at: "apps/calc/new-worker.ts:1:1",
    target: "apps/calc/new-worker.ts",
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
  pathChanged.evidence[0].at = "apps/moved/evidence.ts:1:1";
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
    const entry = "apps/fixture/index.ts";
    const files = new Map([
      [entry, `new Worker(new URL("./${target}", import.meta.url));`],
      [`apps/fixture/${target}`, "export {};"],
    ]);
    return scanAppGraph({
      entry,
      paths: new Set(files.keys()),
      read: (path: string) => files.get(path)!,
    }).evidence.find((item) => item.type === "worker-entry")!;
  };
  const beforeWorker = scan("worker.ts");
  const afterWorker = scan("replacement-worker.ts");
  expect(beforeWorker.target).toBe("apps/fixture/worker.ts");
  expect(afterWorker.target).toBe("apps/fixture/replacement-worker.ts");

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

test("an exact source-hashed dependency review admits only its recorded delta", () => {
  const fixture = reviewedDriftFixture();
  expect(compareFrozenInventory(fixture.frozen, fixture.current, fixture.options)).toEqual([]);
});

test("a reviewed dependency delta can bind every changed source without wildcarding hashes", () => {
  const fixture = reviewedDriftFixture();
  const entry = fixture.appReview.source;
  const secondary = {
    path: `${entry.path.slice(0, entry.path.lastIndexOf("/") + 1)}view.ts`,
    beforeSha256: "d".repeat(64),
    afterSha256: "e".repeat(64),
  };
  Object.assign(fixture.appReview, { sources: [entry, secondary] });
  delete (fixture.appReview as { source?: typeof entry }).source;
  fixture.options.baselineSourceHashes.set(secondary.path, secondary.beforeSha256);
  fixture.options.currentSourceHashes.set(secondary.path, secondary.afterSha256);
  expect(compareFrozenInventory(fixture.frozen, fixture.current, fixture.options)).toEqual([]);

  fixture.options.currentSourceHashes.set(secondary.path, "f".repeat(64));
  expect(
    compareFrozenInventory(fixture.frozen, fixture.current, fixture.options).join("\n"),
  ).toContain("reviewed source identity is stale");
});

test("a reviewed migration does not admit an extra shared import", () => {
  const fixture = reviewedDriftFixture();
  const entry = "apps/fixture/index.ts";
  const target = "js/unreviewed-service.ts";
  const files = new Map([
    [entry, 'import "../../unreviewed-service.ts";'],
    [target, "export {};"],
  ]);
  const discovered = scanAppGraph({
    entry,
    paths: new Set(files.keys()),
    read: (path: string) => files.get(path)!,
  }).evidence.find((item) => item.type === "graph-boundary")!;
  addEvidence(fixture, {
    type: discovered.type,
    name: discovered.name,
    at: `${discovered.evidence.path}:${discovered.evidence.line}:${discovered.evidence.column}`,
    target: discovered.target,
  });
  expect(
    compareFrozenInventory(fixture.frozen, fixture.current, fixture.options).join("\n"),
  ).toContain("reviewed dependency evidence delta is stale");
});

test("a reviewed migration does not admit changed worker evidence", () => {
  const fixture = reviewedDriftFixture();
  addEvidence(fixture, {
    type: "worker-entry",
    name: "Worker",
    at: `${fixture.appReview.source.path}:30:4`,
    target: "apps/fixture/replacement-worker.ts",
  });
  expect(
    compareFrozenInventory(fixture.frozen, fixture.current, fixture.options).join("\n"),
  ).toContain("reviewed dependency evidence delta is stale");
});

test("reviewed dependency evidence remains path-sensitive and line-insensitive", () => {
  const lineOnly = reviewedDriftFixture();
  lineOnly.current.evidence.find((item) => item.id === lineOnly.evidenceId)!.at =
    `${lineOnly.appReview.source.path}:999:1`;
  expect(compareFrozenInventory(lineOnly.frozen, lineOnly.current, lineOnly.options)).toEqual([]);

  const pathChanged = reviewedDriftFixture();
  pathChanged.current.evidence.find((item) => item.id === pathChanged.evidenceId)!.at =
    "apps/moved/index.ts:10:2";
  expect(
    compareFrozenInventory(pathChanged.frozen, pathChanged.current, pathChanged.options).join("\n"),
  ).toContain("reviewed dependency evidence delta is stale");
});

test("a reviewed migration does not admit a different type-only edge count", () => {
  const fixture = reviewedDriftFixture();
  fixture.current.apps[0].graph.typeOnlyEdges += 1;
  expect(
    compareFrozenInventory(fixture.frozen, fixture.current, fixture.options).join("\n"),
  ).toContain("reviewed type-only edge counts are stale");
});

test("review records for unknown apps and stale source hashes fail closed", () => {
  const unknown = reviewedDriftFixture();
  unknown.options.reviewLedger.reviews[0].apps.push({
    ...structuredClone(unknown.appReview),
    id: "not-a-catalog-app",
  });
  expect(
    compareFrozenInventory(unknown.frozen, unknown.current, unknown.options).join("\n"),
  ).toContain("not-a-catalog-app: review ledger names unknown app");

  const staleHash = reviewedDriftFixture();
  staleHash.options.currentSourceHashes.set(staleHash.appReview.source.path, "c".repeat(64));
  expect(
    compareFrozenInventory(staleHash.frozen, staleHash.current, staleHash.options).join("\n"),
  ).toContain("reviewed source identity is stale");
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
