import { describe, expect, test } from "bun:test";
import {
  applyCoverage,
  coverageBaselinePath,
  DEFAULT_ENTRY,
  normalizeMessage,
  summarizeCoverage,
} from "./coverage.mjs";

const ENTRY = "scripts/native/desktop-session.ts";

/** @param {string} file @param {string} code @param {string} message */
function site(file, code, message) {
  return { file, line: 1, column: 1, code, message, severity: "error", scope: "preflight" };
}

// The shape `scriptc coverage --print=diagnostics` writes (schema 1), cut to
// three groups: two missing names and one property error.
const FIXTURE = {
  schema: "scriptc-diagnostics",
  schemaVersion: 1,
  command: "coverage",
  entry: `/repo/${ENTRY}`,
  success: false,
  phase: "preflight",
  groups: [],
  diagnostics: [
    site("/repo/sdk/platform/workers.ts", "SC0001", "Cannot find name 'Worker'."),
    site("/repo/sdk/platform/workers.ts", "SC0001", "Cannot find name 'Worker'."),
    site("/repo/apps/amp/view.ts", "SC0001", "Cannot find name 'AudioNode'."),
    site(
      "/repo/sdk/gui/internal/canvas.ts",
      "SC0002",
      "Property 'transferControlToOffscreen' does not exist on type 'Canvas'.",
    ),
  ],
};

describe("summarizeCoverage", () => {
  test("summarizeCoverage groups by code, message and area", () => {
    expect(summarizeCoverage(FIXTURE, { root: "/repo" })).toEqual({
      phase: "preflight",
      total: 4,
      byCode: { SC0001: 3, SC0002: 1 },
      byMessage: {
        "Cannot find name 'Worker'.": 2,
        "Cannot find name 'AudioNode'.": 1,
        "Property '…' does not exist on type '…'.": 1,
      },
      byArea: { "sdk/platform/workers.ts": 2, "apps/amp/view.ts": 1, "sdk/gui/internal": 1 },
    });
  });

  test("message normalization keeps only a missing name", () => {
    expect(normalizeMessage("Cannot find name 'Worker'. Did you mean 'Work'?")).toBe(
      "Cannot find name 'Worker'. Did you mean '…'?",
    );
    expect(normalizeMessage("Cannot find module 'bun:ffi'.")).toBe("Cannot find module '…'.");
  });
});

describe("applyCoverage", () => {
  const summary = summarizeCoverage(FIXTURE, { root: "/repo" });

  test("a rise within a phase fails", () => {
    const baseline = {
      [ENTRY]: { preflight: { ...summary, total: 3, byCode: { SC0001: 2, SC0002: 1 } } },
    };
    const result = applyCoverage(baseline, ENTRY, summary);
    expect(result.status).toBe("rise");
    expect(result.rises).toEqual([
      { key: "total", baseline: 3, current: 4 },
      { key: "byCode.SC0001", baseline: 2, current: 3 },
    ]);
    expect(result.baseline).toBe(baseline);
  });

  test("an equal or lower count within a phase passes and keeps the baseline", () => {
    const baseline = { [ENTRY]: { preflight: { ...summary, total: 9 } } };
    const result = applyCoverage(baseline, ENTRY, summary);
    expect(result.status).toBe("ok");
    expect(result.rises).toEqual([]);
    expect(result.baseline).toBe(baseline);
  });

  test("advancing to a later phase records a new baseline instead of comparing", () => {
    const later = { ...summary, phase: "compile", total: 900 };
    const baseline = { [ENTRY]: { preflight: summary } };
    const result = applyCoverage(baseline, ENTRY, later);
    expect(result.status).toBe("recorded");
    expect(result.baseline[ENTRY]).toEqual({ preflight: summary, compile: later });
  });

  test("falling back to an earlier phase fails", () => {
    const compile = { ...summary, phase: "compile" };
    const result = applyCoverage({ [ENTRY]: { compile } }, ENTRY, summary);
    expect(result.status).toBe("regressed");
  });

  test("writing replaces the current phase's baseline", () => {
    const baseline = { [ENTRY]: { preflight: { ...summary, total: 1 } } };
    const result = applyCoverage(baseline, ENTRY, summary, { write: true });
    expect(result.status).toBe("recorded");
    expect(result.baseline[ENTRY].preflight).toEqual(summary);
  });
});

test("the slice and full desktop keep independent coverage baselines", () => {
  expect(DEFAULT_ENTRY).toBe("scripts/native/scriptc/slice-session.ts");
  expect(coverageBaselinePath(DEFAULT_ENTRY)).toEndWith("/slice-coverage-baseline.json");
  expect(coverageBaselinePath(ENTRY)).toEndWith("/coverage-baseline.json");
  expect(coverageBaselinePath(DEFAULT_ENTRY)).not.toBe(coverageBaselinePath(ENTRY));
});
