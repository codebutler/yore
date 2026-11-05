// These regressions read the live tracked tree, so they must run even when
// the fixture-only migration suites are omitted for an unrelated PR.
import { expect, setDefaultTimeout, test } from "bun:test";
import { resolve } from "node:path";
import { migrateKernelTerminologySources } from "./migrate-toolkit-class-imports.mjs";

setDefaultTimeout(30_000);

// The only whole-project case, but no longer a whole-project PARSE: a
// rename location is always a literal occurrence of the renamed
// identifier's text, and a rewritten relative import specifier always
// contains the moved module's basename — so migrateKernelTerminologySources
// scans every tracked file's raw text for those substrings and only builds
// the TypeScript program over files that could possibly match (here: the
// codemod's own source + test file, whose old names live in string
// literals, plus vendor/codemirror.mjs's unrelated `MountedTree` class, plus
// the handful of files each rename's declaration lives in). That cut this
// from "parse+bind ~2400 tracked files" to "parse ~6".
//
// Measured on an M-series laptop, isolated test run (`bun test … -t
// "idempotent against an already-migrated"`): 15.3-16.5 s whole-project
// before the redundant pre-parse was removed, 9.6-10.1 s after. Scoping
// the program's root files (below): 2.0-3.8 s at load average 25-101
// (other agents on a shared machine; no idle machine was available).
// CI's `check (checks, xs)` job was timing out at the prior 60 s even
// after the pre-parse fix (measured 60-63 s there), which is why this had
// to shrink rather than just get a longer budget.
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
