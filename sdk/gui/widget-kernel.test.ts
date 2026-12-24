import { TestWidgetNode as WidgetNode } from "./internal/test-widget-node.ts";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type {
  RenderCommand,
  WidgetEventResponse,
  FileDragSnapshot,
  RenderPatch,
  RenderResult,
  WidgetRenderer,
  RenderSnapshot,
  WidgetEventSink,
  WidgetId,
  HostFocusRequest,
} from "../platform/renderer/types.ts";
import {
  RecordingRenderer,
  type RecordingTree,
  KeyedChildren,
  resetWidgetIdsForTest,
} from "./widget-kernel.ts";
import type { KeyInput } from "../platform/keyboard.ts";
import { createSemanticGroupScope } from "./internal/semantic-group-scope.ts";
import { recordingEnvironment } from "./test-environment.ts";
import { effect, signal } from "../std/signal.ts";
import { widgetKernel } from "./internal/widget-kernel-access.ts";
import { captureSubscriptions, HandlerSlot, Listeners, uncaptured } from "./internal/listeners.ts";
import { bindStorageHost } from "../platform/storage-host.ts";
import { Box } from "./internal/widgets/box.ts";
import { CodeEditor } from "./internal/widgets/code-editor.ts";
import { px } from "./internal/widgets/widget.ts";
import {
  RENDERER_SNAPSHOT_ADMISSION,
  type RendererSnapshotAdmission,
} from "../platform/renderer/renderer-admission.ts";
import { RENDERER_ROOT_RETIREMENT } from "../platform/desktop-input-routing.ts";
import {
  requireSkiaSnapshots,
  SkiaCapabilityAdmissionError,
} from "../platform/renderer/skia-capability-admission.ts";

let releaseStorage: (() => void) | null = null;
beforeEach(() => {
  resetWidgetIdsForTest();
  // Exercise every kernel test with the DFS/index comparison enabled in CI.
  const values = new Map([["yore.kernel.indexDebug", "1"]]);
  const storage = {
    get: (key: string) => values.get(key) ?? null,
    set: (key: string, value: string) => void values.set(key, value),
    delete: (key: string) => void values.delete(key),
    clear: () => {
      values.clear();
    },
    entries: (prefix = "") => [...values].filter(([key]) => key.startsWith(prefix)),
  };
  releaseStorage = bindStorageHost({
    local: storage,
    session: storage,
    onLocalChange: () => () => {},
  });
});
afterEach(() => {
  releaseStorage?.();
  releaseStorage = null;
});
const sharedCheckExecutor = {
  checkbox: { pointer: "shared", key: "shared", programmatic: "shared" },
  radio: { pointer: "shared", key: "shared", programmatic: "shared", arrows: "shared" },
} as const;

class DomainAdmissionRecordingRenderer extends RecordingRenderer {
  readonly admissions: WidgetId[][] = [];
  [RENDERER_SNAPSHOT_ADMISSION](request: RendererSnapshotAdmission<string, RecordingTree>): void {
    if (request.type === "inserted-subtrees")
      this.admissions.push(request.subtrees.map((snapshot) => snapshot.id));
    requireSkiaSnapshots(
      request.type === "initial-snapshot" ? [request.root] : request.subtrees,
      request.type === "initial-snapshot" ? "initial-snapshot" : "inserted-subtree",
    );
  }
}

describe("widget kernel", () => {
  test("a mounted root cannot be adopted into another tree", () => {
    const overlay = new WidgetNode("popover");
    const overlayRenderer = new RecordingRenderer();
    const overlayMount = overlay.mount(overlayRenderer, "overlay");
    const destination = new WidgetNode("column");
    const destinationMount = destination.mount(new RecordingRenderer(), "window");

    expect(() => destination.append(overlay)).toThrow(/mounted root cannot be moved/);
    expect(overlay.parent).toBeNull();
    expect(overlay.lifecycle).toBe("mounted");
    expect(destination.childNodes).not.toContain(overlay);
    expect(overlayRenderer.mounts[0]?.root.id).toBe(overlay.id);

    destinationMount.dispose();
    overlayMount.dispose();
  });

  test("a slider appended after mount is admitted and its active input is cancelled on removal", () => {
    const renderer = new RecordingRenderer();
    const root = new WidgetNode("column");
    const mounted = root.mount(renderer, "sliders");
    const slider = new WidgetNode("slider").control({ value: "20", min: 0, max: 100, step: 1 });
    expect(renderer.sliderProjections).toHaveLength(0);

    root.append(slider);
    expect(renderer.sliderProjections.at(-1)?.value.id).toBe(slider.id);
    const inputs = renderer.mounts[0].inputs;
    const operation = inputs.beginSliderOperation(slider.id, "pointer");
    inputs.slider({
      type: "slider-pointer",
      id: slider.id,
      operation,
      phase: "down",
      pointerId: 1,
      fraction: 0.3,
      onThumb: false,
      streamCapture: "confirmed",
      sample: {
        pointerId: 1,
        pointerType: "mouse",
        primary: true,
        button: 0,
        buttons: 1,
        detail: 1,
        clientX: 30,
        clientY: 0,
        movementX: 0,
        movementY: 0,
        pressure: 0.5,
        bounds: { left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20 },
        modifiers: { shift: false, alt: false, ctrl: false, meta: false },
      },
    });
    expect(renderer.projectedSliderActive.at(-1)).toEqual({ id: slider.id, active: true });

    root.remove(slider);
    expect(renderer.projectedSliderActive.at(-1)).toEqual({ id: slider.id, active: false });
    mounted.dispose();
  });

  test("a late radio joins and leaves the mounted projection without revising ordinary siblings", () => {
    const renderer = new RecordingRenderer();
    const root = new WidgetNode("column");
    const mounted = root.mount(renderer, "radios");
    const radio = new WidgetNode("radio").control({ group: "choice", checked: true });
    expect(renderer.checkProjections).toHaveLength(0);

    root.append(radio);
    expect(renderer.checkProjections.at(-1)?.values).toEqual([
      { id: radio.id, group: "choice", checked: true },
    ]);
    const revisions = renderer.checkProjections.length;
    root.append(new WidgetNode("text"));
    expect(renderer.checkProjections).toHaveLength(revisions);

    root.remove(radio);
    expect(renderer.checkProjections).toHaveLength(revisions + 1);
    expect(renderer.checkProjections.at(-1)?.values).toEqual([]);
    mounted.dispose();
  });

  test("a cross-root move retires the old radio membership before its parent reconciles", () => {
    const firstRenderer = new RecordingRenderer();
    const secondRenderer = new RecordingRenderer();
    const radio = new WidgetNode("radio").control({ group: "choice", checked: true });
    const first = new WidgetNode("column").append(radio);
    const second = new WidgetNode("column");
    const firstMount = first.mount(firstRenderer, "first");
    const secondMount = second.mount(secondRenderer, "second");
    const oldRevisions = firstRenderer.checkProjections.length;

    second.append(radio);
    expect(firstRenderer.checkProjections).toHaveLength(oldRevisions + 1);
    expect(firstRenderer.checkProjections.at(-1)?.values).toEqual([]);
    expect(secondRenderer.checkProjections.at(-1)?.values).toEqual([
      { id: radio.id, group: "choice", checked: true },
    ]);
    firstMount.dispose();
    secondMount.dispose();
  });

  test("a moved subtree keeps its checks in document order through later authored revisions", () => {
    const renderer = new RecordingRenderer();
    const first = new WidgetNode("checkbox");
    const second = new WidgetNode("radio").control({ group: "choice", checked: true });
    const third = new WidgetNode("checkbox");
    const branch = new WidgetNode("column").append(first).append(second);
    const root = new WidgetNode("column").append(branch).append(third);
    const mounted = root.mount(renderer, "checks");
    const ids = () => renderer.checkProjections.at(-1)?.values.map(({ id }) => id);
    expect(ids()).toEqual([first.id, second.id, third.id]);

    root.append(branch);
    expect(ids()).toEqual([third.id, first.id, second.id]);
    second.control({ checked: false });
    expect(ids()).toEqual([third.id, first.id, second.id]);
    root.remove(branch);
    expect(ids()).toEqual([third.id]);
    mounted.dispose();
  });

  test("a late check before retained radios preserves order and the last checked radio wins", () => {
    const renderer = new RecordingRenderer();
    const a = new WidgetNode("column");
    const b = new WidgetNode("column");
    const rb1 = new WidgetNode("radio").control({ group: "choice", checked: true });
    const rb2 = new WidgetNode("radio").control({ group: "choice", checked: true });
    b.append(rb1).append(rb2);
    const root = new WidgetNode("column").append(a).append(b);
    const mounted = root.mount(renderer, "checks");
    const late = new WidgetNode("checkbox");
    const ids = () => renderer.checkProjections.at(-1)?.values.map(({ id }) => id);

    a.append(late);
    expect(ids()).toEqual([late.id, rb1.id, rb2.id]);
    expect(rb1.state.control.checked).toBe(false);
    expect(rb2.state.control.checked).toBe(true);

    b.replaceChildren([rb2, rb1]);
    expect(ids()).toEqual([late.id, rb2.id, rb1.id]);
    // Make both radio values checked while detached, then re-admit them in
    // the new order. Their last document-order member must win.
    root.remove(b);
    rb1.control({ checked: true });
    rb2.control({ checked: true });
    root.append(b);
    expect(ids()).toEqual([late.id, rb2.id, rb1.id]);
    expect(rb2.state.control.checked).toBe(false);
    expect(rb1.state.control.checked).toBe(true);
    mounted.dispose();
  });

  test("incremental check and slider membership matches a full walk across random tree edits", () => {
    // beforeEach enables the kernel's DFS/index equality assertion. Exercise
    // both roots so a transfer must retire the old membership before admission.
    const first = new WidgetNode("column");
    const second = new WidgetNode("column");
    const buckets = [
      new WidgetNode("column"),
      new WidgetNode("column"),
      new WidgetNode("column"),
      new WidgetNode("column"),
    ];
    first.append(buckets[0]).append(buckets[1]);
    second.append(buckets[2]).append(buckets[3]);
    const firstMount = first.mount(new RecordingRenderer(), "first");
    const secondMount = second.mount(new RecordingRenderer(), "second");
    const branches: WidgetNode[] = [];
    const controls: WidgetNode[] = [];
    let seed = 0x19752020;
    const next = (limit: number): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % limit;
    };
    for (let step = 0; step < 300; step++) {
      const liveControls = controls.filter((node) => node.lifecycle !== "disposed");
      if (liveControls.length && next(4) === 0) {
        const control = liveControls[next(liveControls.length)];
        switch (next(4)) {
          case 0:
            control.parent?.remove(control);
            break;
          case 1:
          case 2:
            buckets[next(buckets.length)].append(control);
            break;
          default:
            control.dispose();
        }
      } else if (branches.length < 2 || next(5) === 0) {
        const branch = new WidgetNode("column");
        const radio = new WidgetNode("radio").control({ group: `g${String(next(3))}` });
        const checkbox = new WidgetNode("checkbox");
        const slider = new WidgetNode("slider");
        branch.append(radio).append(checkbox).append(slider);
        controls.push(radio, checkbox, slider);
        branches.push(branch);
        buckets[next(buckets.length)].append(branch);
      } else {
        const index = next(branches.length);
        const branch = branches[index];
        switch (next(4)) {
          case 0:
            branch.parent?.remove(branch);
            break;
          case 1:
          case 2:
            buckets[next(buckets.length)].append(branch);
            break;
          default:
            branch.dispose();
            branches.splice(index, 1);
        }
      }
      firstMount.flush();
      secondMount.flush();
    }
    firstMount.dispose();
    secondMount.dispose();
  });

  test("scroll dispatch flushes a replaced row before the renderer paints", () => {
    const renderer = new RecordingRenderer();
    const old = new WidgetNode("text");
    const fresh = new WidgetNode("text");
    const root = new WidgetNode("column").append(old);
    root.onScrollEvent(() => {
      root.replaceChildren([fresh]);
      old.dispose();
    });
    const mounted = root.mount(renderer, "scroll-root");
    renderer.batches.length = 0;
    renderer.emit({ type: "scroll", id: root.id, left: 0, top: 24, width: 200, height: 100 });
    expect(old.lifecycle).toBe("disposed");
    expect(renderer.batches.flat()).toContainEqual({
      type: "children",
      id: root.id,
      children: [expect.objectContaining({ id: fresh.id })],
    });
    renderer.batches.length = 0;
    renderer.emit({ type: "scroll", id: fresh.id, left: 0, top: 0, width: 200, height: 100 });
    expect(renderer.batches).toHaveLength(0);
    mounted.dispose();
  });

  test("node lookup follows subtree reparent, detach, and slot reattach", () => {
    const renderer = new RecordingRenderer();
    const root = new WidgetNode("row");
    const left = new WidgetNode("column");
    const right = new WidgetNode("column");
    const slot = new WidgetNode("column");
    const calls: string[] = [];
    const field = new WidgetNode("text-field").onInputEvent(() => {
      calls.push("field");
    });
    slot.append(field);
    left.append(slot);
    root.append(left).append(right);
    const mounted = root.mount(renderer, "desktop");
    const send = () => renderer.emit({ type: "input", id: field.id, value: "x" });

    send();
    right.append(slot);
    send();
    right.remove(slot);
    expect(send()).toEqual({ type: "ignored" });
    left.append(slot);
    send();
    expect(calls).toEqual(["field", "field", "field"]);
    mounted.dispose();
  });

  test("node lookup transfers a subtree between mounted roots", () => {
    const firstRenderer = new RecordingRenderer();
    const secondRenderer = new RecordingRenderer();
    const first = new WidgetNode("column");
    const second = new WidgetNode("column");
    const calls: string[] = [];
    const branch = new WidgetNode("column");
    const field = new WidgetNode("text-field").onInputEvent(() => {
      calls.push("field");
    });
    branch.append(field);
    first.append(branch);
    const firstMount = first.mount(firstRenderer, "first");
    const secondMount = second.mount(secondRenderer, "second");
    const send = (renderer: RecordingRenderer) =>
      renderer.emit({ type: "input", id: field.id, value: "x" });

    send(firstRenderer);
    second.append(branch);
    expect(send(firstRenderer)).toEqual({ type: "ignored" });
    send(secondRenderer);
    first.append(branch);
    expect(send(secondRenderer)).toEqual({ type: "ignored" });
    send(firstRenderer);
    expect(calls).toEqual(["field", "field", "field"]);
    firstMount.dispose();
    secondMount.dispose();
  });

  test("node lookup drops a subtree disposed during dispatch", () => {
    const renderer = new RecordingRenderer();
    const root = new WidgetNode("column");
    const calls: string[] = [];
    const victim = new WidgetNode("column");
    const nested = new WidgetNode("text-field").onInputEvent(() => {
      calls.push("stale");
    });
    victim.append(nested);
    const trigger = new WidgetNode("text-field").onInputEvent(() => {
      victim.dispose();
    });
    root.append(trigger).append(victim).mount(renderer, "desktop");

    renderer.emit({ type: "input", id: trigger.id, value: "remove" });
    expect(renderer.emit({ type: "input", id: nested.id, value: "late" })).toEqual({
      type: "ignored",
    });
    expect(calls).toEqual([]);
  });

  test("node lookup keeps a descendant rescued by disposal cleanup", () => {
    const renderer = new RecordingRenderer();
    const root = new WidgetNode("column");
    const victim = new WidgetNode("column");
    const calls: string[] = [];
    const survivor = new WidgetNode("text-field").onInputEvent(() => {
      calls.push("survived");
    });
    const departing = new WidgetNode("column").own(() => root.append(survivor));
    victim.append(departing).append(survivor);
    root.append(victim).mount(renderer, "desktop");

    victim.dispose();
    expect(survivor.parent).toBe(root);
    expect(survivor.lifecycle).toBe("mounted");
    renderer.emit({ type: "input", id: survivor.id, value: "still here" });
    expect(calls).toEqual(["survived"]);
  });

  test("node lookup drops a disposed node moved to another root by cleanup", () => {
    const firstRenderer = new RecordingRenderer();
    const secondRenderer = new RecordingRenderer();
    const first = new WidgetNode("column");
    const second = new WidgetNode("column");
    const victim = new WidgetNode("text-field").own(() => second.append(victim));
    first.append(victim);
    const firstMount = first.mount(firstRenderer, "first");
    const secondMount = second.mount(secondRenderer, "second");

    victim.dispose();
    expect(secondRenderer.emit({ type: "input", id: victim.id, value: "late" })).toEqual({
      type: "ignored",
    });
    expect(second.childNodes).not.toContain(victim);
    secondMount.dispose();
    firstMount.dispose();
  });

  test("node lookup follows keyed each reorder and removal", () => {
    const renderer = new RecordingRenderer();
    const root = new WidgetNode("column");
    const keyed = new KeyedChildren<string, string>();
    const calls: string[] = [];
    const make = (key: string) => ({
      node: new WidgetNode("text-field").onInputEvent(() => {
        calls.push(key);
      }),
    });
    const rows = (keys: string[]) => keyed.reconcile(keys, (key) => key, make);
    const [a, b] = rows(["a", "b"]);
    root.replaceChildren([a, b]);
    const mounted = root.mount(renderer, "desktop");

    root.replaceChildren(rows(["b", "a"]));
    renderer.emit({ type: "input", id: a.id, value: "a" });
    renderer.emit({ type: "input", id: b.id, value: "b" });
    root.replaceChildren(rows(["b"]));
    expect(renderer.emit({ type: "input", id: a.id, value: "late" })).toEqual({
      type: "ignored",
    });
    expect(calls).toEqual(["a", "b"]);
    mounted.dispose();
  });

  test("drops child patches for a subtree removed before flush", () => {
    const renderer = new RecordingRenderer();
    const root = new WidgetNode("column");
    const parent = new WidgetNode("column");
    const child = new WidgetNode("text");
    root.append(parent.append(child));
    const mounted = root.mount(renderer, "window");
    renderer.batches.length = 0;

    parent.append(new WidgetNode("text"));
    root.remove(parent);
    mounted.flush();

    expect(renderer.batches).toHaveLength(1);
    expect(renderer.batches[0]).toEqual([{ type: "children", id: root.id, children: [] }]);
    mounted.dispose();
  });

  test("a children patch realizes the children as they are at flush, not when it was queued", () => {
    // A renderer re-applies every child's state from a children snapshot, so a
    // snapshot taken before a later state write would undo that write when a
    // child's earlier-queued state patch is applied first (Tree rows written
    // from an app effect showed the previous selection).
    const renderer = new RecordingRenderer();
    const parent = new WidgetNode("column");
    const child = new WidgetNode("row");
    parent.append(child).mount(renderer, "window");
    renderer.batches.length = 0;
    child.semantics({ label: "row" });
    parent.replaceChildren([child]);
    child.semantics({ selected: true });
    parent.flush();
    const realized = new Map<WidgetId, boolean | undefined>();
    const realize = (snapshot: RenderSnapshot): void => {
      realized.set(snapshot.id, snapshot.state.semantics.selected);
      for (const next of snapshot.children) realize(next);
    };
    for (const batch of renderer.batches)
      for (const patch of batch) {
        if (patch.type === "semantics" && "selected" in patch.changes)
          realized.set(patch.id, patch.changes.selected);
        if (patch.type === "children") for (const next of patch.children) realize(next);
      }
    expect(realized.get(child.id)).toBe(true);
  });

  test("Grid auto-fill admission is atomic before detached or mounted layout mutation", () => {
    const root = new WidgetNode("column").layout({
      mode: "grid",
      autoColumnsMin: 80,
    });
    const accepted = root.snapshot();
    for (const field of ["autoColumnsMin", "autoFillColumnWidth"] as const)
      for (const value of [0, -1, NaN, Infinity, -Infinity]) {
        expect(() => root.layout({ [field]: value })).toThrow(
          `${field} must be finite and greater than zero`,
        );
        expect(root.snapshot()).toEqual(accepted);
      }

    const renderer = new RecordingRenderer();
    const mounted = root.mount(renderer, "grid");
    renderer.batches.length = 0;
    root.layout({ gap: 7 });
    for (const field of ["autoColumnsMin", "autoFillColumnWidth"] as const)
      for (const value of [0, -1, NaN, Infinity, -Infinity]) {
        expect(() => root.layout({ [field]: value })).toThrow(
          `${field} must be finite and greater than zero`,
        );
        expect(root.state.layout).toEqual({ ...accepted.state.layout, gap: 7 });
        expect(renderer.batches).toEqual([]);
      }
    mounted.flush();
    expect(renderer.batches).toEqual([[{ type: "layout", id: root.id, changes: { gap: 7 } }]]);

    root.layout({ autoColumnsMin: undefined, autoFillColumnWidth: 60 });
    mounted.flush();
    expect(root.state.layout.autoColumnsMin).toBeUndefined();
    expect(root.state.layout.autoFillColumnWidth).toBe(60);
    expect(renderer.batches.at(-1)).toEqual([
      {
        type: "layout",
        id: root.id,
        changes: { autoColumnsMin: undefined, autoFillColumnWidth: 60 },
      },
    ]);
    mounted.dispose();
  });

  test("Grid fluent column modes clear, switch, retain, and recover after rejection", () => {
    const root = new Box().flow("grid").gridAutoColumns(80);
    expect(widgetKernel(root).state.layout).toMatchObject({ autoColumnsMin: 80 });

    expect(() => root.gridAutoFill(0)).toThrow(
      "autoFillColumnWidth must be finite and greater than zero",
    );
    expect(widgetKernel(root).state.layout).toMatchObject({ autoColumnsMin: 80 });

    root.gap(3);
    expect(widgetKernel(root).state.layout).toMatchObject({ autoColumnsMin: 80, gap: 3 });
    root.gridAutoFill(60);
    expect(widgetKernel(root).state.layout.autoColumnsMin).toBeUndefined();
    expect(widgetKernel(root).state.layout.autoFillColumnWidth).toBe(60);
    root.gridCols(2);
    expect(widgetKernel(root).state.layout.columns).toBe(2);
    expect(widgetKernel(root).state.layout.columnTracks).toBeUndefined();
    expect(widgetKernel(root).state.layout.autoColumnsMin).toBeUndefined();
    expect(widgetKernel(root).state.layout.autoFillColumnWidth).toBeUndefined();
    root.gridTracks([px(25), px(35)]);
    expect(widgetKernel(root).state.layout.columns).toBeUndefined();
    expect(widgetKernel(root).state.layout.columnTracks).toEqual([px(25), px(35)]);
    expect(widgetKernel(root).state.layout.autoColumnsMin).toBeUndefined();
    expect(widgetKernel(root).state.layout.autoFillColumnWidth).toBeUndefined();
    root.gridAutoColumns(45);
    expect(widgetKernel(root).state.layout.columns).toBeUndefined();
    expect(widgetKernel(root).state.layout.columnTracks).toBeUndefined();
    expect(widgetKernel(root).state.layout.autoColumnsMin).toBe(45);
    expect(widgetKernel(root).state.layout.autoFillColumnWidth).toBeUndefined();
    root.dispose();
  });

  test("explicit direct group scope shares focus routing across mounted roots", () => {
    const scope = createSemanticGroupScope();
    const calls: string[] = [];
    const first = new WidgetNode("button").onKeyEvent(() => {
      calls.push("first");
    });
    const second = new WidgetNode("button").onKeyEvent(() => {
      calls.push("second");
    });
    const firstRenderer = new RecordingRenderer();
    const secondRenderer = new RecordingRenderer();
    const firstMount = first.mount(firstRenderer, "first", undefined, {
      semanticGroupScope: scope,
    });
    const secondMount = second.mount(secondRenderer, "second", undefined, {
      semanticGroupScope: scope,
    });
    firstRenderer.mounts[0].inputs.observeFocus({ id: first.id, focused: true });
    secondRenderer.mounts[0].inputs.key({
      kind: "down",
      key: "x",
      code: "KeyX",
      keyCode: 88,
      location: 0,
      repeat: false,
      shift: false,
      alt: false,
      ctrl: false,
      meta: false,
      inText: false,
      composing: false,
      preventDefault() {},
      consume() {},
    });
    secondRenderer.mounts[0].inputs.observeFocus({ id: second.id, focused: true });
    firstRenderer.mounts[0].inputs.key({
      kind: "down",
      key: "y",
      code: "KeyY",
      keyCode: 89,
      location: 0,
      repeat: false,
      shift: false,
      alt: false,
      ctrl: false,
      meta: false,
      inText: false,
      composing: false,
      preventDefault() {},
      consume() {},
    });
    expect(calls).toEqual(["first", "second"]);
    secondMount.dispose();
    firstMount.dispose();
  });

  test("direct roots in one environment share its focus route", () => {
    const { environment, renderer } = recordingEnvironment();
    const scope = createSemanticGroupScope();
    const calls: string[] = [];
    const first = new WidgetNode("button").onKeyEvent(() => {
      calls.push("first");
    });
    const second = new WidgetNode("button").onKeyEvent(() => {
      calls.push("second");
    });
    environment.mount(first, { semanticGroupScope: scope });
    environment.mount(second, { semanticGroupScope: scope });

    renderer.mounts[0].inputs.observeFocus({ id: first.id, focused: true });
    renderer.mounts[1].inputs.key({
      kind: "down",
      key: "x",
      code: "KeyX",
      keyCode: 88,
      location: 0,
      repeat: false,
      shift: false,
      alt: false,
      ctrl: false,
      meta: false,
      inText: false,
      composing: false,
      preventDefault() {},
      consume() {},
    });

    expect(calls).toEqual(["first"]);
    environment.dispose();
  });

  test("one group scope cannot mix headless and environment routing domains", () => {
    const scope = createSemanticGroupScope();
    const headless = new WidgetNode("button").mount(
      new RecordingRenderer(),
      "headless",
      undefined,
      { semanticGroupScope: scope },
    );
    const { environment } = recordingEnvironment();
    expect(() =>
      environment.mount(new WidgetNode("button"), { semanticGroupScope: scope }),
    ).toThrow("another input-routing domain");
    headless.dispose();
    environment.dispose();
  });

  test("mounted shared-scope radios normalize before mount returns", () => {
    const scope = createSemanticGroupScope();
    const first = new WidgetNode("radio")
      .control({ checked: true, group: "choice" })
      .semantics({ checked: true });
    const second = new WidgetNode("radio")
      .control({ checked: true, group: "choice" })
      .semantics({ checked: true });
    const firstMount = first.mount(new RecordingRenderer(), "first", undefined, {
      semanticGroupScope: scope,
    });
    const secondMount = second.mount(new RecordingRenderer(), "second", undefined, {
      semanticGroupScope: scope,
    });

    expect(first.state.control.checked).toBe(false);
    expect(first.state.semantics.checked).toBe(false);
    expect(second.state.control.checked).toBe(true);
    expect(second.state.semantics.checked).toBe(true);
    secondMount.dispose();
    firstMount.dispose();
  });

  test("authored checked and group writes use the mounted check transaction", () => {
    const first = new WidgetNode("radio")
      .control({ checked: true, group: "choice" })
      .semantics({ checked: true });
    const second = new WidgetNode("radio")
      .control({ checked: false, group: "choice" })
      .semantics({ checked: false });
    const mounted = new WidgetNode("column")
      .append(first)
      .append(second)
      .mount(new RecordingRenderer(), "checks");

    second.control({ checked: true }).semantics({ checked: true });
    expect(first.state.control.checked).toBe(false);
    expect(second.state.control.checked).toBe(true);
    second.control({ group: undefined });
    first.control({ checked: true }).semantics({ checked: true });
    expect(first.state.control.checked).toBe(true);
    expect(second.state.control.checked).toBe(true);
    expect(second.state.control.group).toBeUndefined();
    mounted.dispose();
  });

  test("shared checkbox pointer activation publishes press before one coherent change", () => {
    const observations: string[] = [];
    const checkbox: WidgetNode = new WidgetNode("checkbox")
      .control({ checked: false, enabled: true })
      .semantics({ checked: false })
      .onPressEvent(() => {
        observations.push(`press:${String(checkbox.state.control.checked)}`);
      })
      .onChangeEvent((event) => {
        observations.push(`change:${String(event.checked)}`);
      });
    const renderer = new RecordingRenderer();
    const mounted = checkbox.mount(renderer, "check");
    const inputs = renderer.mounts[0].inputs;
    const operation = inputs.beginCheckOperation(checkbox.id, "pointer");
    const sample = {
      pointerId: 1,
      pointerType: "mouse" as const,
      button: 0,
      buttons: 1,
      clientX: 2,
      clientY: 3,
      pressure: 0.5,
      width: 1,
      height: 1,
      tiltX: 0,
      tiltY: 0,
      twist: 0,
      primary: true,
      bounds: { left: 0, top: 0, right: 8, bottom: 8, width: 8, height: 8 },
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    };
    inputs.check({
      type: "check-pointer",
      id: checkbox.id,
      operation,
      phase: "down",
      inside: true,
      sample,
    });
    const result = inputs.check({
      type: "check-pointer",
      id: checkbox.id,
      operation,
      phase: "up",
      inside: true,
      sample: { ...sample, buttons: 0, pressure: 0 },
    });

    expect(result).toMatchObject({ handled: true, nativeDefault: "suppress" });
    expect(observations).toEqual(["press:false", "change:true"]);
    expect(checkbox.state.semantics.checked).toBe(true);
    expect(renderer.projectedCheckPressed).toEqual([
      { id: checkbox.id, pressed: true },
      { id: checkbox.id, pressed: false },
    ]);
    mounted.dispose();
  });

  test("a throwing check press retires its operation before the next activation", () => {
    let throws = true;
    let changes = 0;
    const checkbox = new WidgetNode("checkbox")
      .control({ checked: false })
      .onPressEvent(() => {
        if (throws) throw new Error("press failed");
      })
      .onChangeEvent(() => {
        changes++;
      });
    const renderer = new RecordingRenderer();
    const mounted = checkbox.mount(renderer, "check");
    expect(() => checkbox.activate()).toThrow("press failed");
    expect(checkbox.state.control.checked).toBe(false);
    throws = false;
    checkbox.activate();
    expect(checkbox.state.control.checked).toBe(true);
    expect(changes).toBe(1);
    mounted.dispose();
  });

  test("check pointer and press responses compose without losing either disposition", () => {
    let pointerResponse: WidgetEventResponse = { type: "stop-propagation" };
    let pressResponse: WidgetEventResponse = { type: "prevent-default" };
    const checkbox = new WidgetNode("checkbox")
      .control({ checked: false, enabled: true })
      .onPointerEvent((event) => (event.phase === "up" ? pointerResponse : undefined))
      .onPressEvent(() => pressResponse);
    const renderer = new RecordingRenderer();
    const mounted = checkbox.mount(renderer, "check");
    const inputs = renderer.mounts[0].inputs;
    const sample = {
      pointerId: 1,
      pointerType: "mouse" as const,
      button: 0,
      buttons: 0,
      clientX: 1,
      clientY: 1,
      pressure: 0,
      width: 1,
      height: 1,
      tiltX: 0,
      tiltY: 0,
      twist: 0,
      primary: true,
      bounds: { left: 0, top: 0, right: 2, bottom: 2, width: 2, height: 2 },
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    };
    const activate = () => {
      const operation = inputs.beginCheckOperation(checkbox.id, "pointer");
      inputs.check({
        type: "check-pointer",
        id: checkbox.id,
        operation,
        phase: "down",
        inside: true,
        sample,
      });
      return inputs.check({
        type: "check-pointer",
        id: checkbox.id,
        operation,
        phase: "up",
        inside: true,
        sample,
      });
    };
    expect(activate().response).toEqual({ type: "consume" });
    pointerResponse = { type: "prevent-default" };
    pressResponse = { type: "stop-propagation" };
    expect(activate().response).toEqual({ type: "consume" });
    mounted.dispose();
  });

  test("focus loss retires a held check Space before focus returns", () => {
    let changes = 0;
    const checkbox = new WidgetNode("checkbox")
      .control({ checked: false, enabled: true })
      .onChangeEvent(() => changes++);
    const renderer = new RecordingRenderer();
    const mounted = checkbox.mount(renderer, "check");
    const inputs = renderer.mounts[0].inputs;
    inputs.observeFocus({ id: checkbox.id, focused: true });
    const key = (kind: "down" | "up") =>
      inputs.key({
        kind,
        key: " ",
        code: "Space",
        keyCode: 32,
        location: 0,
        repeat: false,
        shift: false,
        alt: false,
        ctrl: false,
        meta: false,
        inText: false,
        composing: false,
        preventDefault() {},
        consume() {},
      });
    key("down");
    inputs.observeFocus({ id: checkbox.id, focused: false });
    inputs.observeFocus({ id: checkbox.id, focused: true });
    key("up");
    expect(changes).toBe(0);
    expect(renderer.projectedCheckPressed.at(-1)).toEqual({ id: checkbox.id, pressed: false });
    mounted.dispose();
  });

  test("native check settlement returns the public change response", () => {
    const renderer = new RecordingRenderer({
      keyboardDelivery: "direct",
      tabExecutor: "shared",
      buttonExecutor: { pointer: "shared", key: "shared", programmatic: "shared" },
      checkExecutor: {
        checkbox: { pointer: "native-peer", key: "native-peer", programmatic: "native-peer" },
        radio: {
          pointer: "native-peer",
          key: "native-peer",
          programmatic: "native-peer",
          arrows: "shared",
        },
      },
      sliderExecutor: { pointer: "shared", key: "shared" },
      editingExecutor: "shared",
      scrollExecutor: { wheel: "shared", key: "shared", reveal: "shared" },
    });
    const checkbox = new WidgetNode("checkbox")
      .control({ checked: false, enabled: true })
      .onPressEvent(() => ({ type: "stop-propagation" }))
      .onChangeEvent(() => ({ type: "prevent-default" }));
    const mounted = checkbox.mount(renderer, "native-check");
    const inputs = renderer.mounts[0].inputs;
    const operation = inputs.beginCheckOperation(checkbox.id, "assistive");
    const provisional = inputs.check({
      type: "check-native-provisional",
      id: checkbox.id,
      operation,
      cause: "assistive",
      sample: {
        button: 0,
        clientX: 0,
        clientY: 0,
        clickCount: 1,
        bounds: { left: 0, top: 0, right: 1, bottom: 1, width: 1, height: 1 },
        modifiers: { shift: false, alt: false, ctrl: false, meta: false },
      },
      observed: [{ id: checkbox.id, checked: true }],
    });
    expect(provisional.response).toEqual({ type: "stop-propagation" });
    const settlement = inputs.check({
      type: "check-native-settlement",
      id: checkbox.id,
      operation,
      observed: [{ id: checkbox.id, checked: true }],
      notification: "change",
    });
    expect(settlement).toMatchObject({
      response: { type: "prevent-default" },
      nativeDefault: "suppress",
    });
    expect(checkbox.state.control.checked).toBe(true);
    mounted.dispose();
  });

  test("construction is renderer-free and mount realizes one complete semantic tree", () => {
    const renderer = new RecordingRenderer();
    const root = new WidgetNode("column").layout({ gap: 8 });
    root.append(new WidgetNode("text").content({ text: "Hello" }));

    expect(renderer.mounts).toHaveLength(0);
    const mounted = root.mount(renderer, "desktop");

    expect(renderer.mounts).toHaveLength(1);
    expect(renderer.mounts[0]).toMatchObject({
      target: "desktop",
      root: {
        id: 1,
        kind: "column",
        state: { layout: { gap: 8 } },
        children: [{ id: 2, kind: "text", state: { content: { text: "Hello" } } }],
      },
    });
    mounted.unmount();
  });

  test("renderers without admission do not add an insertion snapshot traversal", () => {
    class SnapshotCountingNode extends WidgetNode {
      snapshots = 0;
      override snapshot(): RenderSnapshot {
        this.snapshots++;
        return super.snapshot();
      }
    }
    const renderer = new RecordingRenderer();
    const root = new WidgetNode("column");
    const mounted = root.mount(renderer, "desktop");
    const child = new SnapshotCountingNode("row").append(new WidgetNode("text"));

    root.append(child);

    mounted.flush();
    expect(child.snapshots).toBe(1);
    mounted.dispose();
  });

  test("initial renderer admission precedes mount ownership and remains retryable", () => {
    const rejectedHost = recordingEnvironment();
    const acceptedHost = recordingEnvironment();
    const scope = createSemanticGroupScope();
    const renderer = new DomainAdmissionRecordingRenderer();
    const editor = new WidgetNode("code-editor");
    try {
      expect(() =>
        editor.mount(renderer, "rejected", rejectedHost.environment, {
          semanticGroupScope: scope,
        }),
      ).toThrow(SkiaCapabilityAdmissionError);
      expect(renderer.mounts).toEqual([]);
      expect(editor.lifecycle).toBe("detached");
      expect(editor.environment).toBeNull();

      const retryRenderer = new RecordingRenderer();
      const mounted = editor.mount(retryRenderer, "accepted", acceptedHost.environment, {
        semanticGroupScope: scope,
      });
      expect(editor.lifecycle).toBe("mounted");
      expect(editor.environment).toBe(acceptedHost.environment);
      mounted.dispose();
    } finally {
      rejectedHost.environment.dispose();
      acceptedHost.environment.dispose();
    }
  });

  test("cross-root rejection occurs before focused input cancellation or parent mutation", () => {
    const sourceRenderer = new RecordingRenderer();
    const destinationRenderer = new DomainAdmissionRecordingRenderer();
    const focus: boolean[] = [];
    const editor = new WidgetNode("code-editor").onFocusEvent((event) => {
      focus.push(event.focused);
    });
    const source = new WidgetNode("column").append(editor);
    const destination = new WidgetNode("column");
    const sourceMount = source.mount(sourceRenderer, "source");
    const destinationMount = destination.mount(destinationRenderer, "destination");
    sourceRenderer.mounts[0].inputs.observeFocus({ id: editor.id, focused: true });
    sourceRenderer.batches.length = 0;
    destinationRenderer.batches.length = 0;

    expect(() => destination.append(editor)).toThrow(SkiaCapabilityAdmissionError);

    expect(focus).toEqual([true]);
    expect(editor.parent).toBe(source);
    expect(editor.lifecycle).toBe("mounted");
    expect(source.childNodes).toEqual([editor]);
    expect(destination.childNodes).toEqual([]);
    expect(sourceRenderer.batches).toEqual([]);
    expect(destinationRenderer.batches).toEqual([]);
    destinationMount.dispose();
    sourceMount.dispose();
  });

  test("post-cancel admission preserves callback subtree changes but rejects transfer", () => {
    const sourceRenderer = new RecordingRenderer();
    const destinationRenderer = new DomainAdmissionRecordingRenderer();
    const inserted = new WidgetNode("media-player");
    const focus: boolean[] = [];
    const incoming = new WidgetNode("button").onFocusEvent((event) => {
      focus.push(event.focused);
      if (!event.focused && inserted.parent === null) incoming.append(inserted);
    });
    const source = new WidgetNode("column").append(incoming);
    const destination = new WidgetNode("column");
    const sourceMount = source.mount(sourceRenderer, "source");
    const destinationMount = destination.mount(destinationRenderer, "destination");
    sourceRenderer.mounts[0].inputs.observeFocus({ id: incoming.id, focused: true });
    sourceRenderer.batches.length = 0;
    destinationRenderer.batches.length = 0;

    expect(() => destination.append(incoming)).toThrow(SkiaCapabilityAdmissionError);

    expect(focus).toEqual([true, false]);
    expect(incoming.parent).toBe(source);
    expect(incoming.childNodes).toEqual([inserted]);
    expect(inserted.parent).toBe(incoming);
    expect(destination.childNodes).toEqual([]);
    sourceMount.flush();
    expect(sourceRenderer.batches.flat()).not.toContainEqual(
      expect.objectContaining({ type: "release", id: incoming.id }),
    );
    expect(destinationRenderer.batches).toEqual([]);
    destinationMount.dispose();
    sourceMount.dispose();
  });

  test("post-cancel destination reparent preserves callback intent and abandons stale transfer", () => {
    const sourceRenderer = new RecordingRenderer();
    const firstDestinationRenderer = new DomainAdmissionRecordingRenderer();
    const secondDestinationRenderer = new RecordingRenderer();
    const destination = new WidgetNode("column");
    const firstDestinationRoot = new WidgetNode("column").append(destination);
    const secondDestinationRoot = new WidgetNode("column");
    const incoming = new WidgetNode("button").onFocusEvent((event) => {
      if (!event.focused) secondDestinationRoot.append(destination);
    });
    const source = new WidgetNode("column").append(incoming);
    const sourceMount = source.mount(sourceRenderer, "source");
    const firstDestinationMount = firstDestinationRoot.mount(
      firstDestinationRenderer,
      "first-destination",
    );
    const secondDestinationMount = secondDestinationRoot.mount(
      secondDestinationRenderer,
      "second-destination",
    );
    sourceRenderer.mounts[0].inputs.observeFocus({ id: incoming.id, focused: true });
    sourceRenderer.batches.length = 0;

    expect(() => destination.append(incoming)).not.toThrow();

    expect(destination.parent).toBe(secondDestinationRoot);
    expect(firstDestinationRoot.childNodes).toEqual([]);
    expect(secondDestinationRoot.childNodes).toEqual([destination]);
    expect(destination.childNodes).toEqual([]);
    expect(incoming.parent).toBe(source);
    expect(source.childNodes).toEqual([incoming]);
    sourceMount.flush();
    expect(sourceRenderer.batches.flat()).not.toContainEqual(
      expect.objectContaining({ type: "release", id: incoming.id }),
    );
    secondDestinationMount.dispose();
    firstDestinationMount.dispose();
    sourceMount.dispose();
  });

  test("replaceChildren preflights every incoming subtree before removing old children", () => {
    const renderer = new DomainAdmissionRecordingRenderer();
    const first = new WidgetNode("text");
    const second = new WidgetNode("button");
    const root = new WidgetNode("column").append(first).append(second);
    const mounted = root.mount(renderer, "destination");
    renderer.batches.length = 0;
    const supported = new WidgetNode("row");
    const unsupported = new WidgetNode("media-player");

    expect(() => root.replaceChildren([supported, unsupported])).toThrow(
      SkiaCapabilityAdmissionError,
    );

    expect(root.childNodes).toEqual([first, second]);
    expect(first.lifecycle).toBe("mounted");
    expect(second.lifecycle).toBe("mounted");
    expect(supported.parent).toBeNull();
    expect(unsupported.parent).toBeNull();
    expect(renderer.batches).toEqual([]);
    mounted.dispose();
  });

  test("replaceChildren preflights new children together without per-child retries", () => {
    const renderer = new DomainAdmissionRecordingRenderer();
    const kept = new WidgetNode("text");
    const parent = new WidgetNode("column").append(kept);
    const mounted = parent.mount(renderer, "destination");
    const first = new WidgetNode("row");
    const second = new WidgetNode("button");

    parent.replaceChildren([first, kept, second]);

    expect(
      renderer.admissions.filter((ids) => ids.includes(first.id) || ids.includes(second.id)),
    ).toEqual([[first.id, second.id]]);
    expect(parent.childNodes).toEqual([first, kept, second]);
    expect(first.lifecycle).toBe("mounted");
    expect(second.lifecycle).toBe("mounted");
    mounted.dispose();
  });

  test("replaceChildren re-admits incoming state changed by a removed child's focus callback", () => {
    const renderer = new DomainAdmissionRecordingRenderer();
    const incoming = new WidgetNode("button");
    const old = new WidgetNode("button").onFocusEvent((event) => {
      if (!event.focused) incoming.append(new WidgetNode("media-player"));
    });
    const parent = new WidgetNode("column").append(old);
    const mounted = parent.mount(renderer, "destination");
    renderer.mounts[0].inputs.observeFocus({ id: old.id, focused: true });

    expect(() => parent.replaceChildren([incoming])).toThrow(SkiaCapabilityAdmissionError);
    expect(incoming.parent).toBeNull();
    expect(parent.childNodes).toEqual([]);
    mounted.dispose();
  });

  test("coalesces typed state by area and flushes before commands", () => {
    const renderer = new RecordingRenderer();
    const field = new WidgetNode("text-field");
    const mounted = field.mount(renderer, "desktop");

    field.control({ value: "a" });
    field.control({ value: "ab", placeholder: "Draft" });
    field.semantics({ label: "Task title" });
    mounted.command({ type: "focus", id: field.id });

    expect(renderer.batches).toEqual([
      [
        {
          type: "control",
          id: field.id,
          changes: { value: "ab", placeholder: "Draft" },
        },
        { type: "semantics", id: field.id, changes: { label: "Task title" } },
      ],
    ]);
    expect(renderer.commands).toEqual([{ type: "focus", id: field.id }]);
  });

  test("drains patches queued reentrantly by renderer apply before a command", () => {
    const field = new WidgetNode("text-field");
    class ReentrantRenderer extends RecordingRenderer {
      queued = false;
      override apply(tree: (typeof this.mounts)[number], patches: readonly RenderPatch[]): void {
        super.apply(tree, patches);
        if (!this.queued) {
          this.queued = true;
          field.semantics({ label: "Applied reentrantly" });
        }
      }
    }
    const renderer = new ReentrantRenderer();
    const mounted = field.mount(renderer, "desktop");

    field.control({ value: "ready" });
    mounted.command({ type: "focus", id: field.id });

    expect(renderer.batches).toEqual([
      [{ type: "control", id: field.id, changes: { value: "ready" } }],
      [{ type: "semantics", id: field.id, changes: { label: "Applied reentrantly" } }],
    ]);
    expect(renderer.commands).toEqual([{ type: "focus", id: field.id }]);
    mounted.dispose();
  });

  test("a reentrant flush returns to the outer drain without duplicating a batch", () => {
    const field = new WidgetNode("text");
    let mounted: ReturnType<typeof field.mount>;
    class ReentrantFlushRenderer extends RecordingRenderer {
      nested = false;
      override apply(tree: (typeof this.mounts)[number], patches: readonly RenderPatch[]): void {
        super.apply(tree, patches);
        if (!this.nested) {
          this.nested = true;
          field.paint({ opacity: 0.5 });
          mounted.flush();
        }
      }
    }
    const renderer = new ReentrantFlushRenderer();
    mounted = field.mount(renderer, "desktop");
    field.content({ text: "ready" });

    mounted.flush();

    expect(renderer.batches).toEqual([
      [{ type: "content", id: field.id, changes: { text: "ready" } }],
      [{ type: "paint", id: field.id, changes: { opacity: 0.5 } }],
    ]);
    mounted.dispose();
  });

  test("bounds runaway reentrant renderer updates without an automatic retry", async () => {
    const field = new WidgetNode("text");
    class RunawayRenderer extends RecordingRenderer {
      runaway = true;
      generation = 0;
      override apply(tree: (typeof this.mounts)[number], patches: readonly RenderPatch[]): void {
        super.apply(tree, patches);
        if (this.runaway) field.content({ text: String(++this.generation) });
      }
    }
    const renderer = new RunawayRenderer();
    const mounted = field.mount(renderer, "desktop");
    field.content({ text: "start" });

    expect(() => {
      mounted.flush();
    }).toThrow("exceeded 100 reentrant patch generations");
    expect(renderer.batches).toHaveLength(100);
    await Promise.resolve();
    await Promise.resolve();
    expect(renderer.batches).toHaveLength(100);

    renderer.runaway = false;
    mounted.flush();
    expect(renderer.batches).toHaveLength(101);
    mounted.dispose();
  });

  test("stops draining when renderer apply unmounts the tree", () => {
    const field = new WidgetNode("text");
    let mounted: ReturnType<typeof field.mount>;
    class UnmountingRenderer extends RecordingRenderer {
      override apply(tree: (typeof this.mounts)[number], patches: readonly RenderPatch[]): void {
        super.apply(tree, patches);
        field.paint({ opacity: 0.5 });
        mounted.unmount();
      }
    }
    const renderer = new UnmountingRenderer();
    mounted = field.mount(renderer, "desktop");
    field.content({ text: "last" });

    mounted.flush();

    expect(renderer.batches).toEqual([
      [{ type: "content", id: field.id, changes: { text: "last" } }],
    ]);
    expect(renderer.unmounts).toHaveLength(1);
    expect(field.lifecycle).toBe("detached");
  });

  test("an outer unmount tears down once when apply initiates a nested unmount", () => {
    const field = new WidgetNode("text");
    let mounted: ReturnType<typeof field.mount>;
    class NestedUnmountRenderer extends RecordingRenderer {
      override apply(tree: (typeof this.mounts)[number], patches: readonly RenderPatch[]): void {
        super.apply(tree, patches);
        mounted.unmount();
      }
    }
    const renderer = new NestedUnmountRenderer();
    mounted = field.mount(renderer, "desktop");
    field.content({ text: "close" });

    mounted.unmount();

    expect(renderer.batches).toHaveLength(1);
    expect(renderer.unmounts).toHaveLength(1);
    expect(field.lifecycle).toBe("detached");
  });

  test("does not issue a command after its flush unmounts the renderer tree", () => {
    const field = new WidgetNode("text");
    let mounted: ReturnType<typeof field.mount>;
    class CommandUnmountRenderer extends RecordingRenderer {
      override apply(tree: (typeof this.mounts)[number], patches: readonly RenderPatch[]): void {
        super.apply(tree, patches);
        mounted.unmount();
      }
    }
    const renderer = new CommandUnmountRenderer();
    mounted = field.mount(renderer, "desktop");
    field.content({ text: "close" });

    expect(() => mounted.command({ type: "focus", id: field.id })).toThrow(
      "unmounted while flushing a command",
    );
    expect(renderer.commands).toEqual([]);
    expect(renderer.unmounts).toHaveLength(1);
  });

  test("rejects readiness when its flush unmounts the renderer tree", async () => {
    const field = new WidgetNode("text");
    let mounted: ReturnType<typeof field.mount>;
    class ReadinessUnmountRenderer extends RecordingRenderer {
      readinessCalls = 0;
      override apply(tree: (typeof this.mounts)[number], patches: readonly RenderPatch[]): void {
        super.apply(tree, patches);
        mounted.unmount();
      }
      override whenReady(): Promise<void> {
        this.readinessCalls++;
        return Promise.resolve();
      }
    }
    const renderer = new ReadinessUnmountRenderer();
    mounted = field.mount(renderer, "desktop");
    field.content({ text: "close" });

    expect(field.whenReady()).rejects.toThrow("unmounted while flushing readiness");
    await Promise.resolve();
    expect(renderer.readinessCalls).toBe(0);
    expect(renderer.unmounts).toHaveLength(1);
  });

  test("does not replay a failed apply batch and preserves separately queued reentrant work", () => {
    const field = new WidgetNode("text");
    class ThrowingRenderer extends RecordingRenderer {
      fail = true;
      override apply(tree: (typeof this.mounts)[number], patches: readonly RenderPatch[]): void {
        super.apply(tree, patches);
        if (this.fail) {
          this.fail = false;
          field.paint({ opacity: 0.5 });
          throw new Error("apply failed");
        }
      }
    }
    const renderer = new ThrowingRenderer();
    const mounted = field.mount(renderer, "desktop");
    field.content({ text: "once" });

    expect(() => {
      mounted.flush();
    }).toThrow("apply failed");
    mounted.flush();

    expect(renderer.batches).toEqual([
      [{ type: "content", id: field.id, changes: { text: "once" } }],
      [{ type: "paint", id: field.id, changes: { opacity: 0.5 } }],
    ]);
    mounted.dispose();
  });

  test("unmount still retires the renderer when its final flush fails", () => {
    class FinalFlushFailureRenderer extends RecordingRenderer {
      override apply(): void {
        throw new Error("final flush failed");
      }
    }
    const renderer = new FinalFlushFailureRenderer();
    const field = new WidgetNode("text");
    const mounted = field.mount(renderer, "desktop");
    field.content({ text: "pending" });

    expect(() => {
      mounted.unmount();
    }).toThrow("final flush failed");
    expect(renderer.unmounts).toHaveLength(1);
    expect(field.lifecycle).toBe("detached");
  });

  test("root retirement runs before disposal and cannot prevent exact renderer teardown", () => {
    const field = new WidgetNode("text");
    let mounted: ReturnType<typeof field.mount>;
    const calls: string[] = [];
    class RetirementRenderer extends RecordingRenderer {
      [RENDERER_ROOT_RETIREMENT](): void {
        calls.push(`retire:${field.lifecycle}`);
        mounted.unmount();
        throw new Error("retirement failed");
      }
      override unmount(tree: (typeof this.mounts)[number]): void {
        calls.push("unmount");
        super.unmount(tree);
      }
    }
    const renderer = new RetirementRenderer();
    mounted = field.mount(renderer, "desktop");

    expect(() => {
      mounted.dispose();
    }).toThrow("retirement failed");
    expect(calls).toEqual(["retire:mounted", "unmount"]);
    expect(renderer.unmounts).toHaveLength(1);
    expect(field.lifecycle).toBe("disposed");
  });

  test("typed widget capabilities flush and issue semantic renderer commands", () => {
    const renderer = new RecordingRenderer();
    const field = new WidgetNode("text-field");
    field.mount(renderer, "desktop");
    field.paint({ opacity: 0.5 });
    renderer.commandResults.push({
      type: "rect",
      rect: { left: 1, top: 2, right: 31, bottom: 22, width: 30, height: 20 },
    });

    expect(field.measure()).toEqual({
      left: 1,
      top: 2,
      right: 31,
      bottom: 22,
      width: 30,
      height: 20,
    });
    renderer.commandResults.push({
      type: "text-selection",
      selection: { start: 2, end: 4, direction: "forward" },
    });
    expect(field.textSelection()).toEqual({ start: 2, end: 4, direction: "forward" });
    field
      .setTextSelection({ start: 1, end: 3 })
      .scrollIntoView("center")
      .scrollTo(4, 12)
      .scrollToEnd()
      .capturePointer(7)
      .releasePointer(7)
      .writeClipboard("fdcb::1");

    expect(renderer.batches[0]).toEqual([
      { type: "paint", id: field.id, changes: { opacity: 0.5 } },
    ]);
    expect(renderer.commands).toEqual([
      { type: "measure", id: field.id },
      { type: "read-text-selection", id: field.id },
      { type: "set-text-selection", id: field.id, selection: { start: 1, end: 3 } },
      { type: "scroll-into-view", id: field.id, block: "center" },
      { type: "scroll-to", id: field.id, left: 4, top: 12 },
      { type: "scroll-to-end", id: field.id },
      { type: "capture-pointer", id: field.id, pointerId: 7 },
      { type: "release-pointer", id: field.id, pointerId: 7 },
      { type: "write-clipboard", id: field.id, text: "fdcb::1" },
    ]);
  });

  test("layout measurement is separate from transformed visual measurement", () => {
    const renderer = new RecordingRenderer();
    const surface = new WidgetNode("surface");
    surface.mount(renderer, "desktop");
    renderer.commandResults.push({
      type: "rect",
      rect: { left: 420, top: 10, right: 540, bottom: 100, width: 120, height: 90 },
    });

    expect(surface.measureLayout()).toEqual({
      left: 420,
      top: 10,
      right: 540,
      bottom: 100,
      width: 120,
      height: 90,
    });
    expect(renderer.commands).toEqual([{ type: "measure-layout", id: surface.id }]);
  });

  test("routes typed renderer events capture-to-bubble without exposing native events", () => {
    const renderer = new RecordingRenderer();
    const calls: string[] = [];
    const root = new WidgetNode("column")
      .onInputEvent(() => {
        calls.push("root capture");
      }, "capture")
      .onInputEvent(() => {
        calls.push("root bubble");
        return { type: "consume" };
      });
    const field = new WidgetNode("text-field").onInputEvent((event) => {
      calls.push(`field ${event.value}`);
      expect(field.state.control.value).toBe(event.value);
      return { type: "prevent-default" };
    });
    root.append(field).mount(renderer, "desktop");

    const response = renderer.emit({ type: "input", id: field.id, value: "new value" });

    expect(calls).toEqual(["root capture", "field new value", "root bubble"]);
    expect(response).toEqual({ type: "consume" });
    expect(root.state.interactions.input).toBe(true);
    expect(field.state.interactions.input).toBe(true);
    expect(renderer.emit({ type: "input", id: 999 as typeof field.id, value: "lost" })).toEqual({
      type: "ignored",
    });
  });

  test("pointer boundary events stay on their target while ordinary pointer events bubble", () => {
    const renderer = new RecordingRenderer();
    const calls: string[] = [];
    const root = new WidgetNode("column").onPointerEvent((event) => {
      calls.push(`root ${event.phase}`);
    });
    const child = new WidgetNode("text").onPointerEvent((event) => {
      calls.push(`child ${event.phase}`);
    });
    root.append(child).mount(renderer, "desktop");

    const emit = (phase: "enter" | "move" | "leave") =>
      renderer.emit({
        type: "pointer",
        id: child.id,
        phase,
        pointerId: 1,
        pointerType: "mouse",
        primary: true,
        button: 0,
        buttons: 0,
        clientX: 10,
        clientY: 12,
        movementX: 0,
        movementY: 0,
        pressure: 0,
        bounds: { left: 0, top: 0, right: 20, bottom: 20, width: 20, height: 20 },
        modifiers: { shift: false, alt: false, ctrl: false, meta: false },
      });

    emit("enter");
    emit("move");
    emit("leave");

    expect(calls).toEqual(["child enter", "child move", "root move", "child leave"]);
  });

  test("routes file paths and external bytes through the file transfer contract", async () => {
    const renderer = new RecordingRenderer();
    const drops: string[][] = [];
    const points: { x: number; y: number }[] = [];
    const external: Uint8Array[] = [];
    const ancestorDrops: string[][] = [];
    let started: readonly string[] = [];
    let ended = false;
    let prepareCount = 0;
    const source = {
      paths: () => ["/Home/readme.txt"],
      prepareExport: () =>
        new Promise<FileDragSnapshot>((resolve) => {
          prepareCount++;
          const file = { name: "readme.txt", mime: "text/plain", bytes: new Uint8Array([1, 2]) };
          resolve({ files: [file], download: file });
        }),
      onStart: (paths: readonly string[]) => void (started = paths),
      onEnd: () => void (ended = true),
    };
    const target = {
      accepts: (paths: readonly string[]) => paths.every((path) => path.startsWith("/Home/")),
      dropEffect: "move" as const,
      onDrop: (paths: readonly string[], point: { x: number; y: number }) => {
        drops.push([...paths]);
        points.push(point);
      },
      onExternalDrop: (
        files: readonly { bytes: Uint8Array }[],
        point: { x: number; y: number },
      ) => {
        external.push(...files.map((file) => file.bytes));
        points.push(point);
      },
    };
    const widget = new WidgetNode("box")
      .fileDragSource(source)
      .fileDropTarget(target)
      .onFileDropEvent((event) => {
        if (event.drop.type === "internal") {
          expect(event.drop.paths).toEqual(["/Home/readme.txt"]);
        } else {
          expect(event.drop.files[0]?.name).toBe("note.txt");
        }
      });
    new WidgetNode("column")
      .fileDropTarget({
        accepts: () => true,
        onDrop: (paths) => ancestorDrops.push([...paths]),
      })
      .append(widget)
      .mount(renderer, "desktop");

    expect(renderer.mounts[0].root.children[0].state.interactions.fileDragSource).toBe(true);
    expect(renderer.mounts[0].root.children[0].state.interactions.fileDropTarget).toBe(true);
    renderer.emit({ type: "file-drag-prepare", id: widget.id });
    await Promise.resolve();
    renderer.emit({ type: "file-drag-prepare", id: widget.id });
    expect(prepareCount).toBe(1);
    expect(renderer.emit({ type: "file-drag-start", id: widget.id })).toMatchObject({
      type: "file-drag-start",
      paths: ["/Home/readme.txt"],
      export: { download: { name: "readme.txt", mime: "text/plain" } },
    });
    expect(started).toEqual(["/Home/readme.txt"]);
    renderer.emit({ type: "file-drag-end", id: widget.id });
    expect(ended).toBe(true);
    renderer.emit({ type: "file-drag-prepare", id: widget.id });
    expect(prepareCount).toBe(2);
    expect(
      renderer.emit({
        type: "file-drop-over",
        id: widget.id,
        paths: ["/Home/readme.txt"],
        external: false,
      }),
    ).toEqual({ type: "file-drop-over", accepted: true, effect: "move" });
    // Alt (Option) held: the drop will copy, and the cursor says so.
    expect(
      renderer.emit({
        type: "file-drop-over",
        id: widget.id,
        paths: ["/Home/readme.txt"],
        point: { x: 1, y: 1, modifiers: { alt: true } },
        external: false,
      }),
    ).toEqual({ type: "file-drop-over", accepted: true, effect: "copy" });
    expect(
      renderer.emit({
        type: "file-drop-over",
        id: widget.id,
        paths: ["/Else/readme.txt"],
        external: false,
      }),
    ).toEqual({ type: "file-drop-over", accepted: false, effect: "none" });
    expect(
      renderer.emit({
        type: "file-drop",
        id: widget.id,
        point: { x: 12, y: 34 },
        drop: { type: "internal", paths: ["/Home/readme.txt"] },
      }),
    ).toEqual({ type: "stop-propagation" });
    expect(
      renderer.emit({
        type: "file-drop",
        id: widget.id,
        point: { x: 56, y: 78 },
        drop: {
          type: "external",
          files: [{ name: "note.txt", mime: "text/plain", bytes: new Uint8Array([7, 8]) }],
        },
      }),
    ).toEqual({ type: "stop-propagation" });
    await Promise.resolve();
    expect(drops).toEqual([["/Home/readme.txt"]]);
    // The drop point reaches the target with the paths (client coordinates).
    expect(points).toEqual([
      { x: 12, y: 34 },
      { x: 56, y: 78 },
    ]);
    expect(external).toHaveLength(1);
    expect([...external[0]]).toEqual([7, 8]);
    expect(ancestorDrops).toEqual([]);
  });

  test("an accepted file drag over a target is retained state every renderer shows", () => {
    const renderer = new RecordingRenderer();
    const widget = new WidgetNode("box").fileDropTarget({
      accepts: (paths) => paths.every((path) => path.startsWith("/Home/")),
      onDrop: () => {},
    });
    widget.mount(renderer, "desktop");
    const active = () => widget.snapshot().state.interactions.fileDropActive;
    const over = (path: string) =>
      renderer.emit({ type: "file-drop-over", id: widget.id, paths: [path], external: false });
    expect(active()).toBeUndefined();
    over("/Home/a.txt");
    expect(active()).toBe(true);
    over("/Else/a.txt");
    expect(active()).toBeUndefined();
    over("/Home/a.txt");
    renderer.emit({ type: "file-drop-leave", id: widget.id });
    expect(active()).toBeUndefined();
    over("/Home/a.txt");
    renderer.emit({
      type: "file-drop",
      id: widget.id,
      point: { x: 1, y: 2 },
      drop: { type: "internal", paths: ["/Home/a.txt"] },
    });
    expect(active()).toBeUndefined();
  });

  test("pathless file-drag identity, hover coordinates and leave preserve the actual gesture", () => {
    const renderer = new RecordingRenderer();
    const calls: unknown[] = [];
    const source = new WidgetNode("box").fileDragSource({
      paths: () => [],
      itemId: "desktop-furniture",
      onEnd: () => calls.push("end"),
    });
    const target = new WidgetNode("box").fileDropTarget({
      accepts: (paths, itemId) => paths.length === 0 && itemId === "desktop-furniture",
      dropEffect: "move",
      onOver: (paths, point, itemId) => calls.push(["over", paths, point, itemId]),
      onLeave: () => calls.push("leave"),
      onDrop: (paths, point, itemId) => calls.push(["drop", paths, point, itemId]),
    });
    new WidgetNode("column").append(source).append(target).mount(renderer, "desktop");
    expect(renderer.emit({ type: "file-drag-start", id: source.id })).toMatchObject({
      type: "file-drag-start",
      paths: [],
      itemId: "desktop-furniture",
    });
    const hover = {
      type: "file-drop-over",
      id: target.id,
      paths: [],
      itemId: "desktop-furniture",
      point: { x: 40, y: 70 },
      external: false,
    } as const;
    expect(renderer.emit(hover)).toEqual({
      type: "file-drop-over",
      accepted: true,
      effect: "move",
    });
    renderer.emit({ type: "file-drop-leave", id: target.id });
    renderer.emit({ type: "file-drag-end", id: source.id });
    expect(calls).toEqual([["over", [], { x: 40, y: 70 }, "desktop-furniture"], "leave", "end"]);
    // Ending a cancelled gesture never invents a drop.
    expect(renderer.emit({ ...hover, itemId: "unknown" })).toEqual({
      type: "file-drop-over",
      accepted: false,
      effect: "none",
    });
    renderer.emit({
      type: "file-drop",
      id: target.id,
      point: { x: 50, y: 80 },
      drop: { type: "internal", paths: [], itemId: "desktop-furniture" },
    });
    expect(calls.at(-1)).toEqual(["drop", [], { x: 50, y: 80 }, "desktop-furniture"]);
  });

  test("file-drag start rejects sources replaced or disposed while producing the payload", () => {
    for (const phase of ["paths", "start"] as const) {
      for (const mutation of ["replace", "dispose"] as const) {
        const renderer = new RecordingRenderer();
        const calls: string[] = [];
        const source = new WidgetNode("box");
        const retire = () => {
          if (mutation === "dispose") source.dispose();
          else
            source.fileDragSource({
              paths: () => ["/Home/new"],
              onEnd: () => calls.push("new end"),
            });
        };
        source
          .fileDragSource({
            paths: () => {
              calls.push("paths");
              if (phase === "paths") retire();
              return ["/Home/old"];
            },
            onStart: () => {
              calls.push("start");
              if (phase === "start") retire();
            },
          })
          .mount(renderer, "desktop");
        expect(renderer.emit({ type: "file-drag-start", id: source.id })).toEqual({
          type: "ignored",
        });
        expect(calls).toEqual(phase === "paths" ? ["paths"] : ["paths", "start"]);
      }
    }
  });

  test("file-drag end belongs only to the source that successfully started", () => {
    const renderer = new RecordingRenderer();
    const calls: string[] = [];
    const node = new WidgetNode("box").fileDragSource({
      paths: () => ["/Home/old"],
      onEnd: () => calls.push("old end"),
    });
    node.mount(renderer, "desktop");
    renderer.emit({ type: "file-drag-start", id: node.id });
    node.fileDragSource({ paths: () => ["/Home/new"], onEnd: () => calls.push("new end") });
    renderer.emit({ type: "file-drag-end", id: node.id });
    expect(calls).toEqual([]);
    renderer.emit({ type: "file-drag-start", id: node.id });
    renderer.emit({ type: "file-drag-end", id: node.id });
    renderer.emit({ type: "file-drag-end", id: node.id });
    expect(calls).toEqual(["new end"]);
  });

  test("file-drag end clears its owner before callbacks and preserves a reentrant start", () => {
    const renderer = new RecordingRenderer();
    let ends = 0;
    const node = new WidgetNode("box").fileDragSource({
      paths: () => [],
      itemId: "furniture",
      onEnd: () => {
        ends++;
        if (ends !== 1) return;
        expect(renderer.emit({ type: "file-drag-end", id: node.id })).toEqual({ type: "ignored" });
        expect(renderer.emit({ type: "file-drag-start", id: node.id })).toMatchObject({
          type: "file-drag-start",
        });
      },
    });
    node.mount(renderer, "desktop");
    renderer.emit({ type: "file-drag-start", id: node.id });
    renderer.emit({ type: "file-drag-end", id: node.id });
    expect(ends).toBe(1);
    renderer.emit({ type: "file-drag-end", id: node.id });
    expect(ends).toBe(2);
  });

  test("reentrant file-drag start supersedes the outer acquisition", () => {
    const renderer = new RecordingRenderer();
    let starts = 0,
      ends = 0;
    const node = new WidgetNode("box").fileDragSource({
      paths: () => [],
      itemId: "furniture",
      onStart: () => {
        if (++starts === 1)
          expect(renderer.emit({ type: "file-drag-start", id: node.id })).toMatchObject({
            type: "file-drag-start",
          });
      },
      onEnd: () => {
        ends++;
      },
    });
    node.mount(renderer, "desktop");
    expect(renderer.emit({ type: "file-drag-start", id: node.id })).toEqual({ type: "ignored" });
    renderer.emit({ type: "file-drag-end", id: node.id });
    expect(starts).toBe(2);
    expect(ends).toBe(1);
  });

  test("file-drop hover cannot accept a target replaced or disposed by its callbacks", () => {
    for (const phase of ["accepts", "over"] as const) {
      const renderer = new RecordingRenderer();
      const calls: string[] = [];
      const target = new WidgetNode("box");
      target
        .fileDropTarget({
          accepts: () => {
            calls.push("accepts");
            if (phase === "accepts") target.fileDropTarget({ onDrop: () => {} });
            return true;
          },
          onOver: () => {
            calls.push("over");
            target.dispose();
          },
          onDrop: () => {
            throw new Error("no drop occurred");
          },
        })
        .mount(renderer, "desktop");
      expect(
        renderer.emit({
          type: "file-drop-over",
          id: target.id,
          paths: ["/Home/a"],
          point: { x: 1, y: 2 },
          external: false,
        }),
      ).toEqual({ type: "ignored" });
      expect(calls).toEqual(phase === "accepts" ? ["accepts"] : ["accepts", "over"]);
    }
  });

  test("stop-propagation halts widget bubbling without implying prevent-default", () => {
    const renderer = new RecordingRenderer();
    const calls: string[] = [];
    const root = new WidgetNode("row").onPressEvent(() => {
      calls.push("root");
    });
    const checkbox = new WidgetNode("checkbox").onPressEvent(() => {
      calls.push("checkbox");
      return { type: "stop-propagation" };
    });
    root.append(checkbox).mount(renderer, "desktop");

    const response = renderer.emit({
      type: "press",
      id: checkbox.id,
      button: 0,
      clientX: 4,
      clientY: 4,
      clickCount: 1,
      bounds: { left: 0, top: 0, right: 8, bottom: 8, width: 8, height: 8 },
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    });

    expect(calls).toEqual(["checkbox"]);
    expect(response).toEqual({ type: "stop-propagation" });
  });

  test("generic user interaction rejects disabled physical paths and revalidates during dispatch", () => {
    const renderer = new RecordingRenderer();
    const calls: string[] = [];
    const root = new WidgetNode("row");
    const owner = new WidgetNode("column")
      .onPressEvent(() => {
        calls.push("first");
        owner.control({ enabled: false });
      })
      .onPressEvent(() => {
        calls.push("stale same-node");
      });
    const leaf = new WidgetNode("span");
    owner.append(leaf);
    root.append(owner).mount(renderer, "desktop");
    const inputs = renderer.mounts[0].inputs;

    leaf.control({ enabled: false });
    expect(inputs.userInteractionEligible(owner.id, [leaf.id, owner.id, root.id])).toBe(false);
    leaf.control({ enabled: true });
    expect(inputs.userInteractionEligible(owner.id, [leaf.id, owner.id, root.id])).toBe(true);
    expect(inputs.userInteractionEligible(owner.id, [owner.id, leaf.id, root.id])).toBe(false);

    const response = renderer.emit({
      type: "press",
      id: owner.id,
      button: 0,
      clientX: 4,
      clientY: 4,
      clickCount: 1,
      bounds: { left: 0, top: 0, right: 8, bottom: 8, width: 8, height: 8 },
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    });

    expect(calls).toEqual(["first"]);
    expect(response).toEqual({ type: "prevent-default" });
  });

  test("stops between handlers when a handler disposes its event target", () => {
    const renderer = new RecordingRenderer();
    const calls: string[] = [];
    const root = new WidgetNode("row");
    const button = new WidgetNode("button")
      .onPressEvent(() => {
        calls.push("first");
        button.dispose();
        return { type: "prevent-default" };
      })
      .onPressEvent(() => {
        calls.push("stale target handler");
      });
    root.onPressEvent(() => {
      calls.push("stale ancestor");
    });
    root.append(button).mount(renderer, "desktop");

    const response = renderer.emit({
      type: "press",
      id: button.id,
      button: 0,
      clientX: 1,
      clientY: 1,
      clickCount: 1,
      bounds: { left: 0, top: 0, right: 2, bottom: 2, width: 2, height: 2 },
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    });

    expect(calls).toEqual(["first"]);
    expect(response).toEqual({ type: "prevent-default" });
  });

  test("terminates a captured route when a handler reparents the target", () => {
    const renderer = new RecordingRenderer();
    const calls: string[] = [];
    const root = new WidgetNode("row");
    const left = new WidgetNode("column")
      .onPressEvent(() => {
        calls.push("move");
        right.append(button);
      }, "capture")
      .onPressEvent(() => {
        calls.push("stale capture");
      }, "capture");
    const right = new WidgetNode("column");
    const button = new WidgetNode("button").onPressEvent(() => {
      calls.push("stale target");
    });
    root.append(left).append(right);
    left.append(button);
    root.mount(renderer, "desktop");

    renderer.emit({
      type: "press",
      id: button.id,
      button: 0,
      clientX: 1,
      clientY: 1,
      clickCount: 1,
      bounds: { left: 0, top: 0, right: 2, bottom: 2, width: 2, height: 2 },
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    });

    expect(calls).toEqual(["move"]);
    expect(button.parent).toBe(right);
  });

  test("reparenting and reordering preserve child identity", () => {
    const renderer = new RecordingRenderer();
    const root = new WidgetNode("row");
    const left = new WidgetNode("column");
    const right = new WidgetNode("column");
    const child = new WidgetNode("button");
    root.append(left).append(right);
    left.append(child);
    const mounted = root.mount(renderer, "desktop");

    right.append(child);
    mounted.flush();

    expect(child.id).toBe(4);
    expect(child.parent).toBe(right);
    expect(left.childNodes).toEqual([]);
    expect(right.childNodes).toEqual([child]);
    expect(renderer.batches[0]).toEqual([
      { type: "children", id: left.id, children: [] },
      {
        type: "children",
        id: right.id,
        children: [expect.objectContaining({ id: child.id, kind: "button" })],
      },
    ]);
  });

  test("removal detaches without disposal and permits identity-preserving reinsertion", () => {
    const renderer = new RecordingRenderer();
    const root = new WidgetNode("list");
    const row = new WidgetNode("row");
    root.append(row);
    const mounted = root.mount(renderer, "desktop");

    expect(root.remove(row)).toBe(true);
    expect(row.lifecycle).toBe("detached");
    root.append(row);
    mounted.flush();

    expect(row.id).toBe(2);
    expect(row.lifecycle).toBe("mounted");
    expect(root.childNodes).toEqual([row]);
  });

  test("disposing a detached widget still releases its renderer resources", () => {
    const renderer = new RecordingRenderer();
    const root = new WidgetNode("list");
    const row = new WidgetNode("row");
    root.append(row);
    const mounted = root.mount(renderer, "desktop");

    root.remove(row);
    mounted.flush();
    row.dispose();
    mounted.flush();

    expect(renderer.batches.flat()).toContainEqual({ type: "dispose", id: row.id });
    expect(row.lifecycle).toBe("disposed");
  });

  test("a dispose cancels an earlier release for the same node in a queued batch", () => {
    const firstRenderer = new RecordingRenderer();
    const secondRenderer = new RecordingRenderer();
    const first = new WidgetNode("column");
    const second = new WidgetNode("column");
    const row = new WidgetNode("row");
    first.append(row);
    const firstMount = first.mount(firstRenderer, "first");
    const secondMount = second.mount(secondRenderer, "second");

    second.append(row); // Queue a release from the first root.
    first.append(row); // Return before either root flushes.
    row.dispose(); // The first root must discard its now-stale release.
    firstMount.flush();
    secondMount.flush();

    const firstPatches = firstRenderer.batches.flat();
    expect(firstPatches.filter((patch) => patch.id === row.id && patch.type === "release")).toEqual(
      [],
    );
    expect(
      firstPatches.filter((patch) => patch.id === row.id && patch.type === "dispose"),
    ).toHaveLength(1);
    expect(secondRenderer.batches.flat()).toContainEqual({
      type: "release",
      id: row.id,
      preserve: true,
    });
    secondMount.dispose();
    firstMount.dispose();
  });

  test("keyed reconciliation moves identities and disposes removed scopes once", () => {
    const keyed = new KeyedChildren<{ id: string }, string>();
    const disposed: string[] = [];
    const make = (value: { id: string }) => ({
      node: new WidgetNode("row"),
      dispose: () => disposed.push(value.id),
    });
    const a = { id: "a" };
    const b = { id: "b" };
    const first = keyed.reconcile([a, b], (value) => value.id, make);
    const second = keyed.reconcile([b, a], (value) => value.id, make);

    expect(second).toEqual([first[1], first[0]]);
    expect(disposed).toEqual([]);
    keyed.reconcile([b], (value) => value.id, make);
    keyed.reconcile([b], (value) => value.id, make);
    expect(disposed).toEqual(["a"]);
    expect(() => keyed.reconcile([b, b], (value) => value.id, make)).toThrow(
      "duplicate widget key",
    );
  });

  test("keyed sibling disposal keeps scope and widget cleanup order with one parent patch", () => {
    const renderer = new RecordingRenderer();
    const parent = new WidgetNode("column");
    const keyed = new KeyedChildren<string, string>();
    const calls: string[] = [];
    const make = (value: string) => ({
      node: new WidgetNode("row").own(() => calls.push(`widget:${value}`)),
      dispose: () => calls.push(`scope:${value}`),
    });
    const rows = keyed.reconcile(["a", "b", "c"], (value) => value, make);
    parent.replaceChildren(rows);
    const mount = parent.mount(renderer, "siblings");

    keyed.reconcile(["b"], (value) => value, make);
    expect(parent.childNodes).toEqual([rows[1]]);
    expect(calls).toEqual(["scope:a", "widget:a", "scope:c", "widget:c"]);
    mount.flush();
    expect(
      renderer.batches
        .flat()
        .filter((patch) => patch.type === "children" && patch.id === parent.id),
    ).toHaveLength(1);
    expect(rows[0].lifecycle).toBe("disposed");
    expect(rows[2].lifecycle).toBe("disposed");
    mount.dispose();
  });

  test("keyed reconciliation updates widget records when values change under a stable key", () => {
    const keyed = new KeyedChildren<{ id: string; label: string }, string>();
    const updates: string[] = [];
    const first = keyed.reconcile(
      [{ id: "a", label: "Alpha" }],
      (value) => value.id,
      (value) => ({
        node: new WidgetNode("row"),
        update: (next) => updates.push(`${value.label}->${next.label}`),
      }),
    );
    const second = keyed.reconcile(
      [{ id: "a", label: "Updated" }],
      (value) => value.id,
      () => {
        throw new Error("stable key recreated");
      },
    );

    expect(second[0]).toBe(first[0]);
    expect(updates).toEqual(["Alpha->Updated"]);
  });

  test("disposal is depth-first, idempotent, terminal, and cancels stale patches", () => {
    const calls: string[] = [];
    const renderer = new RecordingRenderer();
    const root = new WidgetNode("column").own(() => calls.push("root"));
    const child = new WidgetNode("button").own(() => calls.push("child"));
    root.append(child);
    const mounted = root.mount(renderer, "desktop");
    child.paint({ opacity: 0.5 });

    mounted.dispose();
    mounted.dispose();

    expect(calls).toEqual(["child", "root"]);
    expect(root.lifecycle).toBe("disposed");
    expect(child.lifecycle).toBe("disposed");
    expect(renderer.batches.flat()).not.toContainEqual(
      expect.objectContaining({ type: "paint", id: child.id }),
    );
    expect(renderer.unmounts).toHaveLength(1);
    expect(() => root.paint({ opacity: 0 })).toThrow("is disposed");
  });

  test("hosted leftover mutations no-op after dispose instead of throwing", () => {
    const { environment } = recordingEnvironment();
    const root = new WidgetNode("column");
    const child = new WidgetNode("button");
    root.append(child);
    const mounted = environment.mount(root);
    expect(root._hosted).toBe(true);
    expect(child._hosted).toBe(true);
    mounted.dispose();

    expect(() => root.paint({ opacity: 0.2 })).not.toThrow();
    expect(() => root.append(new WidgetNode("text"))).not.toThrow();
    expect(() => root.focus()).not.toThrow();
    expect(() => root.own(() => {})).not.toThrow();
    expect(root.measure()).toEqual({
      left: 0,
      top: 0,
      right: 0,
      bottom: 0,
      width: 0,
      height: 0,
    });
    environment.dispose();
  });

  test("headless remount after a hosted unmount restores dispose throws", () => {
    const { environment } = recordingEnvironment();
    const root = new WidgetNode("column");
    const hosted = environment.mount(root);
    expect(root._hosted).toBe(true);
    hosted.unmount();
    expect(root._hosted).toBe(true);

    const headless = root.mount(new RecordingRenderer(), "desktop");
    expect(root._hosted).toBe(false);
    headless.dispose();
    expect(() => root.paint({ opacity: 0 })).toThrow("is disposed");
    environment.dispose();
  });

  test("cross-renderer adoption releases the old attachment", () => {
    const first = new RecordingRenderer();
    const second = new RecordingRenderer();
    const calls: string[] = [];
    const rootA = new WidgetNode("column");
    const rootB = new WidgetNode("column");
    const child = new WidgetNode("text").onTerminalReadyEvent(() => {
      calls.push("ready");
    });
    rootA.append(child);
    const mountedA = rootA.mount(first, "a");
    const mountedB = rootB.mount(second, "b");
    const oldTree = first.mounts[0];

    rootB.append(child);
    first.emit(
      {
        type: "terminal-ready",
        id: child.id,
        state: { cols: 80, rows: 24, imageProtocol: "none" },
      },
      oldTree,
    );
    mountedA.flush();
    mountedB.flush();

    expect(first.batches.flat()).toContainEqual({
      type: "release",
      id: child.id,
      preserve: true,
    });
    expect(second.batches.flat()).toContainEqual<unknown>(
      expect.objectContaining({
        type: "children",
        id: rootB.id,
        children: [expect.objectContaining({ id: child.id, kind: "text" })],
      }),
    );
    second.emit({
      type: "terminal-ready",
      id: child.id,
      state: { cols: 80, rows: 24, imageProtocol: "none" },
    });
    expect(calls).toEqual(["ready"]);
    expect(child.lifecycle).toBe("mounted");
  });

  test("ignores callbacks from an old mount after the same root is remounted with index checks on", () => {
    const renderer = new RecordingRenderer();
    const calls: string[] = [];
    const root = new WidgetNode("button").onPressEvent(() => {
      calls.push("press");
    });
    const first = root.mount(renderer, "first");
    const oldTree = renderer.mounts[0];
    first.unmount();
    const second = root.mount(renderer, "second");
    const event = {
      type: "press" as const,
      id: root.id,
      button: 0,
      clientX: 1,
      clientY: 1,
      clickCount: 1,
      bounds: { left: 0, top: 0, right: 2, bottom: 2, width: 2, height: 2 },
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    };

    expect(renderer.emit(event, oldTree)).toEqual({ type: "ignored" });
    expect(renderer.emit(event)).toEqual({ type: "ignored" });
    expect(calls).toEqual(["press"]);
    second.dispose();
  });

  test("renderer mount failure leaves ownership detached and retryable", () => {
    class FailingRenderer implements WidgetRenderer<string, never> {
      readonly inputConfig = {
        keyboardDelivery: "direct",
        tabExecutor: "shared",
        buttonExecutor: { pointer: "shared", key: "shared", programmatic: "shared" },
        checkExecutor: {
          checkbox: { pointer: "shared", key: "shared", programmatic: "shared" },
          radio: {
            pointer: "shared",
            key: "shared",
            programmatic: "shared",
            arrows: "shared",
          },
        },
        sliderExecutor: { pointer: "shared", key: "shared" },
        editingExecutor: "shared",
        scrollExecutor: { wheel: "shared", key: "shared", reveal: "shared" },
      } as const;
      mount(_root: RenderSnapshot, _target: string, _events: WidgetEventSink): never {
        throw new Error("mount failed");
      }
      apply(_tree: never, _patches: readonly RenderPatch[]): void {}
      command(_tree: never, _command: RenderCommand): RenderResult {
        return { type: "none" };
      }
      keyDefault(): { handled: boolean; nativeDefault: "allow" } {
        return { handled: false, nativeDefault: "allow" };
      }
      prepareCheckProjection(): never {
        throw new Error("mount failed before check projection");
      }
      prepareSliderProjection(): never {
        throw new Error("mount failed before Slider projection");
      }
      projectCheckPressed(): void {}
      projectButtonPressed(): void {}
      projectSliderActive(): void {}
      releaseSliderCapture(): void {}
      requestFocus(): "rejected" {
        return "rejected";
      }
      readInputAvailability(): { attached: true; displayed: true } {
        return { attached: true, displayed: true };
      }
      unmount(_tree: never): void {}
    }

    const root = new WidgetNode("radio").control({ checked: true });
    expect(() => root.mount(new FailingRenderer(), "desktop")).toThrow("mount failed");
    expect(root.lifecycle).toBe("detached");
    expect(root.state.control.checked).toBe(true);
    const renderer = new RecordingRenderer();
    const mounted = root.mount(renderer, "desktop");
    expect(renderer.mounts[0]?.root.state.control.checked).toBe(true);
    mounted.dispose();
  });

  test("shared Button key routing waits for confirmed focus and activates once", () => {
    const calls: string[] = [];
    const button = new WidgetNode("button")
      .onKeyEvent(() => {
        calls.push("key");
      })
      .onPressEvent(() => {
        calls.push("press");
      });
    const renderer = new RecordingRenderer();
    const mounted = button.mount(renderer, "desktop");
    const input = {
      kind: "down" as const,
      key: "Enter",
      code: "Enter",
      keyCode: 13,
      location: 0,
      repeat: false,
      shift: false,
      alt: false,
      ctrl: false,
      meta: false,
      inText: false,
      composing: false,
      preventDefault() {},
      consume() {},
    };

    button.focus();
    renderer.mounts[0].inputs.key(input);
    expect(calls).toEqual([]);
    renderer.mounts[0].inputs.observeFocus({ id: button.id, focused: true });
    renderer.mounts[0].inputs.key(input);
    expect(calls).toEqual(["key", "press"]);
    mounted.dispose();
  });

  test("no-focus keys still reach the selected Calculator window shortcut", () => {
    const calls: string[] = [];
    const window = new WidgetNode("window");
    const renderer = new RecordingRenderer();
    const mounted = window.mount(renderer, "desktop");
    window.setWindowKeyHandler(() => (calls.push("shortcut"), { type: "consume" }));
    window.setInputRouteLead(true);
    const result = renderer.mounts[0].inputs.key({
      kind: "down",
      key: "9",
      code: "Digit9",
      keyCode: 57,
      location: 0,
      repeat: false,
      shift: false,
      alt: false,
      ctrl: false,
      meta: false,
      inText: false,
      composing: false,
      preventDefault() {},
      consume() {},
    });
    expect(calls).toEqual(["shortcut"]);
    expect(result).toMatchObject({ handled: true, nativeDefault: "suppress" });
    mounted.dispose();
  });

  test("no-focus keys reach the selected window's content, down and up, before its shortcut", () => {
    const calls: string[] = [];
    // A frame around its content, as a window frame is: the content hears
    // the keys typed into the window while nothing in it has the focus.
    class Frame extends WidgetNode {
      override _rootKeyTarget(): WidgetNode | null {
        return content;
      }
    }
    const content = new WidgetNode("column").onKeyEvent((event) => {
      calls.push(`${event.kind} ${event.key}`);
      return event.key === "ArrowLeft" ? { type: "consume" } : undefined;
    });
    const window = new Frame("window");
    window.append(content);
    const renderer = new RecordingRenderer();
    const mounted = window.mount(renderer, "desktop");
    window.setWindowKeyHandler(() => (calls.push("shortcut"), { type: "consume" }));
    window.setInputRouteLead(true);
    const key = (kind: "down" | "up", name: string) =>
      renderer.mounts[0].inputs.key({
        kind,
        key: name,
        code: name,
        keyCode: 0,
        location: 0,
        repeat: false,
        shift: false,
        alt: false,
        ctrl: false,
        meta: false,
        inText: false,
        composing: false,
        preventDefault() {},
        consume() {},
      });
    expect(key("down", "ArrowLeft")).toMatchObject({ handled: true });
    key("up", "ArrowLeft");
    key("down", "9");
    expect(calls).toEqual(["down ArrowLeft", "up ArrowLeft", "down 9", "shortcut"]);
    mounted.dispose();
  });

  test("native Button correlation allocates Enter per down and retains Space across unrelated keys", () => {
    const renderer = new RecordingRenderer({
      keyboardDelivery: "direct",
      tabExecutor: "native-peer",
      buttonExecutor: { pointer: "native-peer", key: "native-peer", programmatic: "native-peer" },
      checkExecutor: sharedCheckExecutor,
      sliderExecutor: { pointer: "shared", key: "shared" },
      editingExecutor: "native-peer",
      scrollExecutor: { wheel: "native-peer", key: "native-peer", reveal: "native-peer" },
    });
    const button = new WidgetNode("button");
    const mounted = button.mount(renderer, "desktop");
    renderer.mounts[0].inputs.observeFocus({ id: button.id, focused: true });
    const send = (kind: "down" | "up", key: string, repeat = false) =>
      renderer.mounts[0].inputs.key({
        kind,
        key,
        code: key === " " ? "Space" : key === "Enter" ? "Enter" : "KeyX",
        keyCode: 0,
        location: 0,
        repeat,
        shift: false,
        alt: false,
        ctrl: false,
        meta: false,
        inText: false,
        composing: false,
        preventDefault() {},
        consume() {},
      });
    send("down", "Enter");
    send("down", "Enter", true);
    send("down", " ");
    send("down", "x");
    send("up", "x");
    send("up", " ");
    expect(
      renderer.preparedButtonKeys.map(({ operation, key, phase }) => ({ operation, key, phase })),
    ).toEqual([
      { operation: 1, key: "Enter", phase: "down" },
      { operation: 2, key: "Enter", phase: "down" },
      { operation: 3, key: " ", phase: "down" },
      { operation: 3, key: " ", phase: "up" },
    ]);
    mounted.dispose();
  });

  test("native programmatic Button activation requests the host exactly once", () => {
    const renderer = new RecordingRenderer({
      keyboardDelivery: "direct",
      tabExecutor: "native-peer",
      buttonExecutor: { pointer: "native-peer", key: "native-peer", programmatic: "native-peer" },
      checkExecutor: sharedCheckExecutor,
      sliderExecutor: { pointer: "shared", key: "shared" },
      editingExecutor: "native-peer",
      scrollExecutor: { wheel: "native-peer", key: "native-peer", reveal: "native-peer" },
    });
    const button = new WidgetNode("button");
    const mounted = button.mount(renderer, "desktop");
    button.activate();
    expect(renderer.requestedButtonActivations).toEqual([{ id: button.id, operation: 1 }]);
    mounted.dispose();
  });

  test("native Button observations reject stale clicks and preserve press response distinctions", () => {
    let pressResponse: { type: "stop-propagation" } | { type: "prevent-default" } = {
      type: "stop-propagation",
    };
    const renderer = new RecordingRenderer({
      keyboardDelivery: "direct",
      tabExecutor: "native-peer",
      buttonExecutor: { pointer: "native-peer", key: "native-peer", programmatic: "native-peer" },
      checkExecutor: sharedCheckExecutor,
      sliderExecutor: { pointer: "shared", key: "shared" },
      editingExecutor: "native-peer",
      scrollExecutor: { wheel: "native-peer", key: "native-peer", reveal: "native-peer" },
    });
    const button = new WidgetNode("button").onPressEvent(() => pressResponse);
    const mounted = button.mount(renderer, "desktop");
    const native = (operation: number) => ({
      type: "button-native-activation" as const,
      id: button.id,
      operation,
      cause: "keyboard" as const,
      sample: {
        button: 0,
        clientX: 0,
        clientY: 0,
        clickCount: 1,
        bounds: { left: 0, top: 0, right: 1, bottom: 1, width: 1, height: 1 },
        modifiers: { shift: false, alt: false, ctrl: false, meta: false },
      },
    });
    expect(renderer.mounts[0].inputs.button(native(99))).toMatchObject({
      handled: false,
      nativeDefault: "suppress",
    });
    renderer.mounts[0].inputs.observeFocus({ id: button.id, focused: true });
    const enter = {
      kind: "down" as const,
      key: "Enter",
      code: "Enter",
      keyCode: 13,
      location: 0,
      repeat: false,
      shift: false,
      alt: false,
      ctrl: false,
      meta: false,
      inText: false,
      composing: false,
      preventDefault() {},
      consume() {},
    };
    renderer.mounts[0].inputs.key(enter);
    expect(renderer.mounts[0].inputs.button(native(1))).toMatchObject({
      response: { type: "stop-propagation" },
      nativeDefault: "allow",
    });
    pressResponse = { type: "prevent-default" };
    renderer.mounts[0].inputs.key(enter);
    expect(renderer.mounts[0].inputs.button(native(2))).toMatchObject({
      response: { type: "prevent-default" },
      nativeDefault: "suppress",
    });
    mounted.dispose();
  });

  test("a throwing Button pointerup retires only that arm and permits a fresh press", () => {
    const renderer = new RecordingRenderer();
    let throwUp = true;
    let presses = 0;
    const button = new WidgetNode("button")
      .onPointerEvent((event) => {
        if (event.phase === "up" && throwUp) {
          throwUp = false;
          throw new Error("pointerup failed");
        }
      })
      .onPressEvent(() => presses++);
    const mounted = button.mount(renderer, "desktop");
    const pointer = (operation: number, phase: "down" | "up") => ({
      type: "button-pointer" as const,
      id: button.id,
      operation,
      phase,
      inside: true,
      sample: {
        pointerId: 1,
        pointerType: "mouse" as const,
        primary: true,
        button: 0,
        buttons: phase === "down" ? 1 : 0,
        clientX: 1,
        clientY: 1,
        bounds: { left: 0, top: 0, right: 2, bottom: 2, width: 2, height: 2 },
        modifiers: { shift: false, alt: false, ctrl: false, meta: false },
      },
    });

    renderer.mounts[0].inputs.button(pointer(1, "down"));
    expect(() => renderer.mounts[0].inputs.button(pointer(1, "up"))).toThrow("pointerup failed");
    expect(renderer.projectedButtonPressed.at(-1)).toEqual({ id: button.id, pressed: false });

    renderer.mounts[0].inputs.button(pointer(2, "down"));
    expect(renderer.mounts[0].inputs.button(pointer(2, "up"))).toMatchObject({ handled: true });
    expect(presses).toBe(1);
    mounted.dispose();
  });

  test("native Button observations suppress default after detach and reattach to the same path", () => {
    const renderer = new RecordingRenderer({
      keyboardDelivery: "direct",
      tabExecutor: "native-peer",
      buttonExecutor: { pointer: "native-peer", key: "native-peer", programmatic: "native-peer" },
      checkExecutor: sharedCheckExecutor,
      sliderExecutor: { pointer: "shared", key: "shared" },
      editingExecutor: "native-peer",
      scrollExecutor: { wheel: "native-peer", key: "native-peer", reveal: "native-peer" },
    });
    const root = new WidgetNode("row");
    const left = new WidgetNode("column");
    let presses = 0;
    const button = new WidgetNode("button").onPressEvent(() => {
      presses++;
      if (presses === 1) {
        left.remove(button);
        left.append(button);
      }
    });
    root.append(left);
    left.append(button);
    const mounted = root.mount(renderer, "desktop");
    const nativeProgrammatic = (operation: number) => ({
      type: "button-native-activation" as const,
      id: button.id,
      operation,
      cause: "programmatic" as const,
      sample: {
        button: 0,
        clientX: 0,
        clientY: 0,
        clickCount: 1,
        bounds: { left: 0, top: 0, right: 1, bottom: 1, width: 1, height: 1 },
        modifiers: { shift: false, alt: false, ctrl: false, meta: false },
      },
    });

    button.activate();
    expect(renderer.mounts[0].inputs.button(nativeProgrammatic(1))).toMatchObject({
      response: { type: "ignored" },
      nativeDefault: "suppress",
    });
    button.activate();
    expect(renderer.mounts[0].inputs.button(nativeProgrammatic(2))).toMatchObject({
      response: { type: "ignored" },
      nativeDefault: "allow",
    });
    expect(presses).toBe(2);
    mounted.dispose();
  });

  test("native Button observations allow default after an unrelated sibling update", () => {
    const renderer = new RecordingRenderer({
      keyboardDelivery: "direct",
      tabExecutor: "native-peer",
      buttonExecutor: { pointer: "native-peer", key: "native-peer", programmatic: "native-peer" },
      checkExecutor: sharedCheckExecutor,
      sliderExecutor: { pointer: "shared", key: "shared" },
      editingExecutor: "native-peer",
      scrollExecutor: { wheel: "native-peer", key: "native-peer", reveal: "native-peer" },
    });
    const root = new WidgetNode("column");
    const status = new WidgetNode("column");
    const button = new WidgetNode("button").onPressEvent(() => {
      status.append(new WidgetNode("text"));
    });
    root.append(button).append(status);
    const mounted = root.mount(renderer, "desktop");
    button.activate();
    expect(
      renderer.mounts[0].inputs.button({
        type: "button-native-activation",
        id: button.id,
        operation: 1,
        cause: "programmatic",
        sample: {
          button: 0,
          clientX: 0,
          clientY: 0,
          clickCount: 1,
          bounds: { left: 0, top: 0, right: 1, bottom: 1, width: 1, height: 1 },
          modifiers: { shift: false, alt: false, ctrl: false, meta: false },
        },
      }),
    ).toMatchObject({ response: { type: "ignored" }, nativeDefault: "allow" });
    mounted.dispose();
  });

  test("shared Tab and Shift-Tab traverse Buttons and migrated checks", () => {
    const renderer = new RecordingRenderer();
    const first = new WidgetNode("button");
    const check = new WidgetNode("checkbox");
    const last = new WidgetNode("button");
    const root = new WidgetNode("column").append(first).append(check).append(last);
    const mounted = root.mount(renderer, "desktop");
    mounted.selectInputLead(true);
    const tab = (shift: boolean) =>
      renderer.mounts[0].inputs.key({
        kind: "down",
        key: "Tab",
        code: "Tab",
        keyCode: 9,
        location: 0,
        repeat: false,
        shift,
        alt: false,
        ctrl: false,
        meta: false,
        inText: false,
        composing: false,
        preventDefault() {},
        consume() {},
      });

    expect(tab(false)).toMatchObject({ handled: true, nativeDefault: "suppress" });
    expect(renderer.commands.at(-1)).toMatchObject({ type: "focus", id: first.id });
    renderer.mounts[0].inputs.observeFocus({ id: first.id, focused: true });
    tab(false);
    expect(renderer.commands.at(-1)).toMatchObject({ type: "focus", id: check.id });
    renderer.mounts[0].inputs.observeFocus({ id: check.id, focused: true });
    tab(true);
    expect(renderer.commands.at(-1)).toMatchObject({ type: "focus", id: first.id });
    mounted.dispose();
  });

  // A control may declare `tabKey: "input"` — it consumes an unmodified Tab
  // as editing input (indent / accept a completion) — and shared focus policy
  // then does not execute traversal while it holds focus. Escape-then-Tab is
  // the escape route that keeps focus from being trapped.
  const tabKeyFixture = () => {
    const renderer = new RecordingRenderer();
    const editor = new WidgetNode("code-editor").control({ tabKey: "input" });
    const first = new WidgetNode("button");
    const last = new WidgetNode("button");
    const root = new WidgetNode("column").append(editor).append(first).append(last);
    const mounted = root.mount(renderer, "desktop");
    mounted.selectInputLead(true);
    const press = (key: string, options: { shift?: boolean; ctrl?: boolean } = {}) =>
      renderer.mounts[0].inputs.key({
        kind: "down",
        key,
        code: key === "Tab" ? "Tab" : key,
        keyCode: key === "Tab" ? 9 : 0,
        location: 0,
        repeat: false,
        shift: options.shift ?? false,
        alt: false,
        ctrl: options.ctrl ?? false,
        meta: false,
        inText: true,
        composing: false,
        preventDefault() {},
        consume() {},
      });
    renderer.mounts[0].inputs.observeFocus({ id: editor.id, focused: true });
    return { renderer, editor, first, last, mounted, press };
  };

  test("a control declaring tabKey input keeps shared Tab traversal from running", () => {
    const { renderer, editor, mounted, press } = tabKeyFixture();
    const before = renderer.commands.length;
    expect(press("Tab")).toMatchObject({ handled: true, nativeDefault: "allow" });
    expect(press("Tab", { shift: true })).toMatchObject({ handled: true, nativeDefault: "allow" });
    expect(
      renderer.keyDefaults.map(({ id, sample }) => ({ id, key: sample.key, shift: sample.shift })),
    ).toEqual([
      { id: editor.id, key: "Tab", shift: false },
      { id: editor.id, key: "Tab", shift: true },
    ]);
    // No focus command was issued: the key belongs to the control's own executor.
    expect(renderer.commands.slice(before).filter((c) => c.type === "focus")).toEqual<unknown>([]);
    mounted.dispose();
  });

  test("an editor re-parented under its root keeps taking input from its live surface", () => {
    const renderer = new RecordingRenderer();
    const editor = new CodeEditor();
    const first = new WidgetNode("column").append(editor);
    const second = new WidgetNode("column");
    const root = new WidgetNode("column").append(first).append(second);
    const mounted = root.mount(renderer, "desktop");
    const inputs = renderer.mounts[0].inputs;
    const before = inputs.editing(editor.id, { input: { type: "read" } });
    // A document tab moved to another split group: the same editor, a new
    // attachment, and its surface still holds the session it was given.
    second.append(editor);
    expect(() =>
      inputs.editing(editor.id, { session: before.session, input: { type: "read" } }),
    ).not.toThrow();
    mounted.dispose();
  });

  test("an editor's undo history survives a move to another group or window", () => {
    const renderer = new RecordingRenderer();
    const editor = new CodeEditor();
    const first = new WidgetNode("column").append(editor);
    const second = new WidgetNode("column");
    const root = new WidgetNode("column").append(first).append(second);
    const mounted = root.mount(renderer, "desktop");
    const inputs = () => {
      const mountedTree = renderer.mounts.at(-1);
      if (!mountedTree) throw new Error("Expected a mounted editor tree");
      return mountedTree.inputs;
    };
    const type = (text: string) => inputs().editing(editor.id, { input: { type: "text", text } });
    const undo = () =>
      inputs().editing(editor.id, { input: { type: "command", action: { type: "undo" } } });
    type("one");
    // Split into another group: a new attachment under the same root.
    second.append(editor);
    expect(undo().document).toBe("");
    type("two");
    // Torn off into another window: another root takes the same editor.
    const otherRoot = new WidgetNode("column");
    const other = otherRoot.mount(renderer, "desktop");
    otherRoot.append(editor);
    expect(undo().document).toBe("");
    other.dispose();
    mounted.dispose();
  });

  test("session Tab focus mode changes shared traversal without changing authored tab policy", () => {
    const renderer = new RecordingRenderer();
    const editor = new CodeEditor();
    const next = new WidgetNode("button");
    const root = new WidgetNode("column").append(editor).append(next);
    const mounted = root.mount(renderer, "desktop");
    mounted.selectInputLead(true);
    const inputs = renderer.mounts[0].inputs;
    inputs.observeFocus({ id: editor.id, focused: true });
    inputs.editing(editor.id, {
      input: {
        type: "key",
        key: "m",
        platform: "other",
        modifiers: { ctrl: true, meta: false, alt: false, shift: false },
      },
    });
    const sample = {
      kind: "down" as const,
      key: "Tab",
      code: "Tab",
      keyCode: 9,
      location: 0,
      repeat: false,
      shift: false,
      alt: false,
      ctrl: false,
      meta: false,
      inText: true,
      composing: false,
      preventDefault() {},
      consume() {},
    };
    expect(inputs.key(sample)).toMatchObject({ handled: true, nativeDefault: "suppress" });
    expect(renderer.commands.filter((c) => c.type === "focus").at(-1)).toMatchObject({
      id: next.id,
    });
    expect(widgetKernel(editor).state.control.tabKey).toBe("input");
    mounted.dispose();
  });

  test("Tab selects a single-line value only after current focus confirmation", () => {
    for (const outcome of ["confirmed", "pending", "rejected", "detached"] as const) {
      const renderer = new RecordingRenderer();
      const first = new WidgetNode("button");
      const field = new WidgetNode("text-field").control({ value: "suggested", focusStop: true });
      const root = new WidgetNode("column").append(first).append(field);
      const mounted = root.mount(renderer, "desktop");
      mounted.selectInputLead(true);
      const inputs = renderer.mounts[0].inputs;
      inputs.observeFocus({ id: first.id, focused: true });
      renderer.focusOutcome = outcome === "detached" ? "pending" : outcome;
      inputs.key({
        kind: "down",
        key: "Tab",
        code: "Tab",
        keyCode: 9,
        location: 0,
        repeat: false,
        shift: false,
        alt: false,
        ctrl: false,
        meta: false,
        inText: false,
        composing: false,
        preventDefault() {},
        consume() {},
      });
      const selections = () => renderer.commands.filter((c) => c.type === "set-text-selection");
      if (outcome !== "confirmed") expect(selections()).toEqual([]);
      if (outcome === "pending" || outcome === "detached") {
        const pendingFocusRequest = renderer.focusRequests.at(-1);
        if (!pendingFocusRequest) throw new Error("Expected a pending renderer focus request");
        const token = pendingFocusRequest.token;
        if (outcome === "detached") root.remove(field);
        inputs.resolveFocus(token, true);
      }
      expect(selections()).toEqual(
        outcome === "confirmed" || outcome === "pending"
          ? [{ type: "set-text-selection", id: field.id, selection: { start: 0, end: 9 } }]
          : [],
      );
      mounted.dispose();
    }
  });

  test("Escape then Tab is the escape route out of a tabKey input control", () => {
    const { renderer, first, mounted, press } = tabKeyFixture();
    press("Escape");
    expect(press("Tab")).toMatchObject({ handled: true, nativeDefault: "suppress" });
    expect(renderer.commands.at(-1)).toMatchObject({ type: "focus", id: first.id });
    mounted.dispose();
  });

  test("the escape route is spent by one Tab and is not disarmed by a modifier", () => {
    const { renderer, first, mounted, press } = tabKeyFixture();
    press("Escape");
    // Shift's own keydown must stay transparent or a Shift+Tab escape could
    // never be typed.
    press("Shift");
    expect(press("Tab", { shift: true })).toMatchObject({ nativeDefault: "suppress" });
    expect(renderer.commands.at(-1)).toMatchObject({ type: "focus" });
    renderer.mounts[0].inputs.observeFocus({ id: first.id, focused: false });
    const spent = renderer.commands.length;
    // Focus never actually left, so the control still owns the key — and the
    // window closed with the Tab that used it.
    expect(press("Tab")).toMatchObject({ handled: true, nativeDefault: "allow" });
    expect(renderer.commands.slice(spent).filter((c) => c.type === "focus")).toEqual<unknown>([]);
    mounted.dispose();
  });

  test("an ordinary keypress closes the escape window", () => {
    const { renderer, mounted, press } = tabKeyFixture();
    press("Escape");
    press("a");
    const before = renderer.commands.length;
    expect(press("Tab")).toMatchObject({ handled: true, nativeDefault: "allow" });
    expect(renderer.commands.slice(before).filter((c) => c.type === "focus")).toEqual<unknown>([]);
    mounted.dispose();
  });

  test("a press closes the escape window even without a focus change", () => {
    const { renderer, editor, mounted, press } = tabKeyFixture();
    press("Escape");
    renderer.mounts[0].events({
      type: "pointer",
      id: editor.id,
      phase: "down",
      pointerId: 1,
      pointerType: "mouse",
      primary: true,
      button: 0,
      buttons: 1,
      clientX: 0,
      clientY: 0,
      movementX: 0,
      movementY: 0,
      pressure: 0.5,
      bounds: { left: 0, top: 0, right: 1, bottom: 1, width: 1, height: 1 },
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    });
    const before = renderer.commands.length;
    expect(press("Tab")).toMatchObject({ handled: true, nativeDefault: "allow" });
    expect(renderer.commands.slice(before).filter((c) => c.type === "focus")).toEqual<unknown>([]);
    mounted.dispose();
  });

  test("a Tab chord always traverses, even out of a tabKey input control", () => {
    const { renderer, first, mounted, press } = tabKeyFixture();
    expect(press("Tab", { ctrl: true })).toMatchObject({ nativeDefault: "suppress" });
    expect(renderer.commands.at(-1)).toMatchObject({ type: "focus", id: first.id });
    mounted.dispose();
  });

  test("controls that do not declare tabKey input traverse as before", () => {
    const renderer = new RecordingRenderer();
    const editor = new WidgetNode("code-editor");
    const first = new WidgetNode("button");
    const last = new WidgetNode("button");
    const root = new WidgetNode("column").append(editor).append(first).append(last);
    const mounted = root.mount(renderer, "desktop");
    mounted.selectInputLead(true);
    renderer.mounts[0].inputs.observeFocus({ id: first.id, focused: true });
    const result = renderer.mounts[0].inputs.key({
      kind: "down",
      key: "Tab",
      code: "Tab",
      keyCode: 9,
      location: 0,
      repeat: false,
      shift: false,
      alt: false,
      ctrl: false,
      meta: false,
      inText: false,
      composing: false,
      preventDefault() {},
      consume() {},
    });
    expect(result).toMatchObject({ handled: true, nativeDefault: "suppress" });
    expect(renderer.commands.at(-1)).toMatchObject({ type: "focus", id: last.id });
    mounted.dispose();
  });

  test("a tabKey input control does not widen its root's traversal ring", () => {
    // Modal containment: each mounted root traverses only its own stops, and
    // declaring tabKey input on one control must not change that.
    const rendererA = new RecordingRenderer();
    const rendererB = new RecordingRenderer();
    const outside = new WidgetNode("button");
    const rootA = new WidgetNode("column").append(outside);
    const editor = new WidgetNode("code-editor").control({ tabKey: "input" });
    const insideFirst = new WidgetNode("button");
    const insideLast = new WidgetNode("button");
    const rootB = new WidgetNode("column").append(editor).append(insideFirst).append(insideLast);
    const mountA = rootA.mount(rendererA, "desktop");
    const mountB = rootB.mount(rendererB, "modal");
    mountB.selectInputLead(true);
    rendererB.mounts[0].inputs.observeFocus({ id: editor.id, focused: true });
    const tab = () =>
      rendererB.mounts[0].inputs.key({
        kind: "down",
        key: "Tab",
        code: "Tab",
        keyCode: 9,
        location: 0,
        repeat: false,
        shift: false,
        alt: false,
        ctrl: false,
        meta: false,
        inText: true,
        composing: false,
        preventDefault() {},
        consume() {},
      });
    rendererB.mounts[0].inputs.key({
      kind: "down",
      key: "Escape",
      code: "Escape",
      keyCode: 27,
      location: 0,
      repeat: false,
      shift: false,
      alt: false,
      ctrl: false,
      meta: false,
      inText: true,
      composing: false,
      preventDefault() {},
      consume() {},
    });
    tab();
    expect(rendererB.commands.at(-1)).toMatchObject({ type: "focus", id: insideFirst.id });
    expect(rendererA.commands.filter((c) => c.type === "focus")).toEqual<unknown>([]);
    mountB.dispose();
    mountA.dispose();
  });

  // One physical key must reach shared policy exactly once. #972 mounted app
  // windows with a "direct" renderer into the desktop environment whose
  // broker already routes every key into the same scope, so a key the broker
  // pass did not consume was routed a second time by the renderer's own tree
  // listener (one Tab advanced two stops; every keyup reached widgets twice).
  const brokerRenderer = () =>
    new RecordingRenderer({ ...new RecordingRenderer().inputConfig, keyboardDelivery: "broker" });
  const physicalKey = (key: string, kind: "down" | "up" = "down"): KeyInput => ({
    kind,
    key,
    code: key,
    keyCode: key === "Tab" ? 9 : 0,
    location: 0,
    repeat: false,
    shift: false,
    alt: false,
    ctrl: false,
    meta: false,
    inText: false,
    composing: false,
    preventDefault() {},
    consume() {},
  });

  test("one physical Tab through the environment broker traverses exactly one stop", () => {
    const { environment, keyboard } = recordingEnvironment();
    const renderer = brokerRenderer();
    const first = new WidgetNode("button");
    const second = new WidgetNode("button");
    const third = new WidgetNode("button");
    const root = new WidgetNode("column").append(first).append(second).append(third);
    const mounted = root.mount(renderer, "window", environment);
    mounted.selectInputLead(true);
    renderer.mounts[0].inputs.observeFocus({ id: first.id, focused: true });
    const before = renderer.commands.length;
    keyboard.dispatch(physicalKey("Tab"));
    keyboard.dispatch(physicalKey("Tab", "up"));
    expect(renderer.commands.slice(before).filter((c) => c.type === "focus")).toEqual<unknown>([
      expect.objectContaining({ type: "focus", id: second.id }),
    ]);
    mounted.dispose();
    environment.dispose();
  });

  test("a direct-delivery root cannot share a broker-routed environment", () => {
    const { environment } = recordingEnvironment();
    const brokered = new WidgetNode("column").mount(brokerRenderer(), "desktop", environment);
    // A second dispatcher into the same scope would route every key twice.
    expect(() =>
      new WidgetNode("column").mount(new RecordingRenderer(), "window", environment),
    ).toThrow("would dispatch every key a second time");
    brokered.dispose();
    environment.dispose();
  });

  test("a broker root cannot join an environment already delivered directly", () => {
    const { environment } = recordingEnvironment();
    const direct = environment.mount(new WidgetNode("column"));
    expect(() => new WidgetNode("column").mount(brokerRenderer(), "desktop", environment)).toThrow(
      "would dispatch every key a second time",
    );
    direct.dispose();
    environment.dispose();
  });

  // A capability widget whose focusable native peer is private to the
  // renderer (a code editor's content element) declares itself a focus stop
  // in shared policy.
  const focusStopFixture = () => {
    const renderer = new RecordingRenderer();
    const before = new WidgetNode("button");
    const editor = new WidgetNode("code-editor").control({ focusStop: true, tabKey: "input" });
    const after = new WidgetNode("button");
    const root = new WidgetNode("column").append(before).append(editor).append(after);
    const mounted = root.mount(renderer, "desktop");
    mounted.selectInputLead(true);
    const press = (key: string, shift = false) =>
      renderer.mounts[0].inputs.key({ ...physicalKey(key), shift, inText: key !== "Tab" });
    return { renderer, before, editor, after, mounted, press };
  };

  test("a declared focus stop is reached by Tab and Shift+Tab in document order", () => {
    const { renderer, before, editor, after, mounted, press } = focusStopFixture();
    renderer.mounts[0].inputs.observeFocus({ id: before.id, focused: true });
    expect(press("Tab")).toMatchObject({ handled: true, nativeDefault: "suppress" });
    expect(renderer.commands.at(-1)).toMatchObject({ type: "focus", id: editor.id });
    renderer.mounts[0].inputs.observeFocus({ id: after.id, focused: true });
    press("Tab", true);
    expect(renderer.commands.at(-1)).toMatchObject({ type: "focus", id: editor.id });
    mounted.dispose();
  });

  test("a focus observation on a declared stop moves logical focus there", () => {
    // Clicking into the editor is observed, not requested: the next
    // Escape-then-Tab must leave from the editor to its neighbour.
    const { renderer, editor, after, mounted, press } = focusStopFixture();
    renderer.mounts[0].inputs.observeFocus({ id: editor.id, focused: true });
    press("Escape");
    press("Tab");
    expect(renderer.commands.at(-1)).toMatchObject({ type: "focus", id: after.id });
    mounted.dispose();
  });

  test("Tab stops come from widget kinds and semantics, not the renderer", () => {
    // #1504: the kernel derives every stop itself, so a renderer with no
    // native focus model (Skia) reaches the same widgets as the DOM.
    const renderer = new RecordingRenderer();
    const first = new WidgetNode("button");
    const field = new WidgetNode("text-field");
    const area = new WidgetNode("text-area");
    const select = new WidgetNode("box").semantics({
      role: "button",
      focusable: true,
      tabIndex: 0,
    });
    const link = new WidgetNode("link").content({
      text: "Yore",
      linkHref: "https://yore.computer/",
    });
    const list = new WidgetNode("list").semantics({ role: "listbox", focusable: true });
    const indexed = new WidgetNode("box").semantics({ tabIndex: 0 });
    const player = new WidgetNode("media-player")
      .content({ mediaType: "video" })
      .semantics({ focusable: true });
    const skipped = [
      new WidgetNode("box"),
      new WidgetNode("text").content({ text: "Label" }),
      new WidgetNode("box").semantics({ tabIndex: -1, focusable: false }),
      new WidgetNode("tree").semantics({ role: "tree", focusable: true, tabIndex: -1 }),
      new WidgetNode("text-field").semantics({ disabled: true }),
      new WidgetNode("text-field").semantics({ focusable: false }),
      // A decode surface has no chrome; MediaControls supplies its Tab stops.
      new WidgetNode("media-player").content({ mediaType: "video" }),
    ];
    const last = new WidgetNode("button");
    const stops = [first, field, area, select, link, list, indexed, player, last];
    const root = new WidgetNode("column");
    for (const node of [...stops.slice(0, -1), ...skipped, last]) root.append(node);
    const mounted = root.mount(renderer, "desktop");
    mounted.selectInputLead(true);
    const inputs = renderer.mounts[0].inputs;
    inputs.observeFocus({ id: first.id, focused: true });
    const reached: WidgetId[] = [first.id];
    for (let step = 1; step < stops.length; step++) {
      inputs.key(physicalKey("Tab"));
      const command = renderer.commands.at(-1);
      const focusedId = command?.type === "focus" ? command.id : null;
      if (focusedId === null) throw new Error("Tab did not focus");
      reached.push(focusedId);
      inputs.observeFocus({ id: focusedId, focused: true });
    }
    expect(reached).toEqual(stops.map((node) => node.id));
    mounted.dispose();
  });

  test("an undeclared capability widget is not a traversal stop", () => {
    const renderer = new RecordingRenderer();
    const before = new WidgetNode("button");
    const surface = new WidgetNode("code-editor");
    const after = new WidgetNode("button");
    const root = new WidgetNode("column").append(before).append(surface).append(after);
    const mounted = root.mount(renderer, "desktop");
    mounted.selectInputLead(true);
    renderer.mounts[0].inputs.observeFocus({ id: before.id, focused: true });
    renderer.mounts[0].inputs.key(physicalKey("Tab"));
    expect(renderer.commands.at(-1)).toMatchObject({ type: "focus", id: after.id });
    mounted.dispose();
  });

  test("shared-scope Tab order is stable across roots and one radio representative", () => {
    const scope = createSemanticGroupScope();
    const buttonA = new WidgetNode("button");
    const radioA = new WidgetNode("radio").control({ group: "g", checked: false });
    const radioB = new WidgetNode("radio").control({ group: "g", checked: true });
    const buttonB = new WidgetNode("button");
    const rendererA = new RecordingRenderer();
    const rendererB = new RecordingRenderer();
    const mountA = new WidgetNode("column")
      .append(buttonA)
      .append(radioA)
      .mount(rendererA, "a", undefined, { semanticGroupScope: scope });
    const mountB = new WidgetNode("column")
      .append(radioB)
      .append(buttonB)
      .mount(rendererB, "b", undefined, { semanticGroupScope: scope });
    const key = (renderer: RecordingRenderer, shift: boolean) =>
      renderer.mounts[0].inputs.key({
        kind: "down",
        key: "Tab",
        code: "Tab",
        keyCode: 9,
        location: 0,
        repeat: false,
        shift,
        alt: false,
        ctrl: false,
        meta: false,
        inText: false,
        composing: false,
        preventDefault() {},
        consume() {},
      });
    rendererA.mounts[0].inputs.observeFocus({ id: buttonA.id, focused: true });
    key(rendererA, false);
    expect(rendererB.commands.at(-1)).toMatchObject({ type: "focus", id: radioB.id });
    rendererB.mounts[0].inputs.observeFocus({ id: radioB.id, focused: true });
    key(rendererB, false);
    expect(rendererB.commands.at(-1)).toMatchObject({ type: "focus", id: buttonB.id });
    rendererB.mounts[0].inputs.observeFocus({ id: buttonB.id, focused: true });
    key(rendererB, true);
    expect(rendererB.commands.at(-1)).toMatchObject({ type: "focus", id: radioB.id });
    rendererB.mounts[0].inputs.observeFocus({ id: radioB.id, focused: true });
    key(rendererB, true);
    expect(rendererA.commands.at(-1)).toMatchObject({ type: "focus", id: buttonA.id });
    mountB.dispose();
    mountA.dispose();
  });

  test("radio arrows wait for matching confirmed focus and suppress host fallback", () => {
    const first = new WidgetNode("radio").control({ group: "g", checked: true });
    const second = new WidgetNode("radio").control({ group: "g", checked: false });
    const renderer = new RecordingRenderer();
    const mounted = new WidgetNode("column").append(first).append(second).mount(renderer, "radios");
    const inputs = renderer.mounts[0].inputs;
    inputs.observeFocus({ id: first.id, focused: true });
    const arrow = () =>
      inputs.key({
        kind: "down",
        key: "ArrowRight",
        code: "ArrowRight",
        keyCode: 39,
        location: 0,
        repeat: false,
        shift: false,
        alt: false,
        ctrl: false,
        meta: false,
        inText: false,
        composing: false,
        preventDefault() {},
        consume() {},
      });
    renderer.focusOutcome = "rejected";
    expect(arrow()).toMatchObject({ handled: true, nativeDefault: "suppress" });
    expect(second.state.control.checked).toBe(false);
    renderer.focusOutcome = "pending";
    arrow();
    const request = renderer.focusRequests.at(-1);
    if (!request) throw new Error("Expected a renderer focus request");
    expect(second.state.control.checked).toBe(false);
    inputs.resolveFocus(request.token, true);
    expect(second.state.control.checked).toBe(true);
    first.control({ checked: true });
    second.control({ checked: false, group: "g" });
    inputs.observeFocus({ id: first.id, focused: true });
    arrow();
    const stale = renderer.focusRequests.at(-1);
    if (!stale) throw new Error("Expected a renderer focus request");
    second.control({ group: "other" });
    inputs.resolveFocus(stale.token, true);
    expect(first.state.control.checked).toBe(true);
    expect(second.state.control.checked).toBe(false);
    mounted.dispose();
  });

  test("radio arrows preserve stop-only and reject reentrant confirmed focus", () => {
    let keyResponse: WidgetEventResponse = { type: "stop-propagation" };
    const first = new WidgetNode("radio")
      .control({ group: "g", checked: true })
      .onKeyEvent(() => keyResponse);
    const third = new WidgetNode("button");
    const second = new WidgetNode("radio")
      .control({ group: "g", checked: false })
      .onFocusEvent(({ focused }) => {
        if (focused) third.focus();
      });
    const renderer = new RecordingRenderer();
    renderer.focusOutcome = "confirmed";
    const mounted = new WidgetNode("column")
      .append(first)
      .append(second)
      .append(third)
      .mount(renderer, "radios");
    const inputs = renderer.mounts[0].inputs;
    inputs.observeFocus({ id: first.id, focused: true });
    const arrow = () =>
      inputs.key({
        kind: "down",
        key: "ArrowRight",
        code: "ArrowRight",
        keyCode: 39,
        location: 0,
        repeat: false,
        shift: false,
        alt: false,
        ctrl: false,
        meta: false,
        inText: false,
        composing: false,
        preventDefault() {},
        consume() {},
      });
    expect(arrow()).toMatchObject({
      handled: true,
      nativeDefault: "suppress",
      response: { type: "stop-propagation" },
    });
    expect(first.state.control.checked).toBe(true);
    expect(second.state.control.checked).toBe(false);

    inputs.observeFocus({ id: first.id, focused: true });
    const focusRequestCount = renderer.focusRequests.length;
    keyResponse = { type: "prevent-default" };
    expect(arrow()).toMatchObject({
      handled: true,
      nativeDefault: "suppress",
      response: { type: "prevent-default" },
    });
    expect(renderer.focusRequests).toHaveLength(focusRequestCount);
    expect(second.state.control.checked).toBe(false);
    mounted.dispose();
  });

  test("radio arrows activate through press cancellation and authored peer reconciliation", () => {
    let mode: "prevent" | "peer" = "prevent";
    const pressChecked: boolean[] = [];
    const first = new WidgetNode("radio").control({ group: "g", checked: true });
    const third = new WidgetNode("radio").control({ group: "g", checked: false });
    const second = new WidgetNode("radio")
      .control({ group: "g", checked: false })
      .onPressEvent(() => {
        pressChecked.push(second.state.control.checked ?? false);
        if (mode === "prevent") return { type: "prevent-default" };
        third.control({ checked: true });
      });
    const renderer = new RecordingRenderer();
    renderer.focusOutcome = "confirmed";
    const mounted = new WidgetNode("column")
      .append(first)
      .append(second)
      .append(third)
      .mount(renderer, "radios");
    const inputs = renderer.mounts[0].inputs;
    const arrow = () =>
      inputs.key({
        kind: "down",
        key: "ArrowRight",
        code: "ArrowRight",
        keyCode: 39,
        location: 0,
        repeat: false,
        shift: false,
        alt: false,
        ctrl: false,
        meta: false,
        inText: false,
        composing: false,
        preventDefault() {},
        consume() {},
      });
    inputs.observeFocus({ id: first.id, focused: true });
    arrow();
    expect(pressChecked).toEqual([false]);
    expect(first.state.control.checked).toBe(true);
    expect(second.state.control.checked).toBe(false);

    mode = "peer";
    inputs.observeFocus({ id: first.id, focused: true });
    arrow();
    expect(pressChecked).toEqual([false, false]);
    expect(second.state.control.checked).toBe(false);
    expect(third.state.control.checked).toBe(true);
    mounted.dispose();
  });

  test("shared pointer activation preserves pointer response when press is ignored", () => {
    let pointerResponse: { type: "stop-propagation" } | { type: "consume" } = {
      type: "stop-propagation",
    };
    const button = new WidgetNode("button").onPointerEvent((event) =>
      event.phase === "up" ? pointerResponse : undefined,
    );
    const renderer = new RecordingRenderer();
    const mounted = button.mount(renderer, "desktop");
    const pointer = (phase: "down" | "up", operation: number) => ({
      type: "button-pointer" as const,
      id: button.id,
      operation,
      phase,
      inside: true,
      sample: {
        pointerId: 1,
        pointerType: "mouse" as const,
        primary: true,
        button: 0,
        buttons: 1,
        clientX: 1,
        clientY: 1,
        movementX: 0,
        movementY: 0,
        pressure: 0.5,
        bounds: { left: 0, top: 0, right: 2, bottom: 2, width: 2, height: 2 },
        modifiers: { shift: false, alt: false, ctrl: false, meta: false },
      },
    });
    renderer.mounts[0].inputs.button(pointer("down", 1));
    expect(renderer.mounts[0].inputs.button(pointer("up", 1))).toMatchObject({
      response: { type: "stop-propagation" },
      nativeDefault: "suppress",
    });
    pointerResponse = { type: "consume" };
    renderer.mounts[0].inputs.button(pointer("down", 2));
    expect(renderer.mounts[0].inputs.button(pointer("up", 2))).toMatchObject({
      response: { type: "consume" },
      nativeDefault: "suppress",
    });
    mounted.dispose();
  });

  test("detach and reinsert retires a held shared Space operation", () => {
    let presses = 0;
    const focus: boolean[] = [];
    const button = new WidgetNode("button")
      .onPressEvent(() => presses++)
      .onFocusEvent(({ focused }) => {
        focus.push(focused);
      });
    const left = new WidgetNode("column").append(button);
    const right = new WidgetNode("column");
    const root = new WidgetNode("row").append(left).append(right);
    const renderer = new RecordingRenderer();
    const mounted = root.mount(renderer, "desktop");
    renderer.mounts[0].inputs.observeFocus({ id: button.id, focused: true });
    const space = (kind: "down" | "up") =>
      renderer.mounts[0].inputs.key({
        kind,
        key: " ",
        code: "Space",
        keyCode: 32,
        location: 0,
        repeat: false,
        shift: false,
        alt: false,
        ctrl: false,
        meta: false,
        inText: false,
        composing: false,
        preventDefault() {},
        consume() {},
      });
    space("down");
    right.append(button);
    space("up");
    expect(presses).toBe(0);
    expect(focus).toEqual([true, false]);
    expect(renderer.projectedButtonPressed.at(-1)).toEqual({ id: button.id, pressed: false });
    mounted.dispose();
  });

  test("same-root reparent preserves an unmigrated control's focus route", () => {
    const keys: string[] = [];
    const field = new WidgetNode("text-field").onKeyEvent(({ key }) => {
      keys.push(key);
    });
    const left = new WidgetNode("column").append(field);
    const right = new WidgetNode("column");
    const root = new WidgetNode("row").append(left).append(right);
    const renderer = new RecordingRenderer();
    const mounted = root.mount(renderer, "desktop");
    renderer.mounts[0].inputs.observeFocus({ id: field.id, focused: true });

    right.append(field);
    renderer.mounts[0].inputs.key({
      kind: "down",
      key: "x",
      code: "KeyX",
      keyCode: 88,
      location: 0,
      repeat: false,
      shift: false,
      alt: false,
      ctrl: false,
      meta: false,
      inText: true,
      composing: false,
      preventDefault() {},
      consume() {},
    });
    expect(keys).toEqual(["x"]);
    expect(renderer.focusRequests).toEqual([]);
    mounted.dispose();
  });

  test("detach retires semantic focus before reinsertion and ignores a late host blur", () => {
    const keys: string[] = [];
    const focus: boolean[] = [];
    const renderer = new RecordingRenderer();
    const button = new WidgetNode("button")
      .onKeyEvent(({ key }) => {
        keys.push(key);
      })
      .onFocusEvent(({ focused }) => {
        focus.push(focused);
      });
    const root = new WidgetNode("column").append(button);
    const mounted = root.mount(renderer, "desktop");
    renderer.mounts[0].inputs.observeFocus({ id: button.id, focused: true });
    root.remove(button);
    root.append(button);
    renderer.mounts[0].inputs.observeFocus({ id: button.id, focused: false });
    renderer.mounts[0].inputs.key({
      kind: "down",
      key: "x",
      code: "KeyX",
      keyCode: 88,
      location: 0,
      repeat: false,
      shift: false,
      alt: false,
      ctrl: false,
      meta: false,
      inText: false,
      composing: false,
      preventDefault() {},
      consume() {},
    });
    expect(focus).toEqual([true, false]);
    expect(keys).toEqual([]);
    mounted.dispose();
  });

  test("detach cancels a pending focus result and tolerates reparenting from focus loss", () => {
    const renderer = new RecordingRenderer();
    const root = new WidgetNode("row");
    const left = new WidgetNode("column");
    const right = new WidgetNode("column");
    let gained = 0;
    const button = new WidgetNode("button").onFocusEvent(({ focused }) => {
      if (focused) gained++;
      else {
        button.focus();
        right.append(button);
      }
    });
    root.append(left).append(right);
    left.append(button);
    const mounted = root.mount(renderer, "desktop");

    button.focus();
    const pendingFocusRequest = renderer.focusRequests.at(-1);
    if (!pendingFocusRequest) throw new Error("Expected a pending renderer focus request");
    const pendingToken = pendingFocusRequest.token;
    root.remove(left);
    renderer.mounts[0].inputs.resolveFocus(pendingToken, true);
    expect(gained).toBe(0);

    root.append(left);
    left.append(button);
    renderer.mounts[0].inputs.observeFocus({ id: button.id, focused: true });
    expect(left.remove(button)).toBe(true);
    expect(button.parent).toBe(right);
    expect(left.childNodes).toEqual([]);
    expect(gained).toBe(1);
    mounted.dispose();
  });

  test("reparent aborts safely when focus loss disposes the insertion destination", () => {
    const renderer = new RecordingRenderer();
    const root = new WidgetNode("row");
    const source = new WidgetNode("column");
    const destination = new WidgetNode("column");
    const button = new WidgetNode("button").onFocusEvent(({ focused }) => {
      if (!focused) destination.dispose();
    });
    root.append(source).append(destination);
    source.append(button);
    const mounted = root.mount(renderer, "desktop");
    renderer.mounts[0].inputs.observeFocus({ id: button.id, focused: true });

    expect(() => destination.append(button)).toThrow(/widget \d+ is disposed/);
    expect(button.parent).toBe(source);
    expect(source.childNodes).toEqual([button]);
    expect(destination.lifecycle).toBe("disposed");
    mounted.dispose();
  });

  test("synchronous host focus observation counts as a successful Tab request", () => {
    class SynchronousFocusRenderer extends RecordingRenderer {
      readonly observedFocusIds: Array<WidgetId | null> = [];
      override requestFocus(tree: RecordingTree, request: HostFocusRequest): "confirmed" {
        this.observedFocusIds.push(request.id);
        if (request.id !== null) tree.inputs.observeFocus({ id: request.id, focused: true });
        return "confirmed";
      }
    }
    const renderer = new SynchronousFocusRenderer();
    const first = new WidgetNode("button");
    const second = new WidgetNode("button");
    const root = new WidgetNode("column").append(first).append(second);
    const mounted = root.mount(renderer, "desktop");
    const result = renderer.mounts[0].inputs.key({
      kind: "down",
      key: "Tab",
      code: "Tab",
      keyCode: 9,
      location: 0,
      repeat: false,
      shift: false,
      alt: false,
      ctrl: false,
      meta: false,
      inText: false,
      composing: false,
      preventDefault() {},
      consume() {},
    });
    expect(result).toMatchObject({ handled: true, nativeDefault: "suppress" });
    renderer.mounts[0].inputs.key({
      kind: "down",
      key: "Tab",
      code: "Tab",
      keyCode: 9,
      location: 0,
      repeat: false,
      shift: false,
      alt: false,
      ctrl: false,
      meta: false,
      inText: false,
      composing: false,
      preventDefault() {},
      consume() {},
    });
    expect(renderer.observedFocusIds).toEqual([first.id, second.id]);
    mounted.dispose();
  });

  test("unrelated blur does not cancel another widget's pending focus result", () => {
    const focused: string[] = [];
    const first = new WidgetNode("button").onFocusEvent(({ focused: value }) => {
      if (value) focused.push("first");
    });
    const second = new WidgetNode("button").onFocusEvent(({ focused: value }) => {
      if (value) focused.push("second");
    });
    const root = new WidgetNode("column").append(first).append(second);
    const renderer = new RecordingRenderer();
    const mounted = root.mount(renderer, "desktop");
    second.focus();
    const pendingFocusRequest = renderer.focusRequests.at(-1);
    if (!pendingFocusRequest) throw new Error("Expected a pending renderer focus request");
    const token = pendingFocusRequest.token;
    renderer.mounts[0].inputs.observeFocus({ id: first.id, focused: false });
    renderer.mounts[0].inputs.resolveFocus(token, true);
    expect(focused).toEqual(["second"]);
    mounted.dispose();
  });

  test("retiring the current owner releases only it and preserves pending focus", () => {
    const gained: string[] = [];
    const first = new WidgetNode("button");
    const second = new WidgetNode("button").onFocusEvent(({ focused }) => {
      if (focused) gained.push("second");
    });
    const root = new WidgetNode("column").append(first).append(second);
    const renderer = new RecordingRenderer();
    const mounted = root.mount(renderer, "desktop");
    renderer.mounts[0].inputs.observeFocus({ id: first.id, focused: true });
    second.focus();
    const pendingFocusRequest = renderer.focusRequests.at(-1);
    if (!pendingFocusRequest) throw new Error("Expected a pending renderer focus request");
    const pendingToken = pendingFocusRequest.token;

    root.remove(first);
    expect(renderer.focusRequests.at(-1)).toMatchObject({
      id: null,
      releaseId: first.id,
      focusVisible: false,
    });
    renderer.mounts[0].inputs.resolveFocus(pendingToken, true);
    expect(gained).toEqual(["second"]);
    mounted.dispose();
  });

  test("pending focus success is rejected after its target becomes hidden", () => {
    let focused = false;
    const button = new WidgetNode("button").onFocusEvent(({ focused: value }) => {
      focused = value;
    });
    const renderer = new RecordingRenderer();
    const mounted = button.mount(renderer, "desktop");
    button.focus();
    const pendingFocusRequest = renderer.focusRequests.at(-1);
    if (!pendingFocusRequest) throw new Error("Expected a pending renderer focus request");
    const token = pendingFocusRequest.token;
    button.semantics({ hidden: true });
    renderer.mounts[0].inputs.resolveFocus(token, true);
    expect(focused).toBe(false);
    mounted.dispose();
  });

  test("reentrant focus of a different owner defeats a synchronous stale confirmation", () => {
    const gained: string[] = [];
    const first = new WidgetNode("button").onFocusEvent(({ focused }) => {
      if (focused) gained.push("first");
    });
    const second = new WidgetNode("button").onFocusEvent(({ focused }) => {
      if (focused) gained.push("second");
    });
    class ReentrantFocusRenderer extends RecordingRenderer {
      override requestFocus(tree: RecordingTree, request: HostFocusRequest): "confirmed" {
        tree.inputs.observeFocus({ id: second.id, focused: true });
        return "confirmed";
      }
    }
    const renderer = new ReentrantFocusRenderer();
    const root = new WidgetNode("column").append(first).append(second);
    const mounted = root.mount(renderer, "desktop");
    first.focus();
    expect(gained).toEqual(["second"]);
    mounted.dispose();
  });
});

describe("content generations", () => {
  test("node lookup replaces disposed generation content with a new generation", () => {
    const renderer = new RecordingRenderer();
    const root = new WidgetNode("column");
    const calls: string[] = [];
    root.mount(renderer, "desktop");
    const firstGeneration = root.beginContentGeneration();
    const first = new WidgetNode("text-field").onInputEvent(() => {
      calls.push("first");
    });
    root.append(first);
    renderer.emit({ type: "input", id: first.id, value: "one" });

    firstGeneration();
    expect(renderer.emit({ type: "input", id: first.id, value: "late" })).toEqual({
      type: "ignored",
    });
    root.beginContentGeneration();
    const second = new WidgetNode("text-field").onInputEvent(() => {
      calls.push("second");
    });
    root.append(second);
    renderer.emit({ type: "input", id: second.id, value: "two" });
    expect(calls).toEqual(["first", "second"]);
  });

  test("disposing a generation restores state, children, handlers, and cleanups", () => {
    const renderer = new RecordingRenderer();
    const root = new WidgetNode("column").layout({ mode: "column" });
    root.mount(renderer, "desktop");
    const baseline = root.snapshot();

    const cleanups: string[] = [];
    const dispose = root.beginContentGeneration();
    const child = new WidgetNode("box");
    root.append(child).layout({ mode: "row" }).paint({ opacity: 0.5 });
    root.own(() => cleanups.push("first"));
    root.own(() => cleanups.push("second"));
    const presses: number[] = [];
    root.onInputEvent((event) => {
      presses.push(event.value.length);
      return { type: "consume" };
    });
    expect(root.state.interactions.input).toBe(true);

    dispose();

    expect(root.snapshot()).toEqual(baseline);
    expect(root.lifecycle).toBe("mounted");
    expect(child.lifecycle).toBe("disposed");
    expect(cleanups).toEqual(["second", "first"]);
    expect(renderer.emit({ type: "input", id: root.id, value: "x" })).toEqual({ type: "ignored" });
    expect(presses).toEqual([]);

    // A second generation on the same widget starts from the same baseline.
    root.beginContentGeneration();
    root.append(new WidgetNode("box"));
    expect(root.snapshot().children).toHaveLength(1);
  });

  test("nested generations retire inner marks in either order", () => {
    const root = new WidgetNode("column");
    root.mount(new RecordingRenderer(), "desktop");
    const baseline = root.snapshot();

    const outer = root.beginContentGeneration();
    const a = new WidgetNode("box");
    root.append(a).layout({ mode: "row" });
    const inner = root.beginContentGeneration();
    const afterA = root.snapshot();
    const b = new WidgetNode("box");
    root.append(b).paint({ opacity: 0.25 });

    inner();
    expect(b.lifecycle).toBe("disposed");
    expect(a.lifecycle).toBe("mounted");
    expect(root.snapshot()).toEqual(afterA);

    outer();
    expect(a.lifecycle).toBe("disposed");
    expect(root.snapshot()).toEqual(baseline);

    // Outer first: the inner mark is retired and its dispose is a no-op.
    const outer2 = root.beginContentGeneration();
    root.append(new WidgetNode("box"));
    const inner2 = root.beginContentGeneration();
    const c = new WidgetNode("box");
    root.append(c).paint({ opacity: 0.75 });
    outer2();
    expect(root.snapshot()).toEqual(baseline);
    root.paint({ opacity: 0.1 });
    inner2();
    expect(root.state.paint.opacity).toBe(0.1);
    expect(c.lifecycle).toBe("disposed");
  });

  test("a generation dispose after the widget is disposed is a no-op", () => {
    const root = new WidgetNode("column");
    const dispose = root.beginContentGeneration();
    root.append(new WidgetNode("box"));
    root.dispose();
    expect(() => {
      dispose();
    }).not.toThrow();
  });
});

describe("whenHostServices", () => {
  test("runs at once for a widget already mounted in an environment", () => {
    const { environment, renderer } = recordingEnvironment();
    const root = new WidgetNode("column");
    root.mount(renderer, "root", environment);
    const seen: unknown[] = [];
    widgetKernel(root).whenHostServices((env) => seen.push(env));
    expect(seen).toEqual([environment.hostServices]);
    environment.dispose();
  });

  test("a root mount runs it before the first snapshot, with the environment's services", () => {
    const { environment, renderer } = recordingEnvironment();
    const root = new WidgetNode("column");
    const child = new WidgetNode("box");
    root.append(child);
    const seen: unknown[] = [];
    child.whenHostServices((env) => {
      seen.push(env);
      child.semantics({ label: "restored" });
    });
    expect(seen).toEqual([]);
    root.mount(renderer, "root", environment);
    expect(seen).toEqual([environment.hostServices]);
    // The state the hook set is in the renderer's first picture, not a later patch.
    expect(renderer.mounts[0].root.children[0].state.semantics.label).toBe("restored");
    environment.dispose();
  });

  test("a widget inserted into a mounted tree runs it before its subtree is drawn", () => {
    const { environment, renderer, scheduler } = recordingEnvironment();
    const root = new WidgetNode("column");
    root.mount(renderer, "root", environment);
    const outer = new WidgetNode("box");
    const inner = new WidgetNode("box");
    outer.append(inner);
    let runs = 0;
    inner.whenHostServices((env) => {
      runs++;
      expect(env).toBe(environment.hostServices);
      inner.semantics({ label: "restored" });
    });
    root.append(outer);
    expect(runs).toBe(1);
    scheduler.flush();
    const children = renderer.batches
      .flat()
      .find((patch) => patch.type === "children" && patch.id === root.id);
    expect(
      children?.type === "children" ? children.children[0].children[0].state.semantics.label : null,
    ).toBe("restored");
    environment.dispose();
  });

  test("never runs for a tree mounted without an environment", () => {
    const renderer = new RecordingRenderer();
    const root = new WidgetNode("column");
    const child = new WidgetNode("box");
    root.append(child);
    let runs = 0;
    child.whenHostServices(() => runs++);
    root.mount(renderer, "root");
    root.append(new WidgetNode("box"));
    expect(runs).toBe(0);
  });

  test("a tree with no host reports `absent` once per root it joins, and a host later still resolves", () => {
    const renderer = new RecordingRenderer();
    const root = new WidgetNode("column");
    const child = new WidgetNode("box");
    root.append(child);
    let runs = 0;
    let absent = 0;
    child.whenHostServices(
      () => runs++,
      () => absent++,
    );
    expect(absent).toBe(0); // detached: nothing to say yet
    root.mount(renderer, "root");
    expect(absent).toBe(1);
    // Inserted into a mounted tree with no host: reported at once.
    const late = new WidgetNode("box");
    let lateAbsent = 0;
    late.whenHostServices(
      () => runs++,
      () => lateAbsent++,
    );
    root.append(late);
    expect(lateAbsent).toBe(1);
    // A widget already on such a root reports when it asks.
    let asked = 0;
    widgetKernel(late).whenHostServices(
      () => runs++,
      () => asked++,
    );
    expect(asked).toBe(1);
    expect(runs).toBe(0);
    // Moved onto a hosted root, the waiting hooks still run.
    const { environment, renderer: hosted } = recordingEnvironment();
    const other = new WidgetNode("column");
    other.mount(hosted, "other", environment);
    other.append(child);
    expect(runs).toBe(1);
    expect(absent).toBe(1);
    environment.dispose();
  });

  test("runs once, even when the widget moves to another environment", () => {
    const first = recordingEnvironment();
    const second = recordingEnvironment();
    const a = new WidgetNode("column");
    const b = new WidgetNode("column");
    a.mount(first.renderer, "a", first.environment);
    b.mount(second.renderer, "b", second.environment);
    const child = new WidgetNode("box");
    const seen: unknown[] = [];
    child.whenHostServices((env) => seen.push(env));
    a.append(child);
    b.append(child);
    expect(seen).toEqual([first.environment.hostServices]);
    first.environment.dispose();
    second.environment.dispose();
  });

  test("a disposed widget never runs it", () => {
    const { environment, renderer } = recordingEnvironment();
    const root = new WidgetNode("column");
    const child = new WidgetNode("box");
    let runs = 0;
    child.whenHostServices(() => runs++);
    child.dispose();
    root.append(new WidgetNode("box"));
    root.mount(renderer, "root", environment);
    expect(runs).toBe(0);
    environment.dispose();
  });

  test("a refused root mount keeps its hooks for the retry", () => {
    const rejectedHost = recordingEnvironment();
    const acceptedHost = recordingEnvironment();
    const editor = new WidgetNode("code-editor");
    const seen: unknown[] = [];
    editor.whenHostServices((env) => seen.push(env));
    expect(() =>
      editor.mount(new DomainAdmissionRecordingRenderer(), "rejected", rejectedHost.environment),
    ).toThrow(SkiaCapabilityAdmissionError);
    expect(seen).toEqual([]);
    editor.mount(new RecordingRenderer(), "accepted", acceptedHost.environment);
    expect(seen).toEqual([acceptedHost.environment.hostServices]);
    rejectedHost.environment.dispose();
    acceptedHost.environment.dispose();
  });

  test("during a root mount's hooks, the joining subtree's hostServices answer them", () => {
    const { environment, renderer } = recordingEnvironment();
    const root = new WidgetNode("column");
    const child = new WidgetNode("box");
    root.append(child);
    const stranger = new WidgetNode("box");
    let during: unknown[] = [];
    let given: unknown = null;
    child.whenHostServices((services) => {
      given = services;
      during = [
        widgetKernel(root).hostServices,
        widgetKernel(child).hostServices,
        widgetKernel(stranger).hostServices,
      ];
    });
    root.mount(renderer, "root", environment);
    expect(given).toBe(environment.hostServices);
    expect(during).toEqual([environment.hostServices, environment.hostServices, null]);
    expect(root.environment).toBe(environment);
    // Only while the hooks run.
    expect(widgetKernel(stranger).hostServices).toBeNull();
    environment.dispose();
  });

  test("an environment with no host services attached runs it with none", () => {
    const { environment, renderer } = recordingEnvironment(320, true, { host: null });
    const root = new WidgetNode("column");
    const seen: unknown[] = [];
    root.whenHostServices((services) => seen.push(services));
    root.mount(renderer, "root", environment);
    expect(seen).toEqual([{}]);
    environment.dispose();
  });

  test("hostServices follows the root the widget is in now", () => {
    const first = recordingEnvironment();
    const second = recordingEnvironment();
    const a = new WidgetNode("column");
    const b = new WidgetNode("column");
    a.mount(first.renderer, "a", first.environment);
    b.mount(second.renderer, "b", second.environment);
    const child = new WidgetNode("box");
    expect(widgetKernel(child).hostServices).toBeNull();
    a.append(child);
    expect(widgetKernel(child).hostServices).toBe(first.environment.hostServices);
    b.append(child);
    expect(widgetKernel(child).hostServices).toBe(second.environment.hostServices);
    b.remove(child);
    expect(widgetKernel(child).hostServices).toBeNull();
    first.environment.dispose();
    second.environment.dispose();
  });

  test("a throwing hook is reported; the others run and the insert completes", () => {
    const { environment, renderer, scheduler } = recordingEnvironment();
    const root = new WidgetNode("column");
    root.mount(renderer, "root", environment);
    const first = new WidgetNode("box");
    const second = new WidgetNode("box");
    first.append(second);
    const seen: string[] = [];
    first.whenHostServices(() => {
      seen.push("first");
      throw new Error("boom");
    });
    first.whenHostServices(() => seen.push("first again"));
    second.whenHostServices(() => seen.push("second"));
    const errors: unknown[][] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => void errors.push(args);
    try {
      root.append(first);
    } finally {
      console.error = original;
    }
    expect(seen).toEqual(["first", "first again", "second"]);
    expect(errors.length).toBe(1);
    expect(String(errors[0][0])).toContain("[gui-host]");
    expect(first.parent).toBe(root);
    expect(first.lifecycle).toBe("mounted");
    expect(second.lifecycle).toBe("mounted");
    scheduler.flush();
    const children = renderer.batches
      .flat()
      .find((patch) => patch.type === "children" && patch.id === root.id);
    expect(children?.type === "children" ? children.children.map((c) => c.id) : []).toEqual([
      first.id,
    ]);
    environment.dispose();
  });

  test("a hook run inside a caller's effect does not subscribe that effect", () => {
    const { environment, renderer } = recordingEnvironment();
    const root = new WidgetNode("column");
    root.mount(renderer, "root", environment);
    const read = signal(0);
    let builds = 0;
    const stop = effect(() => {
      builds++;
      const child = new WidgetNode("box");
      child.whenHostServices(() => void read.get());
      root.append(child);
    });
    read.set(1);
    expect(builds).toBe(1);
    stop();
    environment.dispose();
  });

  /** Replay a recording as a retained scene does (Skia's RetainedScene):
   *  every patch must target a node the scene already holds, or one an
   *  earlier children patch in the same batch introduced. */
  function unknownTargets(renderer: RecordingRenderer): string[] {
    const known = new Set<number>();
    const add = (snapshot: RenderSnapshot) => {
      known.add(snapshot.id);
      snapshot.children.forEach(add);
    };
    for (const mount of renderer.mounts) add(mount.root);
    const unknown: string[] = [];
    for (const batch of renderer.batches)
      for (const patch of batch) {
        if (patch.type === "dispose") continue;
        if (!known.has(patch.id)) unknown.push(`${patch.type}:${String(patch.id)}`);
        if (patch.type === "children") patch.children.forEach(add);
      }
    return unknown;
  }

  test("state a hook sets on an inserted subtree never reaches the scene before the subtree", () => {
    const { environment, renderer, scheduler } = recordingEnvironment();
    const root = new WidgetNode("column");
    root.mount(renderer, "root", environment);
    // One insert, and the batched replaceChildren path.
    for (const place of [
      (node: WidgetNode) => root.append(node),
      (node: WidgetNode) => root.replaceChildren([...root.childNodes, node]),
    ]) {
      const outer = new WidgetNode("box");
      const inner = new WidgetNode("box");
      outer.append(inner);
      inner.whenHostServices(() => {
        inner.layout({ grow: 1 });
        outer.semantics({ label: "restored" });
      });
      place(outer);
      scheduler.flush();
      expect(inner.state.layout.grow).toBe(1);
    }
    expect(unknownTargets(renderer)).toEqual([]);
    environment.dispose();
  });

  test("a node removed before its first flush leaves no patches for the scene", () => {
    // Wrench's DesignSurface builds an item wrapper, styles it, then takes
    // it out to wait for its slot, all before the window's first flush; the
    // Skia scene then threw "Patch targets unknown scene node" on Porthole.
    const { environment, renderer, scheduler } = recordingEnvironment();
    const root = new WidgetNode("column");
    root.mount(renderer, "root", environment);
    const parent = new WidgetNode("box");
    const waiting = new WidgetNode("box");
    const inner = new WidgetNode("box");
    waiting.append(inner);
    parent.append(waiting);
    root.append(parent);
    waiting.layout({ grow: 1 }).semantics({ inert: true });
    inner.paint({ pointerEvents: "none" });
    parent.remove(waiting);
    scheduler.flush();
    expect(unknownTargets(renderer)).toEqual([]);
    // Placed again later, it arrives whole with the state set while away.
    root.append(waiting);
    scheduler.flush();
    expect(unknownTargets(renderer)).toEqual([]);
    expect(waiting.state.layout.grow).toBe(1);
    environment.dispose();
  });

  test("a hook that inserts more of the subtree keeps every patch after what introduces it", () => {
    const { environment, renderer, scheduler } = recordingEnvironment();
    const root = new WidgetNode("column");
    root.mount(renderer, "root", environment);
    const outer = new WidgetNode("box");
    outer.whenHostServices(() => {
      const late = new WidgetNode("box");
      const leaf = new WidgetNode("box");
      late.append(leaf);
      leaf.whenHostServices(() => leaf.layout({ grow: 2 }));
      outer.append(late);
      late.layout({ grow: 1 });
    });
    root.append(outer);
    scheduler.flush();
    expect(unknownTargets(renderer)).toEqual([]);
    environment.dispose();
  });

  test("a batch of hook-bearing children queues their parent's list once, not per child", () => {
    const { environment, renderer, scheduler } = recordingEnvironment();
    const root = new WidgetNode("column");
    root.mount(renderer, "root", environment);
    const children = Array.from({ length: 1000 }, () => {
      const child = new WidgetNode("box");
      child.whenHostServices(() => void child.layout({ grow: 1 }));
      return child;
    });
    // Count copies of the parent's child list (a copy per child is quadratic).
    let copies = 0;
    const list = root.childNodes as WidgetNode[] & { slice: WidgetNode[]["slice"] };
    const slice = list.slice;
    list.slice = function (this: WidgetNode[], ...args: Parameters<typeof slice>) {
      copies++;
      return slice.apply(this, args);
    };
    root.replaceChildren(children);
    expect(copies).toBeLessThan(5);
    scheduler.flush();
    expect(unknownTargets(renderer)).toEqual([]);
    expect(children[999].state.layout.grow).toBe(1);
    environment.dispose();
  });

  test("a hook a hook registers during a root mount still runs", () => {
    const { environment, renderer } = recordingEnvironment();
    const root = new WidgetNode("column");
    const seen: string[] = [];
    root.whenHostServices(() => {
      seen.push("outer");
      root.whenHostServices(() => seen.push("inner"));
    });
    root.mount(renderer, "root", environment);
    expect(seen).toEqual(["outer", "inner"]);
    environment.dispose();
  });
});

test("a focus asked for before the widget mounts is given once it mounts", async () => {
  // Mail's paste-pubkey field (a timer ran before its sheet mounted) once
  // took the whole desktop down with "widget is not mounted".
  const field = new WidgetNode("text-field");
  expect(() => field.focus()).not.toThrow();
  const renderer = new RecordingRenderer();
  const mounted = field.mount(renderer, "desktop");
  expect(renderer.commands).toEqual([]);
  await Promise.resolve();
  await Promise.resolve();
  expect(renderer.commands).toEqual([{ type: "focus", id: field.id, preventScroll: false }]);
  mounted.dispose();
});

test("reply-or-discard callbacks preserve identity and precedence while ignoring incidental values", () => {
  const renderer = new RecordingRenderer();
  let fieldReply: unknown;
  let parentReply: unknown;
  const calls: string[] = [];
  const root = new WidgetNode("column").onInputEvent(() => parentReply);
  const field = new WidgetNode("text-field")
    .onInputEvent(() => calls.push("input"))
    .onInputEvent(() => fieldReply);
  const mounted = root.append(field).mount(renderer, "replies");
  const input = () => renderer.emit({ type: "input", id: field.id, value: "typed" });
  for (const incidental of [undefined, {}, { type: "bogus" }, { type: "rich-text-paste" }]) {
    fieldReply = incidental;
    expect(input()).toEqual({ type: "ignored" });
  }
  const reply: WidgetEventResponse = { type: "prevent-default" };
  fieldReply = reply;
  expect(input()).toBe(reply);
  parentReply = { type: "prevent-default" };
  expect(input()).toBe(reply);
  parentReply = { type: "stop-propagation" };
  expect(input()).toEqual({ type: "consume" });
  expect(calls).toHaveLength(7);
  mounted.dispose();
});

describe("removable subscriptions", () => {
  const press = (id: number) => ({
    type: "press" as const,
    id,
    button: 0,
    clientX: 4,
    clientY: 4,
    clickCount: 1,
    bounds: { left: 0, top: 0, right: 8, bottom: 8, width: 8, height: 8 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });

  test("a captured press handler is removed, and so is the press target it declared", () => {
    const renderer = new RecordingRenderer();
    const calls: string[] = [];
    const node = new WidgetNode("span");
    node.mount(renderer, "desktop");
    const sub = captureSubscriptions(() => {
      node.onPressEvent(() => {
        calls.push("press");
      });
    });
    expect(sub.count).toBe(1);
    expect(node.snapshot().state.interactions.press).toBe(true);
    renderer.emit(press(node.id));
    expect(calls).toEqual(["press"]);

    sub.dispose();
    sub.dispose();
    expect(node.snapshot().state.interactions.press).toBeUndefined();
    renderer.emit(press(node.id));
    expect(calls).toEqual(["press"]);
  });

  test("removing one of two handlers keeps the other and the press target", () => {
    const renderer = new RecordingRenderer();
    const calls: string[] = [];
    const node = new WidgetNode("span").onPressEvent(() => {
      calls.push("kept");
    });
    node.mount(renderer, "desktop");
    const sub = captureSubscriptions(() => {
      node.onPressEvent(() => {
        calls.push("removed");
      });
    });
    sub.dispose();
    renderer.emit(press(node.id));
    expect(calls).toEqual(["kept"]);
    expect(node.snapshot().state.interactions.press).toBe(true);
  });

  test("a content generation keeps handlers by identity, not by count", () => {
    const renderer = new RecordingRenderer();
    const calls: string[] = [];
    const node = new WidgetNode("span");
    node.mount(renderer, "desktop");
    const early = captureSubscriptions(() => {
      node.onPressEvent(() => {
        calls.push("early");
      });
    });
    node.onPressEvent(() => {
      calls.push("before mark");
    });
    const generation = node.beginContentGeneration();
    node.onPressEvent(() => {
      calls.push("after mark");
    });
    // Removing a handler from before the mark must not let one added after it survive.
    early.dispose();
    generation();
    renderer.emit(press(node.id));
    expect(calls).toEqual(["before mark"]);
  });

  test("a handler removed during a generation stays removed when it ends", () => {
    const renderer = new RecordingRenderer();
    const node = new WidgetNode("span");
    node.mount(renderer, "desktop");
    const sub = captureSubscriptions(() => {
      node.onPressEvent(() => undefined);
    });
    const generation = node.beginContentGeneration();
    sub.dispose();
    generation();
    expect(node.snapshot().state.interactions.press).toBeUndefined();
  });

  test("removing a drag handler takes back the dragBlock it brought, not one the widget set", () => {
    const node = new WidgetNode("span");
    const sub = captureSubscriptions(() => {
      node.onDragEvent(() => undefined);
    });
    expect(node.snapshot().state.interactions.dragBlock).toBe(true);
    sub.dispose();
    expect(node.snapshot().state.interactions.drag).toBeUndefined();
    expect(node.snapshot().state.interactions.dragBlock).toBeUndefined();

    const blocked = new WidgetNode("span").interactions({ dragBlock: true });
    const again = captureSubscriptions(() => {
      blocked.onDragEvent(() => undefined);
    });
    again.dispose();
    expect(blocked.snapshot().state.interactions.dragBlock).toBe(true);
  });

  test("an onX's own wiring is not the caller's: uncaptured hides it", () => {
    const list = new Listeners<() => void>();
    const sub = captureSubscriptions(() => {
      list.add(() => undefined);
      uncaptured(() => {
        list.add(() => undefined);
      });
    });
    expect(sub.count).toBe(1);
    sub.dispose();
    expect(list.size).toBe(1);
  });

  test("Listeners and HandlerSlot report what they register", () => {
    const list = new Listeners<(n: number) => void>();
    const heard: number[] = [];
    const a = (n: number) => heard.push(n);
    const b = (n: number) => heard.push(n * 10);
    list.add(a);
    const sub = captureSubscriptions(() => {
      list.add(b);
    });
    list.emit(1);
    sub.dispose();
    list.emit(2);
    expect(heard).toEqual([1, 10, 2]);
    expect(list.size).toBe(1);

    const slot = new HandlerSlot<() => string>();
    slot.set(() => "first");
    const second = captureSubscriptions(() => {
      slot.set(() => "second");
    });
    const third = captureSubscriptions(() => {
      slot.set(() => "third");
    });
    // Removing a replaced handler leaves the current one alone.
    second.dispose();
    expect(slot.get()?.()).toBe("third");
    third.dispose();
    expect(slot.get()?.()).toBe("second");
  });

  test("captures nest: an inner capture's registrations are the outer one's too", () => {
    const list = new Listeners<() => void>();
    let inner = captureSubscriptions(() => {});
    const outer = captureSubscriptions(() => {
      list.add(() => {});
      inner = captureSubscriptions(() => {
        list.add(() => {});
      });
    });
    expect(inner.count).toBe(1);
    expect(outer.count).toBe(2);
    outer.dispose();
    expect(list.size).toBe(0);
  });
});

test("a children patch sends a child nothing changed as the snapshot it was", () => {
  const renderer = new RecordingRenderer();
  const leaf = new WidgetNode("text");
  const kept = new WidgetNode("column").append(leaf);
  const other = new WidgetNode("text");
  const root = new WidgetNode("column").append(kept).append(other);
  const mounted = root.mount(renderer, "snapshot-identity");
  const children = () => {
    const patch = renderer.batches.flat().find((each) => each.type === "children");
    if (patch?.type !== "children") throw new Error("no children patch");
    renderer.batches.length = 0;
    return patch.children;
  };
  root.append(new WidgetNode("text"));
  mounted.flush();
  const first = children();
  root.append(new WidgetNode("text"));
  mounted.flush();
  const second = children();
  expect(second[0]).toBe(first[0]);
  expect(second[1]).toBe(first[1]);
  // A change anywhere in a child's subtree makes a new snapshot of it, and
  // of nothing beside it.
  leaf.paint({ opacity: 0.5 });
  root.append(new WidgetNode("text"));
  mounted.flush();
  const third = children();
  expect(third[0]).not.toBe(second[0]);
  expect(third[0]?.children[0]?.state.paint.opacity).toBe(0.5);
  expect(third[1]).toBe(second[1]);
  // So does a change of who its children are.
  kept.append(new WidgetNode("text"));
  root.append(new WidgetNode("text"));
  mounted.flush();
  const fourth = renderer.batches
    .flat()
    .find((each) => each.type === "children" && each.id === root.id);
  if (fourth?.type !== "children") throw new Error("no children patch");
  expect(fourth.children[0]).not.toBe(third[0]);
  expect(fourth.children[0]?.children).toHaveLength(2);
  expect(fourth.children[1]).toBe(third[1]);
  mounted.dispose();
});

test("batched replaceChildren rechecks child parent after cancelInput focus-loss callbacks", () => {
  const renderer = new RecordingRenderer();
  const a = new WidgetNode("button");
  const b = new WidgetNode("button");
  const c = new WidgetNode("button");
  const source = new WidgetNode("column").append(a).append(b).append(c);
  const target = new WidgetNode("column");
  const root = new WidgetNode("column").append(source).append(target);
  const mounted = root.mount(renderer, "replace-children-reparent");
  // Focus-loss during batched removal of [a, b] re-parents `a` into `target`.
  a.onFocusEvent((event) => {
    if (!event.focused) target.append(a);
  });
  renderer.mounts[0].inputs.observeFocus({ id: a.id, focused: true });

  source.replaceChildren([c]);
  expect(a.parent).toBe(target);
  expect(a.lifecycle).toBe("mounted");
  expect(target.childNodes).toEqual([a]);
  expect(b.parent).toBeNull();
  expect(b.lifecycle).toBe("detached");
  expect(source.childNodes).toEqual([c]);
  mounted.dispose();
});

test("root dispose preserves child re-entrant parent disposal and keeps later siblings indexed during cleanups", () => {
  const renderer = new RecordingRenderer();
  const frame = new WidgetNode("box");
  class CascadingChild extends WidgetNode {
    #disposingFrame = false;
    constructor() {
      super("box");
    }
    override dispose(): void {
      if (frame.lifecycle !== "disposed" && !this.#disposingFrame) {
        this.#disposingFrame = true;
        frame.dispose();
        return;
      }
      super.dispose();
    }
  }
  const child = new CascadingChild();
  frame.append(child);
  const mountedFrame = frame.mount(renderer, "reentrant-frame");
  mountedFrame.dispose();
  expect(frame.lifecycle).toBe("disposed");
  expect(child.lifecycle).toBe("disposed");

  const root = new WidgetNode("column");
  const first = new WidgetNode("box");
  const slider = new WidgetNode("slider").control({ min: 0, max: 100, value: 25, step: 1 });
  let updated = false;
  first.own(() => {
    slider.control({ disabled: true });
    updated = true;
  });
  root.append(first).append(slider);
  root.mount(renderer, "sibling-cleanup-slider");
  root.dispose();
  expect(updated).toBe(true);
  expect(root.lifecycle).toBe("disposed");
  expect(first.lifecycle).toBe("disposed");
  expect(slider.lifecycle).toBe("disposed");
});

test("a child whose dispose fails early still lets go of what it holds", () => {
  const calls: string[] = [];
  class FailingChild extends WidgetNode {
    override dispose(): void {
      calls.push("asked");
      throw new Error("too early");
    }
  }
  const root = new WidgetNode("column");
  const child = new FailingChild("box");
  const nested = new WidgetNode("box");
  const sibling = new WidgetNode("box");
  child.own(() => {
    calls.push("child");
  });
  nested.own(() => {
    calls.push("nested");
  });
  sibling.own(() => {
    calls.push("sibling");
  });
  child.append(nested);
  root.append(child).append(sibling);
  root.mount(new RecordingRenderer(), "failing-child");

  expect(() => {
    root.dispose();
  }).toThrow("too early");
  expect(calls).toEqual(["asked", "nested", "child", "sibling"]);
  for (const node of [root, child, nested, sibling]) expect(node.lifecycle).toBe("disposed");
});
