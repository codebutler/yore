import { expect, test } from "bun:test";
import type { WidgetEvent, WidgetId } from "../../../platform/renderer/types.ts";
import type { HistoryTimeline } from "../history-timeline.ts";
import { signal } from "../../../std/signal.ts";
import { RecordingRenderer, type WidgetNode } from "../../widget-kernel.ts";
import { Button } from "./button.ts";
import { HistoryPanel, type HistoryPanelVersion } from "./history-panel.ts";
import { Label } from "./label.ts";
import { SelectList } from "./select-list.ts";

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

const timelineOf = (
  labels: string[],
  position: number,
  extra: Partial<HistoryTimeline> = {},
): HistoryTimeline => ({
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
    { id: 3, label: "9:15 AM" },
    { id: 7, label: "10:42 AM" },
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
  const list = all(panel).find((n): n is SelectList<string> => n instanceof SelectList)!;
  const rowText = () =>
    list.childNodes.map(
      (row) => all(row).find((n) => n.state.content.text !== undefined)?.state.content.text,
    );
  const selected = () => list.childNodes.map((row) => row.state.semantics.selected);
  const opacity = () => list.childNodes.map((row) => row.state.paint.opacity);
  const restore = all(panel).find((n): n is Button => n instanceof Button)!;
  const text = (prefix: string) =>
    all(panel).find((n) => n.state.content.text?.startsWith(prefix))!;
  return {
    timeline,
    versions,
    selectedVersion,
    canRestore,
    log,
    panel,
    renderer,
    list,
    rowText,
    selected,
    opacity,
    restore,
    text,
  };
}

test("one list: earlier saved versions, then the start, then every step", () => {
  const { list, rowText } = setup();
  expect(rowText()).toEqual(["9:15 AM", "10:42 AM", "Open", "Fill", "Move Rectangle", "Delete"]);
  expect(list.state.semantics.role).toBe("listbox");
  expect(list.state.semantics.label).toBe("History");
});

test("the current step is selected and undone steps are dimmed", () => {
  const { timeline, selected, opacity } = setup();
  expect(selected()).toEqual([false, false, false, false, true, false]);
  expect(opacity()).toEqual([undefined, undefined, undefined, undefined, undefined, 0.45]);
  timeline.set({ ...timeline.get(), position: 0 });
  expect(selected()).toEqual([false, false, true, false, false, false]);
  expect(opacity()).toEqual([undefined, undefined, undefined, 0.45, 0.45, 0.45]);
  timeline.set({ ...timeline.get(), position: 3 });
  expect(opacity().slice(3)).toEqual([1, 1, 1]);
});

test("rows keep their identity as the position moves", () => {
  const { list, timeline } = setup();
  const ids = list.childNodes.map((row) => row.id);
  timeline.set({ ...timeline.get(), position: 1 });
  expect(list.childNodes.map((row) => row.id)).toEqual(ids);
});

test("clicking a step asks to jump there; the start is position 0", () => {
  const { list, renderer, log } = setup();
  renderer.emit(press(list.childNodes[5]!.id));
  renderer.emit(press(list.childNodes[2]!.id));
  renderer.emit(press(list.childNodes[2]!.id)); // already there — no request
  renderer.emit(press(list.childNodes[3]!.id));
  expect(log).toEqual(["jump:3", "jump:0", "jump:1"]);
});

test("arrow keys step through the history", () => {
  const { list, renderer, log } = setup();
  renderer.emit(key(list.id, "ArrowUp"));
  renderer.emit(key(list.id, "ArrowUp"));
  renderer.emit(key(list.id, "End"));
  expect(log).toEqual(["jump:1", "jump:0", "jump:3"]);
});

test("a new edit from the past drops the dimmed steps", () => {
  const { timeline, rowText } = setup();
  timeline.set(timelineOf(["Fill", "Paste"], 2));
  expect(rowText().slice(2)).toEqual(["Open", "Fill", "Paste"]);
});

test("a saved version selects in place, previews, and restores by id", () => {
  const { list, renderer, restore, log, selectedVersion, canRestore, panel, selected, text } =
    setup();
  const details = restore.parent!.parent!;
  expect(details.state.layout.hidden).toBe(true);
  renderer.emit(press(list.childNodes[0]!.id));
  expect(log).toEqual(["select:3"]);
  expect(selected()[0]).toBe(true);
  expect(selected()[4]).toBe(false);
  expect(details.state.layout.hidden).toBe(false);
  panel.setPreview(new Label("preview of 3"));
  expect(text("preview of 3")).toBeDefined();
  renderer.emit(press(restore.id));
  expect(log).toEqual(["select:3", "restore:3"]);
  canRestore.set(false);
  expect(restore.isDisabled()).toBe(true);
  // Picking a step again leaves the version; its preview goes with it.
  renderer.emit(press(list.childNodes[4]!.id));
  expect(log.at(-1)).toBe("select:null");
  expect(selectedVersion.get()).toBeNull();
  expect(all(panel).some((n) => n.state.content.text === "preview of 3")).toBe(false);
  expect(details.state.layout.hidden).toBe(true);
});

test("history off (a share session): steps dim and refuse, versions still preview", () => {
  const { list, timeline, renderer, log, opacity, text } = setup();
  const notice = text("History is off");
  expect(notice.state.layout.hidden).toBe(true);
  timeline.set({ ...timeline.get(), enabled: false });
  expect(notice.state.layout.hidden).toBe(false);
  expect(opacity().slice(2)).toEqual([0.45, 0.45, 0.45, 0.45]);
  renderer.emit(press(list.childNodes[2]!.id));
  expect(log).toEqual([]);
  renderer.emit(press(list.childNodes[1]!.id));
  expect(log).toEqual(["select:7"]);
});

test("a reset names where the history now starts; a limit reports drops", () => {
  const { timeline, rowText, text, versions } = setup();
  versions.set([]);
  expect(text("Earlier steps were cleared").state.layout.hidden).toBe(true);
  timeline.set({ ...timelineOf([], 0), reset: { id: 99, label: "Resize canvas", icon: "resize" } });
  expect(rowText()).toEqual(["Resize canvas"]);
  expect(text("Earlier steps were cleared").state.layout.hidden).toBe(false);
  timeline.set({ ...timelineOf(["Fill"], 1), dropped: 2 });
  expect(text("2 older steps discarded.").state.layout.hidden).toBe(false);
});
