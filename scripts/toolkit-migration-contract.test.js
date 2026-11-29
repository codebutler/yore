// These regressions read the live tracked tree, so they must run even when
// the fixture-only migration suites are omitted for an unrelated PR.
import { expect, setDefaultTimeout, test } from "bun:test";
import { resolve } from "node:path";
import { migrateKernelTerminologySources } from "./migrate-toolkit-class-imports.mjs";

// The scoped language service still follows real imports, and profiling
// under load showed 795 source files in its program. The shared Lima host
// has stretched these cold calls to 35–90 seconds in CI (#2552).
setDefaultTimeout(120_000);

// Scan the live project for candidate text, then let TypeScript resolve
// symbols from those roots. This includes unrelated uses such as CodeMirror's
// MountedTree, which must leave the migration plan empty.
test("is idempotent against an already-migrated tracked project", () => {
  const results = migrateKernelTerminologySources();
  const changes = [...results.values()].flatMap((result) => result.changes);
  expect(changes).toHaveLength(0);
});

// The idempotence test above only exercises the zero-rename path, where
// findRenameLocations never runs. Prove the scoped root set still finds a
// REAL cross-file rename: override the kernel declaration file with
// RetainedNode reverted to its pre-migration name, add a synthetic
// consumer that imports and uses it, and confirm both get renamed exactly
// as they would with an unscoped (every-tracked-file) program.
test("renames a real declaration and its cross-file reference under a scoped tracked program", () => {
  const overrides = new Map([
    [
      "sdk/gui/widget-kernel.ts",
      [
        "export class RetainedNode {}",
        "export class WidgetLifecycle {}",
        "export class WidgetEventPhase {}",
        "export class WidgetEventHandler {}",
        "export class KeyedChildren {}",
        "export class MountedWidgetTree {}",
        "export function resetWidgetIdsForTest(): void {}",
      ].join("\n"),
    ],
    [
      "apps/__migrate_rename_probe__.ts",
      [
        'import { RetainedNode } from "../sdk/gui/widget-kernel.ts";',
        "export function useProbe(node: RetainedNode): RetainedNode { return node; }",
      ].join("\n"),
    ],
  ]);
  const results = migrateKernelTerminologySources(overrides, { tracked: true });
  const kernel = results.get(resolve("sdk/gui/widget-kernel.ts"));
  const probe = results.get(resolve("apps/__migrate_rename_probe__.ts"));
  expect(kernel.text).toContain("export class WidgetNode {}");
  expect(kernel.text).not.toContain("RetainedNode");
  expect(probe.text).toBe(
    [
      'import { WidgetNode } from "../sdk/gui/widget-kernel.ts";',
      "export function useProbe(node: WidgetNode): WidgetNode { return node; }",
    ].join("\n"),
  );
});
