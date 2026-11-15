// The Tests panel's model: one row per test the outline declares (file by
// file, in declaration order), each with its last result; the run's phase
// and summary line; the selected row; what Rerun Failed reruns; and each
// test's (or suite's, or section's) status by path, which the code editor
// colours its ▶ marks from over a LIVE outline (`testMarks`), so the marks
// follow edits. Pure signals: no widgets, tested headless.
import { batch, computed, signal, type ReadSignal, type Signal } from "../../sdk/std/signal.ts";
import {
  matchesFilter,
  type SnapshotEntry,
  type TestFailure,
  type TestFilter,
  type TestResult,
  type TestStatus,
  type TestSummary,
} from "../../sdk/wren/runtime/testing/protocol.ts";
import type { TestMark } from "../../sdk/wren/runtime/testing/test-outline.ts";
import type { CodeEditorDiagnostic, CodeEditorTestMark } from "../../sdk/gui/content.ts";
import { itemAt } from "../../sdk/std/array.ts";

export type TestRunPhase = "idle" | "waiting" | "running" | "done";

/** A row's state: a result's status, `"pending"` while the run it is in has
 *  not reported it, `"none"` when it has never run (or its run ended
 *  without reporting it). */
export type TestRowStatus = TestStatus | "pending" | "none";

export interface TestRow {
  /** rowId(file, path). */
  readonly id: string;
  /** The test module's id. */
  readonly file: string;
  /** The test module's name. */
  readonly fileName: string;
  /** Suite, describe…, test; empty for a file-level failure. */
  readonly path: readonly string[];
  /** The test's line in its file (outline), or null when the outline has none. */
  readonly line: number | null;
  readonly status: TestRowStatus;
  readonly ms: number | null;
  readonly result: TestResult | null;
}

/** A ▶ mark's status, in the code editor's vocabulary. */
export type TestMarkStatus = CodeEditorTestMark["status"];

/** One test file a run expects: its id, its name and its outline now. */
export interface ExpectedTestFile {
  readonly file: string;
  readonly name: string;
  readonly outline: readonly TestMark[];
}

/** A snapshot waiting for review, and the row it is in. */
export interface WaitingSnapshot {
  readonly rowId: string;
  readonly entry: SnapshotEntry;
}

export interface TestsModel {
  readonly phase: ReadSignal<TestRunPhase>;
  /** Declaration order (file, then outline order), narrowed by `filter`. */
  readonly rows: ReadSignal<readonly TestRow[]>;
  /** Matches any path part or the file name, case-insensitive. */
  readonly filter: Signal<string>;
  /** Whether saving the project runs its tests (per project; index.ts seeds
   *  and stores it, the panel's menu toggles it). */
  readonly testsOnSave: Signal<boolean>;
  /** A Debug Test run is under way in this window (index.ts sets it; End
   *  is enabled while it is). */
  readonly debugging: Signal<boolean>;
  /** "23 passed, 1 failed, 2 skipped (812 ms)" / "Running… 3 of 26". */
  readonly summary: ReadSignal<string>;
  /** A row id. */
  readonly selected: Signal<string | null>;
  /** The selected row (whether or not `filter` shows it). */
  readonly selectedRow: ReadSignal<TestRow | null>;
  /** One filter per failed test, for Rerun Failed (a file-level failure
   *  reruns its whole file). */
  readonly failed: ReadSignal<readonly TestFilter[]>;
  /** Each test file's failure marks (one per failed test with a line), by
   *  file id. A test's mark lasts until a run re-runs that test: a
   *  filtered begin keeps every other failure's mark (whatever `filter`
   *  shows). */
  readonly failureMarks: ReadSignal<ReadonlyMap<string, readonly CodeEditorDiagnostic[]>>;
  /** Every snapshot waiting for review (new or different), row by row
   *  (whatever `filter` shows), the latest run's and those an earlier run
   *  left on rows it did not rerun. */
  readonly waitingSnapshots: ReadSignal<readonly WaitingSnapshot[]>;
  /** The snapshots waiting for review on the rows the latest run reported:
   *  what Accept All accepts. */
  readonly runSnapshots: ReadSignal<readonly WaitingSnapshot[]>;
  /** How many of the latest run's snapshots wait for review. */
  readonly pendingSnapshots: ReadSignal<number>;
  /** The user accepted row `rowId`'s snapshot `name` (index.ts has stored
   *  the picture): it leaves the row. A failed row passes (its failure, and
   *  so its mark, gone — or new while a new snapshot is left) only when the
   *  accepted one was a difference and no other difference is left: a test
   *  that failed for another reason stays failed. A new row with no new
   *  snapshot left passes. */
  acceptSnapshot(rowId: string, name: string): void;
  /** The user rejected row `rowId`'s snapshot `name`: its images leave the
   *  row. A different one leaves the row failed. A new one fails it —
   *  `Snapshot "<name>" was rejected; nothing was stored.` — unless it
   *  already failed for its own reason, which it keeps. */
  rejectSnapshot(rowId: string, name: string): void;
  /** The status of the test at `path` in `file`, or the worst of the tests
   *  under it for a suite or section (reactive: read it in a computed). */
  statusOf(file: string, path: readonly string[]): TestMarkStatus;
  /** A run starts: rows from the files' outlines. With `filters`, only the
   *  tests they select go pending; every other row keeps its last result. */
  begin(expected: readonly ExpectedTestFile[], filters?: readonly TestFilter[]): void;
  /** The run waits for another to finish. */
  waiting(): void;
  result(r: TestResult): void;
  /** A run's results are all in. When no row is selected (or the selected
   *  row is gone), the first of the run's rows with a snapshot to review is
   *  selected, so its review shows. A row the user selected is never moved. */
  finish(summary: TestSummary): void;
  reset(): void;
}

/** A row's id: its file and path, joined by NULs (no name contains one). */
export function rowId(file: string, path: readonly string[]): string {
  return `${file}\u0000${path.join("\u0000")}`;
}

/** A row status as a ▶ mark shows it. */
export function markStatus(status: TestRowStatus): TestMarkStatus {
  if (status === "new-snapshot") return "new";
  if (status === "pending") return "none";
  return status;
}

/** Worse first: a failure; then not known yet; then a new snapshot; then a
 *  pass; then a skip (a suite that passed with one test skipped passed). */
const RANK: Record<TestMarkStatus, number> = { fail: 4, none: 3, new: 2, pass: 1, skip: 0 };

/** The worse of two mark statuses. */
export function worstStatus(a: TestMarkStatus, b: TestMarkStatus): TestMarkStatus {
  return RANK[b] > RANK[a] ? b : a;
}

/** One ▶ mark per outline line, each coloured by `statusOf` its suite,
 *  section or test; marks sharing a line show the worst. Pure: the editor
 *  calls it over the outline it has now. */
export function testMarks(
  outline: readonly TestMark[],
  statusOf: (path: readonly string[]) => TestMarkStatus,
): CodeEditorTestMark[] {
  const byLine = new Map<number, TestMarkStatus>();
  for (const mark of outline) {
    const status = statusOf(mark.path);
    const had = byLine.get(mark.line);
    byLine.set(mark.line, had === undefined ? status : worstStatus(had, status));
  }
  return [...byLine].sort((a, b) => a[0] - b[0]).map(([line, status]) => ({ line, status }));
}

/** The failed rows' marks, by file: each failure's message on its line. */
export function failureMarksOf(rows: readonly TestRow[]): Map<string, CodeEditorDiagnostic[]> {
  const out = new Map<string, CodeEditorDiagnostic[]>();
  for (const r of rows) {
    const failure = r.status === "fail" ? r.result?.failure : undefined;
    if (!failure?.line) continue;
    const marks = out.get(r.file) ?? [];
    marks.push({ line: failure.line, message: failure.message, severity: "error" });
    out.set(r.file, marks);
  }
  return out;
}

const startsWith = (path: readonly string[], prefix: readonly string[]) =>
  prefix.length <= path.length && prefix.every((part, i) => path[i] === part);

export function createTestsModel(): TestsModel {
  const phase = signal<TestRunPhase>("idle");
  const all = signal<readonly TestRow[]>([]);
  const filter = signal("");
  const selected = signal<string | null>(null);
  /** How many rows the current run expects (those it made pending). */
  const expectedCount = signal(0);
  const done = signal<TestSummary | null>(null);
  /** The rows the latest run reported a result for. */
  const ran = signal<ReadonlySet<string>>(new Set());
  let names = new Map<string, string>();

  const rows = computed(() => {
    const text = filter.get().trim().toLowerCase();
    const list = all.get();
    if (!text) return list;
    return list.filter(
      (r) =>
        r.fileName.toLowerCase().includes(text) ||
        r.path.some((part) => part.toLowerCase().includes(text)),
    );
  });

  const summary = computed(() => {
    const p = phase.get();
    if (p === "idle") return "";
    if (p === "waiting") return "Waiting for another test run…";
    if (p === "running") {
      const expected = expectedCount.get();
      const pending = all.get().filter((r) => r.status === "pending").length;
      return `Running… ${String(expected - pending)} of ${String(expected)}`;
    }
    const s = done.get();
    if (!s) return "";
    // Counted from the run's rows, so a review (Accept turns a failure into
    // a pass, Reject a new snapshot into a failure) shows at once.
    const ids = ran.get();
    const count = { pass: 0, fail: 0, skip: 0, "new-snapshot": 0 };
    for (const r of all.get())
      if (ids.has(r.id) && r.status in count) count[r.status as keyof typeof count]++;
    const parts = [`${String(count.pass)} passed`, `${String(count.fail)} failed`];
    if (count.skip) parts.push(`${String(count.skip)} skipped`);
    if (count["new-snapshot"]) parts.push(`${String(count["new-snapshot"])} new`);
    return `${parts.join(", ")} (${String(s.ms)} ms)`;
  });

  const selectedRow = computed(() => {
    const id = selected.get();
    return id === null ? null : (all.get().find((r) => r.id === id) ?? null);
  });

  const failed = computed<readonly TestFilter[]>(() =>
    all
      .get()
      .filter((r) => r.status === "fail")
      .map((r) => ({ file: r.file, path: r.path })),
  );

  const failureMarks = computed(() => failureMarksOf(all.get()));

  const waitingSnapshots = computed<readonly WaitingSnapshot[]>(() =>
    all.get().flatMap((r) => (r.result?.snapshots ?? []).map((entry) => ({ rowId: r.id, entry }))),
  );
  const runSnapshots = computed<readonly WaitingSnapshot[]>(() => {
    const ids = ran.get();
    return waitingSnapshots.get().filter((w) => ids.has(w.rowId));
  });
  const pendingSnapshots = computed(() => runSnapshots.get().length);

  /** Row `id` with snapshot `name` taken out of its result, its status
   *  (and a failure of its own, if it gives one) from `status`. */
  const dropSnapshot = (
    id: string,
    name: string,
    status: (
      row: TestRow,
      dropped: SnapshotEntry,
      left: readonly SnapshotEntry[],
    ) => TestRowStatus | { readonly status: "fail"; readonly failure: TestFailure },
  ) => {
    const list = all.get();
    const at = list.findIndex((r) => r.id === id);
    const row = itemAt(list, at);
    const result = row?.result;
    const dropped = result?.snapshots?.find((x) => x.name === name);
    if (!row || !result?.snapshots || !dropped) return;
    const left = result.snapshots.filter((x) => x.name !== name);
    const answer = status(row, dropped, left);
    const next = typeof answer === "string" ? answer : answer.status;
    const { snapshots: _gone, failure: _was, ...rest } = result;
    const failure = typeof answer === "string" ? result.failure : answer.failure;
    const kept: TestResult = {
      ...rest,
      status: next === "pending" || next === "none" ? result.status : next,
      ...(next === "fail" && failure ? { failure } : {}),
      ...(left.length ? { snapshots: left } : {}),
    };
    const copy = [...list];
    copy[at] = { ...row, status: next, result: kept };
    all.set(copy);
  };

  const row = (
    file: string,
    path: readonly string[],
    line: number | null,
    status: TestRowStatus,
    result: TestResult | null = null,
  ): TestRow => ({
    id: rowId(file, path),
    file,
    fileName: names.get(file) ?? file,
    path,
    line,
    status,
    ms: result ? result.ms : null,
    result,
  });

  return {
    testsOnSave: signal(false),
    debugging: signal(false),
    phase,
    rows,
    filter,
    summary,
    selected,
    selectedRow,
    failed,
    failureMarks,
    waitingSnapshots,
    runSnapshots,
    pendingSnapshots,
    acceptSnapshot(id, name) {
      dropSnapshot(id, name, (row, dropped, left) => {
        const stillNew = left.some((x) => x.status === "new");
        // A failed test failed BECAUSE of a difference (matches aborts at
        // it): accepting that difference, with no other left, passes it.
        // Accepting a new snapshot never clears a failure it did not cause.
        if (row.status === "fail") {
          if (dropped.status !== "different" || left.some((x) => x.status === "different"))
            return "fail";
          return stillNew ? "new-snapshot" : "pass";
        }
        if (row.status === "new-snapshot" && !stillNew) return "pass";
        return row.status;
      });
    },
    rejectSnapshot(id, name) {
      dropSnapshot(id, name, (row, dropped) =>
        dropped.status === "new" && row.status !== "fail"
          ? {
              status: "fail",
              failure: {
                message: `Snapshot "${name}" was rejected; nothing was stored.`,
                line: null,
              },
            }
          : row.status,
      );
    },
    statusOf(file, path) {
      let status: TestMarkStatus | null = null;
      for (const r of all.get()) {
        if (r.file !== file || r.path.length === 0 || !startsWith(r.path, path)) continue;
        const s = markStatus(r.status);
        status = status === null ? s : worstStatus(status, s);
      }
      return status ?? "none";
    },
    begin(expected, filters) {
      names = new Map(expected.map((f) => [f.file, f.name]));
      const before = new Map(all.get().map((r) => [r.id, r]));
      const runs = (file: string, path: readonly string[]) =>
        !filters || matchesFilter(path, filters, file);
      const next: TestRow[] = [];
      let pending = 0;
      for (const f of expected) {
        const seen = new Set<string>();
        for (const mark of f.outline) {
          if (mark.kind !== "test" && mark.kind !== "skip") continue;
          const id = rowId(f.file, mark.path);
          if (seen.has(id)) continue;
          seen.add(id);
          if (runs(f.file, mark.path)) {
            next.push(row(f.file, mark.path, mark.line, "pending"));
            pending++;
            continue;
          }
          const prev = before.get(id);
          next.push(
            prev
              ? { ...prev, fileName: f.name, line: mark.line }
              : row(f.file, mark.path, mark.line, "none"),
          );
        }
        // Rows the outline does not declare (a file-level failure, a test
        // made in a loop) stay only while this run does not rerun them.
        if (filters)
          for (const prev of before.values())
            if (prev.file === f.file && !seen.has(prev.id) && !runs(prev.file, prev.path))
              next.push({ ...prev, fileName: f.name });
      }
      batch(() => {
        all.set(next);
        expectedCount.set(pending);
        ran.set(new Set());
        done.set(null);
        phase.set("running");
        const id = selected.get();
        if (id !== null && !next.some((r) => r.id === id)) selected.set(null);
      });
    },
    waiting() {
      phase.set("waiting");
    },
    result(r) {
      const id = rowId(r.file, r.path);
      const list = [...all.get()];
      const at = list.findIndex((x) => x.id === id);
      const previous = at >= 0 ? list[at] : undefined;
      const made = row(r.file, r.path, previous?.line ?? null, r.status, r);
      if (at >= 0) list[at] = made;
      else {
        // After the file's last row (its rows are together), else at the end.
        let last = -1;
        list.forEach((x, i) => {
          if (x.file === r.file) last = i;
        });
        list.splice(last >= 0 ? last + 1 : list.length, 0, made);
      }
      batch(() => {
        all.set(list);
        ran.set(new Set(ran.get()).add(id));
        if (phase.get() === "waiting") phase.set("running");
      });
    },
    finish(s) {
      batch(() => {
        // What the run did not reach (stopped, or its file failed to load).
        all.set(all.get().map((r) => (r.status === "pending" ? { ...r, status: "none" } : r)));
        done.set(s);
        phase.set("done");
        // Only an empty selection is filled: a row the user picked (one
        // whose failure they are reading, say) stays picked, even when a
        // quiet run from Save Now leaves a snapshot on another row.
        if (selectedRow.get() === null) {
          const first = itemAt(runSnapshots.get(), 0);
          if (first) selected.set(first.rowId);
        }
      });
    },
    reset() {
      batch(() => {
        all.set([]);
        expectedCount.set(0);
        ran.set(new Set());
        done.set(null);
        selected.set(null);
        phase.set("idle");
      });
    },
  };
}

/** How a test run starts in Output and the dock. A run from Save Now is
 *  quiet: it appends to Output and leaves the panels where they are (the ▶
 *  marks, the Problems count and the Tests summary report it), and a
 *  project with no tests says nothing. A run the user asked for brings the
 *  Tests panel forward and starts Output afresh, unless a program is
 *  running: its output stays, and a separator line marks where the tests
 *  begin. */
export interface TestOutputPlan {
  /** Bring the Tests panel to the front. */
  readonly raise: boolean;
  /** Clear Output first. */
  readonly clear: boolean;
  /** Append a separator line before the run's lines. */
  readonly separator: boolean;
  /** Say "No tests" when the project has none. */
  readonly sayNoTests: boolean;
}

export function testOutputPlan(how: {
  readonly onSave: boolean;
  readonly programRunning: boolean;
}): TestOutputPlan {
  if (how.onSave) return { raise: false, clear: false, separator: true, sayNoTests: false };
  return {
    raise: true,
    clear: !how.programRunning,
    separator: how.programRunning,
    sayNoTests: true,
  };
}

/** The line that separates a test run from the Output before it. */
export const TEST_OUTPUT_SEPARATOR = "// ─────────── Tests ───────────";
