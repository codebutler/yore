import { expect, test } from "bun:test";
import type { WidgetEvent, WidgetId } from "../../platform/renderer/types.ts";
import type { HistoryTimeline } from "../history-timeline.ts";
import { signal } from "../reactive.ts";
import { RecordingRenderer, type WidgetNode } from "../widget-kernel.ts";
import { HistoryPanel, type HistoryPanelVersion } from "./history-panel.ts";
import { Label } from "./label.ts";
import { SelectList } from "./select-list.ts";
import { Button } from "./button.ts";

const modifiers = { shift: false, alt: false, ctrl: false, meta: false };
const bounds = { left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20 };

function press(id: WidgetId): Extract<WidgetEvent, { type: "press" }> {
  return { type: "press", id, button: 0, clientX: 4, clientY: 4, clickCount: 1, bounds, modifiers };
}

function key(id: WidgetId, name: string): Extract<WidgetEvent, { type: "key" }> {
  return {
    type: "key",
    id,
    kind: "down",
    key: name,
    code: name,
    repeat: false,
    composing: false,
    modifiers,
  };
}

function all(node: WidgetNode): WidgetNode[] {
  return [node, ...node.childNodes.flatMap(all)];
}

const timelineOf = (labels: string[], position: number, extra: Partial<HistoryTimeline> = {}) => ({
  steps: labels.map((label, i) => ({ id: i + 1, label, ...(i === 1 ? { icon: "move" } : {}) })),
  position,
  enabled: true,
  reset: null,
  dropped: 0,
  ...extra,
});

function setup() {
  const timeline = signal<HistoryTimeline>(timelineOf(["Fill", "Move Rectangle", "Delete"], 2));
  const versions = signal<readonly HistoryPanelVersion[]>([
    { id: 7, label: "10:42 AM" },
    { id: 3, label: "9:15 AM" },
  ]);
  const selectedVersion = signal<number | null>(null);
  const canRestore = signal(true);
  const log: string[] = [];
  const panel = new HistoryPanel({
    timeline,
    versions,
    selectedVersion,
    canRestore,
    onJump: (n) => {
      log.push(`jump:${n}`);
      timeline.set({ ...timeline.get(), position: n });
    },
    onSelectVersion: (id) => {
      log.push(`select:${id}`);
      selectedVersion.set(id);
    },
    onRestore: (id) => log.push(`restore:${id}`),
  });
  const renderer = new RecordingRenderer();
  panel.mount(renderer, "root");
  const lists = all(panel).filter((n): n is SelectList<number> => n instanceof SelectList);
  const [steps, saved] = lists as [SelectList<number>, SelectList<number>];
  const rowText = (list: WidgetNode) =>
    list.childNodes.map((row) => {
      const label = all(row).find((n) => n.state.content.text !== undefined);
      return label?.state.content.text;
    });
  const restore = all(panel).find((n): n is Button => n instanceof Button)!;
  return {
    timeline,
    versions,
    selectedVersion,
    canRestore,
    log,
    panel,
    renderer,
    steps,
    saved,
    rowText,
    restore,
  };
}

test("steps list the starting state, then every step", () => {
  const { steps, rowText } = setup();
  expect(rowText(steps)).toEqual(["Open", "Fill", "Move Rectangle", "Delete"]);
  expect(steps.state.semantics.role).toBe("listbox");
  expect(steps.state.semantics.label).toBe("Steps");
});

test("the current step is selected and undone steps are dimmed", () => {
  const { steps, timeline } = setup();
  const selected = () => steps.childNodes.map((row) => row.state.semantics.selected);
  const opacity = () => steps.childNodes.map((row) => row.state.paint.opacity);
  expect(selected()).toEqual([false, false, true, false]);
  expect(opacity()).toEqual([undefined, undefined, undefined, 0.45]);
  timeline.set({ ...timeline.get(), position: 0 });
  expect(selected()).toEqual([true, false, false, false]);
  expect(opacity()).toEqual([undefined, 0.45, 0.45, 0.45]);
  timeline.set({ ...timeline.get(), position: 3 });
  expect(opacity()).toEqual([undefined, 1, 1, 1]);
});

test("rows keep their identity as the position moves", () => {
  const { steps, timeline } = setup();
  const ids = steps.childNodes.map((row) => row.id);
  timeline.set({ ...timeline.get(), position: 1 });
  expect(steps.childNodes.map((row) => row.id)).toEqual(ids);
});

test("clicking a step asks to jump there; the start is position 0", () => {
  const { steps, renderer, log } = setup();
  renderer.emit(press(steps.childNodes[3]!.id));
  renderer.emit(press(steps.childNodes[0]!.id));
  renderer.emit(press(steps.childNodes[0]!.id)); // already there — no request
  renderer.emit(press(steps.childNodes[1]!.id));
  expect(log).toEqual(["jump:3", "jump:0", "jump:1"]);
});

test("arrow keys step through the history", () => {
  const { steps, renderer, log } = setup();
  renderer.emit(key(steps.id, "ArrowUp"));
  renderer.emit(key(steps.id, "ArrowUp"));
  renderer.emit(key(steps.id, "End"));
  renderer.emit(key(steps.id, "Home"));
  expect(log).toEqual(["jump:1", "jump:0", "jump:3", "jump:0"]);
});

test("a new edit from the past drops the dimmed steps", () => {
  const { steps, timeline, rowText } = setup();
  timeline.set(timelineOf(["Fill", "Paste"], 2));
  expect(rowText(steps)).toEqual(["Open", "Fill", "Paste"]);
});

test("history off (a share session): inert steps and a notice", () => {
  const { steps, timeline, renderer, log, panel } = setup();
  const notice = all(panel).find((n) => n.state.content.text?.startsWith("History is off"))!;
  expect(notice.state.layout.hidden).toBe(true);
  expect(steps.state.semantics.inert).toBeFalsy();
  timeline.set({ ...timeline.get(), enabled: false });
  expect(steps.state.semantics.inert).toBe(true);
  expect(notice.state.layout.hidden).toBe(false);
  renderer.emit(press(steps.childNodes[0]!.id));
  expect(log).toEqual([]);
});

test("a reset names where the history now starts; a limit reports drops", () => {
  const { steps, timeline, rowText, panel } = setup();
  const text = (prefix: string) =>
    all(panel).find((n) => n.state.content.text?.startsWith(prefix))!;
  expect(text("Earlier steps were cleared").state.layout.hidden).toBe(true);
  timeline.set({
    ...timelineOf([], 0),
    reset: { id: 99, label: "Resize canvas", icon: "resize" },
  });
  expect(rowText(steps)).toEqual(["Resize canvas"]);
  expect(text("Earlier steps were cleared").state.layout.hidden).toBe(false);
  timeline.set({ ...timelineOf(["Fill"], 1), dropped: 2 });
  expect(text("2 older steps discarded.").state.layout.hidden).toBe(false);
});

test("versions select, preview in the slot, and restore by id", () => {
  const { saved, renderer, restore, log, selectedVersion, canRestore, panel, rowText } = setup();
  expect(rowText(saved)).toEqual(["10:42 AM", "9:15 AM"]);
  expect(restore.isDisabled()).toBe(true);
  renderer.emit(press(saved.childNodes[1]!.id));
  expect(log).toEqual(["select:3"]);
  expect(restore.isDisabled()).toBe(false);
  panel.setPreview(new Label("preview of 3"));
  expect(all(panel).some((n) => n.state.content.text === "preview of 3")).toBe(true);
  renderer.emit(press(restore.id));
  expect(log).toEqual(["select:3", "restore:3"]);
  canRestore.set(false);
  expect(restore.isDisabled()).toBe(true);
  // Clearing the selection drops the preview.
  selectedVersion.set(null);
  expect(all(panel).some((n) => n.state.content.text === "preview of 3")).toBe(false);
});

test("no versions yet says so", () => {
  const { saved, versions, rowText } = setup();
  versions.set([]);
  expect(rowText(saved)).toEqual(["No saved versions yet."]);
});
