// The result protocol a test run speaks: what a runner reports per test, how a
// run is narrowed to one file/suite/test, and the per-suite plan the VM hands
// back. Plain values only, so it crosses a worker boundary unchanged.

import type { Region } from "../../../platform/drawing/image-diff.ts";

export type TestStatus = "pass" | "fail" | "skip" | "new-snapshot";

export interface TestFailure {
  readonly message: string;
  /** 1-based line in the test file, or null when the VM reported none. */
  readonly line: number | null;
  readonly matcher?: string;
  readonly expected?: string;
  readonly actual?: string;
  /** The Wren stack in the test file, innermost frame first (absent when
   *  the VM reported none): each frame's line and its function. */
  readonly stack?: readonly TestStackFrame[];
}

export interface TestStackFrame {
  /** 1-based line in the test file. */
  readonly line: number;
  /** The function the frame is in, as Wren names it. */
  readonly fn: string;
}

/** One line a test printed: from the test file's own VM (`"test"`), or
 *  from the program it drove (`"program"`, under TestRun.start/open). */
export interface TestOutputLine {
  readonly source: "test" | "program";
  readonly text: string;
}

export interface TestResult {
  /** The test module's id (ModuleDoc.id). */
  readonly file: string;
  /** Suite name, describe names…, test name. Empty for a file-level failure. */
  readonly path: readonly string[];
  readonly status: TestStatus;
  readonly ms: number;
  readonly failure?: TestFailure;
  /** Every line written while the test ran (its afterEach included), in
   *  order, verbatim: an empty System.print() is an empty line. */
  readonly output: readonly TestOutputLine[];
  /** Every picture snapshot the test took that was new or differed from
   *  its stored one, in the order taken (absent when none): what the Tests
   *  panel reviews. A matching snapshot leaves nothing here. */
  readonly snapshots?: readonly SnapshotEntry[];
}

/** An image a snapshot compares: its pixels (RGBA, 8 bits a channel, not
 *  premultiplied, row after row) and the same image as PNG bytes. */
export interface SnapshotImage {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
  readonly png: Uint8Array;
}

/** One snapshot a test took that needs a look: a `new` one (written as the
 *  stored picture; nothing to compare) or a `different` one (not written). */
export interface SnapshotEntry {
  /** The name the test gave (`matches("empty board")`). */
  readonly name: string;
  readonly status: "new" | "different";
  /** The stored picture; null for a new snapshot. */
  readonly expected: SnapshotImage | null;
  /** The picture the test drew. */
  readonly actual: SnapshotImage;
  /** Red where the two differ; null for a new snapshot and when the sizes
   *  differ. */
  readonly diff: SnapshotImage | null;
  /** How many pixels differ (0 for a new snapshot and when the sizes differ). */
  readonly differing: number;
  /** The changed areas, found with the difference (empty or absent when
   *  there is none): what the review steps through. */
  readonly regions?: readonly Region[];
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

/** Whether a test at `path` in `file` is selected by `filter`, or by any of
 *  a list of filters (no filter selects everything; an empty list nothing). */
export function matchesFilter(
  path: readonly string[],
  filter: TestFilter | readonly TestFilter[] | undefined,
  file: string,
): boolean {
  if (!filter) return true;
  const filters: readonly TestFilter[] = isFilterList(filter) ? filter : [filter];
  return filters.some(
    (f) => f.file === file && (!f.path || f.path.every((part, i) => path[i] === part)),
  );
}

/** Whether any of `filter` selects something in `file` (no filter: yes). */
export function filtersFile(
  filter: TestFilter | readonly TestFilter[] | undefined,
  file: string,
): boolean {
  if (!filter) return true;
  const filters: readonly TestFilter[] = isFilterList(filter) ? filter : [filter];
  return filters.some((f) => f.file === file);
}

function isFilterList(filter: TestFilter | readonly TestFilter[]): filter is readonly TestFilter[] {
  return Array.isArray(filter);
}
