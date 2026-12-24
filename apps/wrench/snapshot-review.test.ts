import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { root } from "../../sdk/std/signal.ts";
import { blankProject, projectResource } from "../../sdk/wren/runtime/project-model.ts";
import type { SnapshotEntry, SnapshotImage } from "../../sdk/wren/runtime/testing/protocol.ts";
import { testOutline } from "../../sdk/wren/runtime/testing/test-outline.ts";
import { createProjectStore } from "./project-store.ts";
import { groupResources, projectSnapshots, snapshotReview } from "./snapshot-review.ts";
import { createTestsModel, rowId } from "./tests-model.ts";

const CODE = `import "wren-testie/testie" for Testie
Testie.test("Board") {|it|
  it.should("one") {}
  it.should("two") {}
}
`;

const image = (n: number): SnapshotImage => ({
  width: 1,
  height: 1,
  rgba: new Uint8Array([n, n, n, 255]),
  png: new Uint8Array([n]),
});

test("the run's store is the project's snapshots/ resources, read live", async () => {
  const store = createProjectStore(blankProject());
  const snapshots = projectSnapshots(store);
  expect(await snapshots.read("board")).toBeNull();
  await snapshots.write("board", new Uint8Array([1, 2]));
  expect(projectResource(store.snapshot(), "snapshots/board.png")).toEqual(new Uint8Array([1, 2]));
  expect(await snapshots.read("board")).toEqual(new Uint8Array([1, 2]));
  // Kept while the program runs; refused (the test fails with why) on a
  // read-only peer.
  store.running.set(true);
  await snapshots.write("other", new Uint8Array([3]));
  store.running.set(false);
  store.readOnly.set(true);
  expect(snapshots.write("third", new Uint8Array([4]))).rejects.toThrow("read-only");
  await Promise.resolve();
});

test("Accept stores a different picture and passes the row; Reject of a new one removes it", () => {
  root(() => {
    const store = createProjectStore(blankProject());
    const tests = createTestsModel();
    const review = snapshotReview(store, tests);
    // The run stored the new one and left the different one's old picture.
    expect(store.addResource("snapshots/fresh.png", image(4).png)).toBeNull();
    expect(store.addResource("snapshots/board.png", image(1).png)).toBeNull();
    tests.begin([{ file: "t", name: "T", outline: testOutline(CODE) }]);
    const fresh: SnapshotEntry = {
      name: "fresh",
      status: "new",
      expected: null,
      actual: image(4),
      diff: null,
      differing: 0,
    };
    const board: SnapshotEntry = {
      name: "board",
      status: "different",
      expected: image(1),
      actual: image(2),
      diff: image(3),
      differing: 1,
    };
    tests.result({
      file: "t",
      path: ["Board", "one"],
      status: "new-snapshot",
      ms: 1,
      output: [],
      snapshots: [fresh],
    });
    tests.result({
      file: "t",
      path: ["Board", "two"],
      status: "fail",
      ms: 1,
      output: [],
      failure: { message: 'Snapshot "board" differs (1 pixel)', line: 4 },
      snapshots: [board],
    });
    const one = rowId("t", ["Board", "one"]);
    const two = rowId("t", ["Board", "two"]);
    const status = (id: string) =>
      requiredFixtureValue(
        tests.rows.get().find((r) => r.id === id),
        "Accept stores a different picture and passes the row; Reject of a new one removes it requires tests.rows.get().find((r) => r.id === id)",
      ).status;
    // A read-only peer cannot: nothing changes.
    store.readOnly.set(true);
    expect(review.accept(two, "board")).toContain("read-only");
    expect(status(two)).toBe("fail");
    store.readOnly.set(false);
    expect(review.accept(two, "board")).toBeNull();
    expect(projectResource(store.snapshot(), "snapshots/board.png")).toEqual(image(2).png);
    expect(status(two)).toBe("pass");
    expect(review.reject(one, "fresh")).toBeNull();
    expect(projectResource(store.snapshot(), "snapshots/fresh.png")).toBeNull();
    // Rejected: nothing was stored, so the test fails.
    expect(status(one)).toBe("fail");
    expect(tests.pendingSnapshots.get()).toBe(0);
  });
});

test("Accept All accepts every snapshot of the latest run, the filter notwithstanding", () => {
  root(() => {
    const store = createProjectStore(blankProject());
    const tests = createTestsModel();
    tests.begin([{ file: "t", name: "T", outline: testOutline(CODE) }]);
    for (const [test, name] of [
      ["one", "a"],
      ["two", "b"],
    ] as const)
      tests.result({
        file: "t",
        path: ["Board", test],
        status: "fail",
        ms: 1,
        output: [],
        failure: { message: "differs", line: 3 },
        snapshots: [
          {
            name,
            status: "different",
            expected: image(1),
            actual: image(5),
            diff: null,
            differing: 0,
          },
        ],
      });
    // A third test failed an Expect after storing a new snapshot.
    tests.result({
      file: "t",
      path: ["Board", "three"],
      status: "fail",
      ms: 1,
      output: [],
      failure: { message: "Expected 1 to be 2", line: 5 },
      snapshots: [
        { name: "c", status: "new", expected: null, actual: image(6), diff: null, differing: 0 },
      ],
    });
    tests.filter.set("one");
    expect(snapshotReview(store, tests).acceptAll()).toEqual([]);
    expect(tests.pendingSnapshots.get()).toBe(0);
    tests.filter.set("");
    const status = (t: string) =>
      requiredFixtureValue(
        tests.rows.get().find((r) => r.id === rowId("t", ["Board", t])),
        'Accept All accepts every snapshot of the latest run, the filter notwithstanding requires tests.rows.get().find((r) => r.id === rowId("t", ["Board", t]))',
      ).status;
    expect([status("one"), status("two"), status("three")]).toEqual(["pass", "pass", "fail"]);
    // Removed since the run: stored afresh.
    expect(projectResource(store.snapshot(), "snapshots/a.png")).toEqual(image(5).png);
    expect(projectResource(store.snapshot(), "snapshots/b.png")).toEqual(image(5).png);
  });
});

test("Accept All leaves the snapshots an earlier run left on rows a filtered rerun skipped", () => {
  root(() => {
    const store = createProjectStore(blankProject());
    const tests = createTestsModel();
    const files = [{ file: "t", name: "T", outline: testOutline(CODE) }];
    const different = (name: string) => ({
      name,
      status: "different" as const,
      expected: image(1),
      actual: image(7),
      diff: null,
      differing: 0,
    });
    const failed = (test: string, name: string) => {
      tests.result({
        file: "t",
        path: ["Board", test],
        status: "fail",
        ms: 1,
        output: [],
        failure: { message: "differs", line: 3 },
        snapshots: [different(name)],
      });
    };
    tests.begin(files);
    failed("one", "a");
    failed("two", "b");
    tests.finish({ passed: 0, failed: 2, skipped: 0, newSnapshots: 0, ms: 1 });
    tests.begin(files, [{ file: "t", path: ["Board", "two"] }]);
    failed("two", "b");
    tests.finish({ passed: 0, failed: 1, skipped: 0, newSnapshots: 0, ms: 1 });
    expect(snapshotReview(store, tests).acceptAll()).toEqual([]);
    const status = (t: string) =>
      requiredFixtureValue(
        tests.rows.get().find((r) => r.id === rowId("t", ["Board", t])),
        'Accept All leaves the snapshots an earlier run left on rows a filtered rerun skipped requires tests.rows.get().find((r) => r.id === rowId("t", ["Board", t]))',
      ).status;
    expect([status("one"), status("two")]).toEqual(["fail", "pass"]);
    expect(projectResource(store.snapshot(), "snapshots/a.png")).toBeNull();
    expect(projectResource(store.snapshot(), "snapshots/b.png")).toEqual(image(7).png);
    // Still reviewable one by one.
    expect(tests.waitingSnapshots.get().map((w) => w.entry.name)).toEqual(["a"]);
  });
});

test("the Explorer groups snapshots apart from the program's resources, by the name a test gave", () => {
  expect(
    groupResources([
      { name: "Help.md" },
      { name: "snapshots/empty board.png" },
      { name: "data.json" },
      { name: "snapshots/start.png" },
    ]),
  ).toEqual({
    program: ["Help.md", "data.json"],
    snapshots: [
      { resource: "snapshots/empty board.png", name: "empty board" },
      { resource: "snapshots/start.png", name: "start" },
    ],
  });
});
