import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { root } from "../../sdk/std/signal.ts";
import { createTestsModel, rowId, testMarks, testOutputPlan } from "./tests-model.ts";
import { testOutline } from "../../sdk/wren/runtime/testing/test-outline.ts";
import type { SnapshotEntry, SnapshotImage } from "../../sdk/wren/runtime/testing/protocol.ts";

const CODE = `import "wren-testie/testie" for Testie
Testie.test("Score") {|it, skip|
  it.describe("lines") { it.should("one") {} it.should("four") {} }
  skip.should("later") {}
}
`;
const FILES = [{ file: "t_1", name: "ScoreTest", outline: testOutline(CODE) }];

describe("tests model", () => {
  test("begin lists every test as pending; results update rows, marks, failed and the summary", () => {
    root(() => {
      const m = createTestsModel();
      m.begin(FILES);
      expect(m.phase.get()).toBe("running");
      expect(m.rows.get().map((r) => [r.path.join(" › "), r.status, r.line])).toEqual([
        ["Score › lines › one", "pending", 3],
        ["Score › lines › four", "pending", 3],
        ["Score › later", "pending", 4],
      ]);
      m.result({
        file: "t_1",
        path: ["Score", "lines", "one"],
        status: "pass",
        ms: 3,
        output: [{ source: "test", text: "hi" }],
      });
      m.result({
        file: "t_1",
        path: ["Score", "lines", "four"],
        status: "fail",
        ms: 5,
        output: [],
        failure: { message: "boom", line: 3 },
      });
      expect(m.summary.get()).toBe("Running… 2 of 3");
      m.result({ file: "t_1", path: ["Score", "later"], status: "skip", ms: 0, output: [] });
      m.finish({ passed: 1, failed: 1, skipped: 1, newSnapshots: 0, ms: 9 });
      expect(m.phase.get()).toBe("done");
      expect(m.summary.get()).toBe("1 passed, 1 failed, 1 skipped (9 ms)");
      // Marks come from a live outline, coloured by status by path.
      expect(testMarks(testOutline(CODE), (path) => m.statusOf("t_1", path))).toEqual([
        { line: 2, status: "fail" }, // a suite line takes its worst test's status
        { line: 3, status: "fail" }, // `lines` and both tests sit on line 3: the worst wins
        { line: 4, status: "skip" },
      ]);
      expect(m.statusOf("t_1", ["Score", "lines", "one"])).toBe("pass");
      expect(m.failed.get()).toEqual([{ file: "t_1", path: ["Score", "lines", "four"] }]);
      m.selected.set(rowId("t_1", ["Score", "lines", "one"]));
      expect(m.selectedRow.get()?.result?.output).toEqual([{ source: "test", text: "hi" }]);
    });
  });

  test("the filter matches any path part or the file name; the selection survives a rerun", () => {
    root(() => {
      const m = createTestsModel();
      m.begin(FILES);
      m.filter.set("FOUR");
      expect(m.rows.get().map((r) => r.path.at(-1))).toEqual(["four"]);
      m.filter.set("scoretest");
      expect(m.rows.get()).toHaveLength(3);
      m.selected.set(rowId("t_1", ["Score", "later"]));
      m.begin(FILES);
      expect(m.selectedRow.get()?.path.at(-1)).toBe("later");
    });
  });

  test("a file-level failure is a row named after the file", () => {
    root(() => {
      const m = createTestsModel();
      m.begin(FILES);
      m.result({
        file: "t_1",
        path: [],
        status: "fail",
        ms: 0,
        output: [],
        failure: { message: "Could not load module", line: 2 },
      });
      expect(m.rows.get().find((r) => r.path.length === 0)).toMatchObject({
        fileName: "ScoreTest",
        status: "fail",
      });
      // Rerun Failed reruns its whole file; what the run never reached is not run.
      expect(m.failed.get()).toEqual([{ file: "t_1", path: [] }]);
      m.finish({ passed: 0, failed: 1, skipped: 0, newSnapshots: 0, ms: 1 });
      expect(
        m.rows
          .get()
          .filter((r) => r.path.length)
          .map((r) => r.status),
      ).toEqual(["none", "none", "none"]);
    });
  });

  test("begin with filters makes only their tests pending; the others keep their last result", () => {
    root(() => {
      const m = createTestsModel();
      m.begin(FILES);
      m.result({ file: "t_1", path: ["Score", "lines", "one"], status: "pass", ms: 3, output: [] });
      m.result({
        file: "t_1",
        path: ["Score", "lines", "four"],
        status: "fail",
        ms: 5,
        output: [],
      });
      m.result({ file: "t_1", path: ["Score", "later"], status: "skip", ms: 0, output: [] });
      m.finish({ passed: 1, failed: 1, skipped: 1, newSnapshots: 0, ms: 9 });
      m.begin(FILES, m.failed.get());
      expect(m.rows.get().map((r) => [r.path.at(-1), r.status, r.ms])).toEqual([
        ["one", "pass", 3],
        ["four", "pending", null],
        ["later", "skip", 0],
      ]);
      expect(m.summary.get()).toBe("Running… 0 of 1");
    });
  });

  test("failure marks: a filtered begin drops only the marks of the tests it reruns", () => {
    root(() => {
      const m = createTestsModel();
      const fail = (name: string, line: number) => {
        m.result({
          file: "t_1",
          path: ["Score", "lines", name],
          status: "fail",
          ms: 1,
          output: [],
          failure: { message: `${name} broke`, line },
        });
      };
      m.begin(FILES);
      fail("one", 3);
      fail("four", 5);
      m.finish({ passed: 0, failed: 2, skipped: 0, newSnapshots: 0, ms: 2 });
      const lines = () => (m.failureMarks.get().get("t_1") ?? []).map((d) => [d.line, d.message]);
      expect(lines()).toEqual([
        [3, "one broke"],
        [5, "four broke"],
      ]);
      // ▶ Run on "four": only its mark goes while it runs.
      m.begin(FILES, [{ file: "t_1", path: ["Score", "lines", "four"] }]);
      expect(lines()).toEqual([[3, "one broke"]]);
      m.filter.set("four"); // the search filter hides rows, not marks
      expect(lines()).toEqual([[3, "one broke"]]);
      fail("four", 6);
      expect(lines()).toEqual([
        [3, "one broke"],
        [6, "four broke"],
      ]);
      // A full run clears them all.
      m.begin(FILES);
      expect(m.failureMarks.get().size).toBe(0);
    });
  });

  test("snapshots: pending counted; Accept passes a row once no difference is left; Reject fails a new one", () => {
    root(() => {
      const m = createTestsModel();
      m.begin(FILES);
      const image = (n: number): SnapshotImage => ({
        width: 1,
        height: 1,
        rgba: new Uint8Array([n, n, n, 255]),
        png: new Uint8Array([n]),
      });
      const different = (name: string): SnapshotEntry => ({
        name,
        status: "different",
        expected: image(1),
        actual: image(2),
        diff: image(3),
        differing: 1,
      });
      const fresh = (name: string): SnapshotEntry => ({
        name,
        status: "new",
        expected: null,
        actual: image(4),
        diff: null,
        differing: 0,
      });
      m.result({
        file: "t_1",
        path: ["Score", "lines", "one"],
        status: "new-snapshot",
        ms: 3,
        output: [],
        snapshots: [fresh("a"), fresh("b")],
      });
      m.result({
        file: "t_1",
        path: ["Score", "lines", "four"],
        status: "fail",
        ms: 5,
        output: [],
        failure: { message: 'Snapshot "c" differs (1 pixel)', line: 3 },
        snapshots: [fresh("n"), different("c")],
      });
      expect(m.pendingSnapshots.get()).toBe(4);
      const one = rowId("t_1", ["Score", "lines", "one"]);
      const four = rowId("t_1", ["Score", "lines", "four"]);
      const row = (id: string) =>
        requiredFixtureValue(
          m.rows.get().find((r) => r.id === id),
          "snapshots: pending counted; Accept passes a row once no difference is left; Reject fails a new one requires m.rows.get().find((r) => r.id === id)",
        );
      // The last new one accepted: the row passes.
      m.acceptSnapshot(one, "a");
      expect(row(one).status).toBe("new-snapshot");
      m.acceptSnapshot(one, "b");
      expect(row(one).status).toBe("pass");
      expect(row(one).result?.snapshots).toBeUndefined();
      // The different one accepted: the failure and its mark go; the row's
      // new snapshot still waits, so it is new.
      expect(m.failureMarks.get().get("t_1")).toHaveLength(1);
      m.acceptSnapshot(four, "c");
      expect(row(four).status).toBe("new-snapshot");
      expect(row(four).result?.failure).toBeUndefined();
      expect(m.failureMarks.get().size).toBe(0);
      expect(m.pendingSnapshots.get()).toBe(1);
      // A name the row does not have changes nothing.
      const before = m.rows.get();
      m.acceptSnapshot(four, "nope");
      expect(m.rows.get()).toBe(before);
      m.acceptSnapshot(four, "n");
      expect(row(four).status).toBe("pass");
      expect(m.pendingSnapshots.get()).toBe(0);
    });
  });

  test("rejecting a new snapshot fails its row: nothing was stored", () => {
    root(() => {
      const m = createTestsModel();
      m.begin(FILES);
      const image = { width: 1, height: 1, rgba: new Uint8Array(4), png: new Uint8Array(1) };
      const fresh = (name: string): SnapshotEntry => ({
        name,
        status: "new",
        expected: null,
        actual: image,
        diff: null,
        differing: 0,
      });
      const one = rowId("t_1", ["Score", "lines", "one"]);
      const four = rowId("t_1", ["Score", "lines", "four"]);
      m.result({
        file: "t_1",
        path: ["Score", "lines", "one"],
        status: "new-snapshot",
        ms: 3,
        output: [],
        snapshots: [fresh("empty board"), fresh("b")],
      });
      m.result({
        file: "t_1",
        path: ["Score", "lines", "four"],
        status: "fail",
        ms: 3,
        output: [],
        failure: { message: "Expected 1 to be 2", line: 3 },
        snapshots: [fresh("c")],
      });
      const row = (id: string) =>
        requiredFixtureValue(
          m.rows.get().find((r) => r.id === id),
          "rejecting a new snapshot fails its row: nothing was stored requires m.rows.get().find((r) => r.id === id)",
        );
      m.rejectSnapshot(one, "empty board");
      expect(row(one).status).toBe("fail");
      expect(row(one).result?.status).toBe("fail");
      expect(row(one).result?.failure).toEqual({
        message: 'Snapshot "empty board" was rejected; nothing was stored.',
        line: null,
      });
      expect(row(one).result?.snapshots?.map((x) => x.name)).toEqual(["b"]);
      expect(m.failed.get()).toContainEqual({ file: "t_1", path: ["Score", "lines", "one"] });
      // Keeping the other new one does not undo the rejection.
      m.acceptSnapshot(one, "b");
      expect(row(one).status).toBe("fail");
      // A row that failed for its own reason keeps that reason.
      m.rejectSnapshot(four, "c");
      expect(row(four).result?.failure?.message).toBe("Expected 1 to be 2");
    });
  });

  test("the summary is recounted after a review; a run's end selects its first snapshot to review only when nothing is selected", () => {
    root(() => {
      const m = createTestsModel();
      m.begin(FILES);
      const image = { width: 1, height: 1, rgba: new Uint8Array(4), png: new Uint8Array(1) };
      const one = rowId("t_1", ["Score", "lines", "one"]);
      const four = rowId("t_1", ["Score", "lines", "four"]);
      m.result({ file: "t_1", path: ["Score", "lines", "one"], status: "pass", ms: 1, output: [] });
      m.result({
        file: "t_1",
        path: ["Score", "lines", "four"],
        status: "fail",
        ms: 2,
        output: [],
        failure: { message: 'Snapshot "c" differs (1 pixel)', line: 3 },
        snapshots: [
          {
            name: "c",
            status: "different",
            expected: image,
            actual: image,
            diff: image,
            differing: 1,
          },
        ],
      });
      m.result({ file: "t_1", path: ["Score", "later"], status: "skip", ms: 0, output: [] });
      // Nothing is selected: the run's snapshot row is.
      m.finish({ passed: 1, failed: 1, skipped: 1, newSnapshots: 0, ms: 7 });
      expect(m.selected.get()).toBe(four);
      expect(m.summary.get()).toBe("1 passed, 1 failed, 1 skipped (7 ms)");
      m.acceptSnapshot(four, "c");
      expect(m.summary.get()).toBe("2 passed, 0 failed, 1 skipped (7 ms)");
      // A selected row with a snapshot to review stays selected.
      m.begin(FILES);
      m.result({
        file: "t_1",
        path: ["Score", "lines", "one"],
        status: "new-snapshot",
        ms: 1,
        output: [],
        snapshots: [
          { name: "a", status: "new", expected: null, actual: image, diff: null, differing: 0 },
        ],
      });
      m.result({
        file: "t_1",
        path: ["Score", "lines", "four"],
        status: "new-snapshot",
        ms: 1,
        output: [],
        snapshots: [
          { name: "b", status: "new", expected: null, actual: image, diff: null, differing: 0 },
        ],
      });
      m.selected.set(four);
      m.finish({ passed: 0, failed: 0, skipped: 0, newSnapshots: 2, ms: 3 });
      expect(m.selected.get()).toBe(four);
      expect(m.summary.get()).toBe("0 passed, 0 failed, 2 new (3 ms)");
      m.rejectSnapshot(one, "a");
      expect(m.summary.get()).toBe("0 passed, 1 failed, 1 new (3 ms)");
      // A row the user picked with nothing to review (a failure they are
      // reading) is not moved by a run that leaves a snapshot elsewhere.
      m.begin(FILES);
      m.result({
        file: "t_1",
        path: ["Score", "lines", "one"],
        status: "fail",
        ms: 1,
        output: [],
        failure: { message: "boom", line: 2 },
      });
      m.result({
        file: "t_1",
        path: ["Score", "lines", "four"],
        status: "new-snapshot",
        ms: 1,
        output: [],
        snapshots: [
          { name: "d", status: "new", expected: null, actual: image, diff: null, differing: 0 },
        ],
      });
      m.selected.set(one);
      m.finish({ passed: 0, failed: 1, skipped: 0, newSnapshots: 1, ms: 3 });
      expect(m.selected.get()).toBe(one);
    });
  });

  test("Accept All's list is the latest run's: a filtered rerun leaves other rows' snapshots out", () => {
    root(() => {
      const m = createTestsModel();
      const image = { width: 1, height: 1, rgba: new Uint8Array(4), png: new Uint8Array(1) };
      const fresh = (name: string): SnapshotEntry => ({
        name,
        status: "new",
        expected: null,
        actual: image,
        diff: null,
        differing: 0,
      });
      const one = rowId("t_1", ["Score", "lines", "one"]);
      const four = rowId("t_1", ["Score", "lines", "four"]);
      m.begin(FILES);
      for (const [leaf, name] of [
        ["one", "a"],
        ["four", "b"],
      ] as const)
        m.result({
          file: "t_1",
          path: ["Score", "lines", leaf],
          status: "new-snapshot",
          ms: 1,
          output: [],
          snapshots: [fresh(name)],
        });
      m.finish({ passed: 0, failed: 0, skipped: 0, newSnapshots: 2, ms: 1 });
      expect(m.runSnapshots.get().map((w) => w.rowId)).toEqual([one, four]);
      // Rerun only `four`: `one`'s snapshot still waits, but not for Accept All.
      m.begin(FILES, [{ file: "t_1", path: ["Score", "lines", "four"] }]);
      m.result({
        file: "t_1",
        path: ["Score", "lines", "four"],
        status: "new-snapshot",
        ms: 1,
        output: [],
        snapshots: [fresh("b")],
      });
      m.finish({ passed: 0, failed: 0, skipped: 0, newSnapshots: 1, ms: 1 });
      expect(m.waitingSnapshots.get().map((w) => w.rowId)).toEqual([one, four]);
      expect(m.runSnapshots.get().map((w) => w.rowId)).toEqual([four]);
      expect(m.pendingSnapshots.get()).toBe(1);
      expect(m.summary.get()).toBe("0 passed, 0 failed, 1 new (1 ms)");
    });
  });

  test("accepting a new snapshot never passes a test that failed for another reason", () => {
    root(() => {
      const m = createTestsModel();
      m.begin(FILES);
      const image = { width: 1, height: 1, rgba: new Uint8Array(4), png: new Uint8Array(1) };
      m.result({
        file: "t_1",
        path: ["Score", "lines", "one"],
        status: "fail",
        ms: 3,
        output: [],
        failure: { message: "Expected 1 to be 2", line: 3 },
        snapshots: [
          { name: "a", status: "new", expected: null, actual: image, diff: null, differing: 0 },
        ],
      });
      const one = rowId("t_1", ["Score", "lines", "one"]);
      m.acceptSnapshot(one, "a");
      const row = requiredFixtureValue(
        m.rows.get().find((r) => r.id === one),
        "accepting a new snapshot never passes a test that failed for another reason requires m.rows.get().find((r) => r.id === one)",
      );
      expect(row.status).toBe("fail");
      expect(row.result?.failure?.message).toBe("Expected 1 to be 2");
      expect(row.result?.snapshots).toBeUndefined();
      expect(m.failureMarks.get().get("t_1")).toHaveLength(1);
      expect(m.pendingSnapshots.get()).toBe(0);
    });
  });
});

describe("how a run starts in Output", () => {
  test("a run from Save Now appends, stays behind, and is silent with no tests", () => {
    for (const programRunning of [false, true])
      expect(testOutputPlan({ onSave: true, programRunning })).toEqual({
        raise: false,
        clear: false,
        separator: true,
        sayNoTests: false,
      });
  });

  test("Run Tests clears Output and comes forward", () => {
    expect(testOutputPlan({ onSave: false, programRunning: false })).toEqual({
      raise: true,
      clear: true,
      separator: false,
      sayNoTests: true,
    });
  });

  test("Run Tests beside a running program keeps its Output and adds a separator", () => {
    expect(testOutputPlan({ onSave: false, programRunning: true })).toEqual({
      raise: true,
      clear: false,
      separator: true,
      sayNoTests: true,
    });
  });
});
