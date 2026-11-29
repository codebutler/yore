import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { afterEach, expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { root } from "../../sdk/std/signal.ts";
import { bindTestStorage } from "../../sdk/platform/storage-test-fixture.ts";
import { ImageDiffView } from "../../sdk/gui/image-diff.ts";
import { Button, Canvas, Slider } from "../../sdk/gui/toolkit.ts";
import type { WidgetEvent, WidgetId } from "../../sdk/platform/renderer/types.ts";
import type { SnapshotEntry, SnapshotImage } from "../../sdk/wren/runtime/testing/protocol.ts";
import { testOutline } from "../../sdk/wren/runtime/testing/test-outline.ts";
import { createTestsModel, rowId, type TestRow } from "./tests-model.ts";
import { createTestsView } from "./tests-view.ts";

let release = () => {};
afterEach(() => {
  release();
});

const modifiers = { shift: false, alt: false, ctrl: false, meta: false };
const bounds = { left: 0, top: 0, right: 32, bottom: 32, width: 32, height: 32 };
const press = (id: WidgetId): Extract<WidgetEvent, { type: "press" }> => ({
  type: "press",
  id,
  button: 0,
  clientX: 4,
  clientY: 4,
  clickCount: 1,
  bounds,
  modifiers,
});

const CODE = `import "wren-testie/testie" for Testie
Testie.test("Board") {|it, skip|
  it.should("open") {}
}
`;

const image = (n: number): SnapshotImage => ({
  width: 2,
  height: 2,
  rgba: new Uint8Array(16).fill(n),
  png: new Uint8Array([n]),
});

function all(node: WidgetNode): WidgetNode[] {
  return [node, ...node.childNodes.flatMap(all)];
}

function hidden(node: WidgetNode): boolean {
  for (let n: WidgetNode | null = node; n; n = n.parent) if (n.state.layout.hidden) return true;
  return false;
}

test("a row's snapshots are reviewed in the detail pane; Accept, Reject and Accept All reach the window", () => {
  release = bindTestStorage(new Map());
  const { model, view, calls, dispose } = root((dispose) => {
    const model = createTestsModel();
    model.begin([{ file: "t_1", name: "BoardTest", outline: testOutline(CODE) }]);
    const calls: string[] = [];
    const view = createTestsView({
      model,
      onRunAll() {},
      onRerunFailed() {},
      onStop() {},
      onRunRow() {},
      onDebugRow() {},
      onGoTo() {},
      openMenu() {},
      onTestsOnSave() {},
      runTestsKey: null,
      onAcceptSnapshot: (row, name) => calls.push(`accept:${row.id}:${name}`),
      onRejectSnapshot: (row, name) => calls.push(`reject:${row.id}:${name}`),
      onAcceptAllSnapshots: () => calls.push("accept-all"),
    });
    return { model, view, calls, dispose };
  });
  // Effects run as each change lands (outside the root that built the view).
  const renderer = new RecordingRenderer();
  view.root.mount(renderer, "root");
  const acceptAll = () =>
    requiredFixtureValue(
      all(view.root).find(
        (n) => n instanceof Button && n.state.semantics.label === "Accept All Snapshots",
      ),
      "a row's snapshots are reviewed in the detail pane; Accept, Reject and Accept All reach the window requires all(view.root).find( (n) => n instanceof Button && n.state.semantics.label === \"Accept All Snapshots",
    );
  expect(hidden(acceptAll())).toBe(true);

  const different: SnapshotEntry = {
    name: "opening",
    status: "different",
    expected: image(1),
    actual: image(2),
    diff: image(255),
    differing: 4,
  };
  model.result({
    file: "t_1",
    path: ["Board", "open"],
    status: "fail",
    ms: 2,
    output: [],
    failure: { message: "differs", line: 3 },
    snapshots: [different],
  });
  const id = rowId("t_1", ["Board", "open"]);
  model.selected.set(id);
  expect(hidden(acceptAll())).toBe(false);

  const views = all(view.root).filter((n): n is ImageDiffView => n instanceof ImageDiffView);
  expect(views).toHaveLength(1);
  expect(views[0].getModes()).toContain("onion");
  const button = (text: string) =>
    requiredFixtureValue(
      all(views[0]).find((n) => n instanceof Button && n.getText() === text),
      "a row's snapshots are reviewed in the detail pane; Accept, Reject and Accept All reach the window requires all(views[0]).find((n) => n instanceof Button && n.getText() === text)",
    );
  renderer.emit(press(button("Accept").id));
  renderer.emit(press(button("Reject").id));
  renderer.emit(press(acceptAll().id));
  expect(calls).toEqual([`accept:${id}:opening`, `reject:${id}:opening`, "accept-all"]);
  dispose();
});

test("accepting one of a row's snapshots keeps the other's view live, mode and all", async () => {
  release = bindTestStorage(new Map());
  const { model, view, dispose } = root((dispose) => {
    const model = createTestsModel();
    model.begin([{ file: "t_1", name: "BoardTest", outline: testOutline(CODE) }]);
    const view = createTestsView({
      model,
      onRunAll() {},
      onRerunFailed() {},
      onStop() {},
      onRunRow() {},
      onDebugRow() {},
      onGoTo() {},
      openMenu() {},
      onTestsOnSave() {},
      runTestsKey: null,
      onAcceptSnapshot: (row, name) => {
        model.acceptSnapshot(row.id, name);
      },
      onRejectSnapshot() {},
      onAcceptAllSnapshots() {},
    });
    return { model, view, dispose };
  });
  const renderer = new RecordingRenderer();
  view.root.mount(renderer, "root");
  const entry = (name: string): SnapshotEntry => ({
    name,
    status: "different",
    expected: image(1),
    actual: image(2),
    diff: image(255),
    differing: 4,
  });
  model.result({
    file: "t_1",
    path: ["Board", "open"],
    status: "fail",
    ms: 2,
    output: [],
    failure: { message: "differs", line: 3 },
    snapshots: [entry("first"), entry("second")],
  });
  const id = rowId("t_1", ["Board", "open"]);
  model.selected.set(id);
  const views = () => all(view.root).filter((n): n is ImageDiffView => n instanceof ImageDiffView);
  expect(views()).toHaveLength(2);
  const second = views()[1];
  second.mode("zoom");
  model.acceptSnapshot(id, "first");
  expect(views()).toEqual([second]);
  expect(second.getMode()).toBe("zoom");
  expect(second.lifecycle).toBe("mounted");
  // The kept view still responds: a new mode rebuilds its stage (Onion skin's
  // slider, one picture) and writes it.
  const settle = async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  };
  await settle();
  const writes = () =>
    renderer.commands.filter((c) => c.type === "canvas-surface" && c.action.type === "write-pixels")
      .length;
  const before = writes();
  second.mode("onion");
  await settle();
  expect(all(second).some((n) => n instanceof Slider)).toBe(true);
  expect(all(second).filter((n) => n instanceof Canvas)).toHaveLength(1);
  expect(writes() - before).toBe(1);
  dispose();
});

test("retained snapshot review uses the latest row and retires original callback completions", async () => {
  release = bindTestStorage(new Map());
  let fail: (error: Error) => void = () => {
    throw new Error("Review completion was not initialized");
  };
  const completion = new Promise<void>((_resolve, reject) => {
    fail = reject;
  });
  const calls: { kind: string; row: TestRow; name: string }[] = [];
  const { model, view, dispose } = root((dispose) => {
    const model = createTestsModel();
    model.begin([{ file: "t_1", name: "BoardTest", outline: testOutline(CODE) }]);
    const view = createTestsView({
      model,
      onRunAll() {},
      onRerunFailed() {},
      onStop() {},
      onRunRow() {},
      onDebugRow() {},
      onGoTo() {},
      openMenu() {},
      onTestsOnSave() {},
      runTestsKey: null,
      onAcceptSnapshot(row, name) {
        calls.push({ kind: "accept", row, name });
        return completion;
      },
      onRejectSnapshot(row, name) {
        calls.push({ kind: "reject", row, name });
        return completion;
      },
      onAcceptAllSnapshots() {},
    });
    return { model, view, dispose };
  });
  const { environment, renderer } = recordingEnvironment();
  const mounted = environment.mount(view.root);
  const retirement = environment.retirement;
  const own = retirement.own.bind(retirement);
  const receipts: Promise<unknown>[] = [];
  retirement.own = (pending) => {
    receipts.push(pending);
    own(pending);
  };
  try {
    const snapshot: SnapshotEntry = {
      name: "opening",
      status: "different",
      expected: image(1),
      actual: image(2),
      diff: image(255),
      differing: 4,
    };
    const result = {
      file: "t_1",
      path: ["Board", "open"],
      status: "fail" as const,
      ms: 2,
      output: [],
      failure: { message: "first", line: 3 },
      snapshots: [snapshot],
    };
    model.result(result);
    model.selected.set(rowId("t_1", ["Board", "open"]));
    const firstRow = model.selectedRow.get();
    const review = all(view.root).find(
      (node): node is ImageDiffView => node instanceof ImageDiffView,
    );
    if (!review) throw new Error("Snapshot review was not built");
    model.result({ ...result, ms: 9, failure: { message: "latest", line: 4 } });
    const latestRow = model.selectedRow.get();
    if (!latestRow) throw new Error("Updated review row was not selected");
    expect(latestRow).not.toBe(firstRow);
    expect(all(view.root).find((node) => node instanceof ImageDiffView)).toBe(review);
    for (const label of ["Accept", "Reject"]) {
      const button = all(review).find((node) => node instanceof Button && node.getText() === label);
      if (!button) throw new Error(`Missing ${label} review button`);
      renderer.emit(press(button.id));
    }
    expect(calls.map(({ kind, name }) => [kind, name])).toEqual([
      ["accept", "opening"],
      ["reject", "opening"],
    ]);
    expect(calls.every(({ row }) => row === latestRow)).toBe(true);
    expect(receipts).toHaveLength(2);
    expect(receipts.every((pending) => pending === completion)).toBe(true);
    const settled = retirement.settled();
    const failure = new Error("original review failure");
    fail(failure);
    let rejected: unknown;
    try {
      await settled;
    } catch (error) {
      rejected = error;
    }
    expect(rejected).toBe(failure);
  } finally {
    retirement.own = own;
    mounted.unmount();
    view.root.dispose();
    dispose();
  }
});
