import { beforeEach, describe, expect, test } from "bun:test";
import type {
  RenderCommand,
  RenderPatch,
  RenderResult,
  RetainedRenderer,
  RetainedSnapshot,
} from "../platform/renderer/types.ts";
import {
  RecordingRenderer,
  RetainedKeyedChildren,
  RetainedNode,
  resetRetainedIdsForTest,
} from "./retained.ts";

beforeEach(() => resetRetainedIdsForTest());

describe("retained widget kernel", () => {
  test("construction is renderer-free and mount realizes one complete semantic tree", () => {
    const renderer = new RecordingRenderer();
    const root = new RetainedNode("column").layout({ gap: 8 });
    root.append(new RetainedNode("label").content({ text: "Hello" }));

    expect(renderer.mounts).toHaveLength(0);
    const mounted = root.mount(renderer, "desktop");

    expect(renderer.mounts).toHaveLength(1);
    expect(renderer.mounts[0]).toMatchObject({
      target: "desktop",
      root: {
        id: 1,
        kind: "column",
        state: { layout: { gap: 8 } },
        children: [{ id: 2, kind: "label", state: { content: { text: "Hello" } } }],
      },
    });
    mounted.unmount();
  });

  test("coalesces typed state by area and flushes before commands", () => {
    const renderer = new RecordingRenderer();
    const field = new RetainedNode("text-field");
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

  test("typed widget capabilities flush and issue semantic renderer commands", () => {
    const renderer = new RecordingRenderer();
    const field = new RetainedNode("text-field");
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

  test("routes typed renderer events capture-to-bubble without exposing native events", () => {
    const renderer = new RecordingRenderer();
    const calls: string[] = [];
    const root = new RetainedNode("column")
      .onInputEvent(() => calls.push("root capture"), "capture")
      .onInputEvent(() => {
        calls.push("root bubble");
        return { type: "consume" };
      });
    const field = new RetainedNode("text-field").onInputEvent((event) => {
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

  test("stop-propagation halts retained bubbling without implying prevent-default", () => {
    const renderer = new RecordingRenderer();
    const calls: string[] = [];
    const root = new RetainedNode("row").onPress(() => calls.push("root"));
    const checkbox = new RetainedNode("checkbox").onPress(() => {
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

  test("reparenting and reordering preserve child identity", () => {
    const renderer = new RecordingRenderer();
    const root = new RetainedNode("row");
    const left = new RetainedNode("column");
    const right = new RetainedNode("column");
    const child = new RetainedNode("button");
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
    const root = new RetainedNode("list");
    const row = new RetainedNode("row");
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

  test("keyed reconciliation moves identities and disposes removed scopes once", () => {
    const keyed = new RetainedKeyedChildren<{ id: string }, string>();
    const disposed: string[] = [];
    const make = (value: { id: string }) => ({
      node: new RetainedNode("row"),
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
      "duplicate retained key",
    );
  });

  test("keyed reconciliation updates retained records when values change under a stable key", () => {
    const keyed = new RetainedKeyedChildren<{ id: string; label: string }, string>();
    const updates: string[] = [];
    const first = keyed.reconcile(
      [{ id: "a", label: "Alpha" }],
      (value) => value.id,
      (value) => ({
        node: new RetainedNode("row"),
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
    const root = new RetainedNode("column").own(() => calls.push("root"));
    const child = new RetainedNode("button").own(() => calls.push("child"));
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

  test("cross-renderer adoption releases the old attachment", () => {
    const first = new RecordingRenderer();
    const second = new RecordingRenderer();
    const rootA = new RetainedNode("column");
    const rootB = new RetainedNode("column");
    const child = new RetainedNode("label");
    rootA.append(child);
    const mountedA = rootA.mount(first, "a");
    const mountedB = rootB.mount(second, "b");

    rootB.append(child);
    mountedA.flush();
    mountedB.flush();

    expect(first.batches.flat()).toContainEqual({ type: "release", id: child.id });
    expect(second.batches.flat()).toContainEqual(
      expect.objectContaining({ type: "children", id: rootB.id }),
    );
    expect(child.lifecycle).toBe("mounted");
  });

  test("renderer mount failure leaves ownership detached and retryable", () => {
    class FailingRenderer implements RetainedRenderer<string, never> {
      mount(_root: RetainedSnapshot, _target: string): never {
        throw new Error("mount failed");
      }
      apply(_tree: never, _patches: readonly RenderPatch[]): void {}
      command(_tree: never, _command: RenderCommand): RenderResult {
        return { type: "none" };
      }
      unmount(_tree: never): void {}
    }

    const root = new RetainedNode("box");
    expect(() => root.mount(new FailingRenderer(), "desktop")).toThrow("mount failed");
    expect(root.lifecycle).toBe("detached");
    expect(root.mount(new RecordingRenderer(), "desktop")).toBeDefined();
  });
});
