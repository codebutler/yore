// Integrity checks on the checked-in ledger itself (docs/wrench/app-coverage.json):
// every gap an app declares has a definition, every definition's detector
// exists, and running the real detectors against the real tree doesn't
// throw. This is what would catch a ledger left referencing a renamed
// detector or a typo'd gap id.
//
// createDetectors() builds a real TypeScript program (the whole point —
// it's what makes a detector's answer trustworthy); on a loaded host that
// setup alone can run past bun's 5 s per-test default. Build it ONCE in
// beforeAll (outside any test's timer) and share it, rather than once per
// test — that was the actual bug (#1317): two tests each independently
// rebuilding the program is twice the cost for no benefit, since the
// program answers the same regardless of which test asks.
import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createDetectors } from "./detectors.mjs";
import { coveredApps, openGapIds, overallSummary, ledgerSchema } from "./closure.mjs";

const ledger = ledgerSchema.parse(
  JSON.parse(readFileSync(`${import.meta.dir}/../../docs/wrench/app-coverage.json`, "utf8")),
);

let detectors: ReturnType<typeof createDetectors>;
beforeAll(() => {
  detectors = createDetectors();
}, 30_000);

describe("docs/wrench/app-coverage.json", () => {
  test("every app-declared gap id has a definition", () => {
    const defined = new Set(ledger.gaps.map((g: { id: string }) => g.id));
    const missing = new Set<string>();
    for (const app of ledger.apps)
      for (const id of app.gaps) if (!defined.has(id)) missing.add(`${app.app}:${id}`);
    expect([...missing]).toEqual([]);
  });

  test("every gap id is unique", () => {
    const ids = ledger.gaps.map((g: { id: string }) => g.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("every app id is unique", () => {
    const ids = ledger.apps.map((a: { app: string }) => a.app);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("bucket is one of the three the plan defines", () => {
    const buckets = new Set(ledger.apps.map((a: { bucket: string }) => a.bucket));
    expect([...buckets].every((b) => ["in-scope", "impossible", "out-of-scope"].includes(b))).toBe(
      true,
    );
  });

  test("the in-scope count matches the plan's 61 (§ 1.1)", () => {
    expect(ledger.apps.filter((a: { bucket: string }) => a.bucket === "in-scope").length).toBe(61);
  });

  test("running every detector the ledger names does not throw", () => {
    expect(() => openGapIds(ledger, detectors)).not.toThrow();
  });

  test("the closure computation reports a sane, non-trivial coverage number", () => {
    const open = openGapIds(ledger, detectors);
    const summary = overallSummary(ledger, open);
    expect(summary.total).toBe(61);
    expect(summary.covered).toBeGreaterThan(0);
    expect(summary.covered).toBeLessThanOrEqual(summary.total);
    // Every "covered" app really has zero open gaps (the definition, checked
    // the boring way too).
    for (const app of coveredApps(ledger, open))
      expect(app.gaps.every((id: string) => !open.get(id))).toBe(true);
  });
});
