// The result protocol a test run speaks: what a runner reports per test, how a
// run is narrowed to one file/suite/test, and the per-suite plan the VM hands
// back. Plain values only, so it crosses a worker boundary unchanged.

export type TestStatus = "pass" | "fail" | "skip" | "new-snapshot";

export interface TestFailure {
  readonly message: string;
  /** 1-based line in the test file, or null when the VM reported none. */
  readonly line: number | null;
  readonly matcher?: string;
  readonly expected?: string;
  readonly actual?: string;
}

export interface TestResult {
  /** The test module's id (ModuleDoc.id). */
  readonly file: string;
  /** Suite name, describe names…, test name. Empty for a file-level failure. */
  readonly path: readonly string[];
  readonly status: TestStatus;
  readonly ms: number;
  readonly failure?: TestFailure;
}

export interface TestFilter {
  readonly file: string;
  readonly path?: readonly string[];
}

export interface SuitePlan {
  readonly name: string;
  readonly timeout: number | null;
  readonly tests: readonly {
    readonly index: number;
    readonly path: readonly string[];
    readonly skip: boolean;
  }[];
}

export interface TestSummary {
  readonly passed: number;
  readonly failed: number;
  readonly skipped: number;
  readonly newSnapshots: number;
  readonly ms: number;
}

export const DEFAULT_TEST_TIMEOUT_MS = 5000;

/** Whether a test at `path` in `file` is selected by `filter` (no filter selects everything). */
export function matchesFilter(
  path: readonly string[],
  filter: TestFilter | undefined,
  file: string,
): boolean {
  if (!filter) return true;
  if (filter.file !== file) return false;
  if (!filter.path) return true;
  return filter.path.every((part, i) => path[i] === part);
}
