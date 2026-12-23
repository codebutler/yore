import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { optionalTestKernel } from "../test-widget-node.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import type { WidgetEvent, WidgetId } from "../../../platform/renderer/types.ts";
import type { HistoryTimeline } from "../history-timeline.ts";
import { signal } from "../../../std/signal.ts";
import { RecordingRenderer, type WidgetNode } from "../../widget-kernel.ts";
import { Button } from "./button.ts";
import { HistoryPanel, type HistoryPanelSaved } from "./history-panel.ts";
import { Text } from "./text.ts";
import { ListView } from "./list-view.ts";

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

const SAVED: HistoryPanelSaved = {
  named: [{ id: 7, label: "Sent to Ada", detail: "10:42 AM", icon: "bookmark" }],
  sessions: [
    {
      id: "w",
      label: "Wrench",
      detail: "Tue 9:00–10:50 AM · 14 saves",
      icon: "wrench",
      versions: [
        { id: 3, label: "9:15 AM", detail: "start" },
        { id: 5, label: "9:40 AM" },
        { id: 7, label: "Sent to Ada", detail: "10:42 AM", icon: "bookmark" },
        { id: 8, label: "10:50 AM", detail: "end" },
      ],
      collapsed: [
        { id: 3, label: "9:15 AM", detail: "start" },
        { id: 7, label: "Sent to Ada", detail: "10:42 AM", icon: "bookmark" },
        { id: 8, label: "10:50 AM", detail: "end" },
      ],
      startVersion: 3,
    },
  ],
  older: [{ id: 1, label: "Sep 2 8:00 AM" }],
};

function setup() {
  const timeline = signal<HistoryTimeline>(timelineOf(["Fill", "Move Rectangle", "Delete"], 2));
  const saved = signal<HistoryPanelSaved>(SAVED);
  const selectedVersion = signal<number | null>(null);
  const selectedSession = signal<string | null>(null);
  const canRestore = signal(true);
  const versionsUnavailable = signal(false);
  const versionsNotice = signal<string | null>(null);
  const earlierOffer = signal<string | null>(null);
  const log: string[] = [];
  const panel = new HistoryPanel({
    timeline,
    saved,
    selectedVersion,
    selectedSession,
    canRestore,
    versionsUnavailable,
    versionsNotice,
    earlierOffer,
    onTakeOver: () => log.push("take-over"),
    onJump: (n) => {
      log.push(`jump:${String(n)}`);
      timeline.set({ ...timeline.get(), position: n });
    },
    onSelectVersion: (id) => {
      log.push(`select:${String(id)}`);
      selectedVersion.set(id);
    },
    onSelectSession: (id) => {
      log.push(`session:${String(id)}`);
      selectedSession.set(id);
    },
    onRestore: (id) => log.push(`restore:${String(id)}`),
    onRevertSession: (id) => log.push(`revert-session:${id}`),
    onNameVersion: (id) => log.push(`name:${String(id)}`),
    onNameCurrent: () => log.push("name-current"),
  });
  const renderer = new RecordingRenderer();
  widgetKernel(panel).mount(renderer, "root");
  const lists = all(panel).filter((n): n is ListView<string> => n instanceof ListView);
  const [list, savedList] = lists as [ListView<string>, ListView<string>];
  const textOf = (row: WidgetNode) =>
    optionalTestKernel(all(row).find((n) => widgetKernel(n).state.content.text !== undefined))
      ?.state.content.text;
  const rowText = () => list.childNodes.map(textOf);
  const savedText = () => savedList.childNodes.map(textOf);
  const selected = () => list.childNodes.map((row) => widgetKernel(row).state.semantics.selected);
  const savedSelected = () =>
    savedList.childNodes.map((row) => widgetKernel(row).state.semantics.selected);
  const opacity = () => list.childNodes.map((row) => widgetKernel(row).state.paint.opacity);
  const button = (label: string) =>
    requiredFixtureValue(
      all(panel).find(
        (n): n is Button =>
          n instanceof Button && all(n).some((c) => widgetKernel(c).state.content.text === label),
      ),
      "sdk/gui/internal/widgets/history-panel.test.ts requires all(panel).find( (n): n is Button => n instanceof Button && all(n).some((c) => widgetKernel(c).state",
    );
  const text = (prefix: string) =>
    requiredFixtureValue(
      all(panel).find((n) => widgetKernel(n).state.content.text?.startsWith(prefix)),
      "sdk/gui/internal/widgets/history-panel.test.ts requires all(panel).find((n) => widgetKernel(n).state.content.text?.startsWith(prefix))",
    );
  return {
    timeline,
    saved,
    selectedVersion,
    selectedSession,
    canRestore,
    versionsUnavailable,
    versionsNotice,
    earlierOffer,
    log,
    panel,
    renderer,
    list,
    savedList,
    rowText,
    savedText,
    selected,
    savedSelected,
    opacity,
    button,
    text,
  };
}

test("two tiers: Now lists the start and every step; Saved lists named, sessions, older", () => {
  const { list, savedList, rowText, savedText, text } = setup();
  expect(rowText()).toEqual(["Open", "Fill", "Move Rectangle", "Delete"]);
  expect(widgetKernel(list).state.semantics.label).toBe("History");
  expect(widgetKernel(savedList).state.semantics.label).toBe("Saved versions");
  expect(text("Now")).toBeDefined();
  expect(text("Saved")).toBeDefined();
  // Collapsed: the session's start, its named version, its end.
  expect(savedText()).toEqual([
    "Sent to Ada",
    "Wrench",
    "9:15 AM",
    "Sent to Ada",
    "10:50 AM",
    "Sep 2 8:00 AM",
  ]);
});

test("the current step is selected and undone steps are dimmed", () => {
  const { timeline, selected, opacity } = setup();
  expect(selected()).toEqual([false, false, true, false]);
  expect(opacity()).toEqual([undefined, undefined, undefined, 0.45]);
  timeline.set({ ...timeline.get(), position: 0 });
  expect(selected()).toEqual([true, false, false, false]);
  expect(opacity()).toEqual([undefined, 0.45, 0.45, 0.45]);
  timeline.set({ ...timeline.get(), position: 3 });
  expect(opacity().slice(1)).toEqual([1, 1, 1]);
});

test("rows keep their identity as the position moves", () => {
  const { list, timeline } = setup();
  const ids = list.childNodes.map((row) => row.id);
  timeline.set({ ...timeline.get(), position: 1 });
  expect(list.childNodes.map((row) => row.id)).toEqual(ids);
});

test("clicking a step asks to jump there; the start is position 0", () => {
  const { list, renderer, log } = setup();
  renderer.emit(press(list.childNodes[3].id));
  renderer.emit(press(list.childNodes[0].id));
  renderer.emit(press(list.childNodes[0].id)); // already there — no request
  renderer.emit(press(list.childNodes[1].id));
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
  expect(rowText()).toEqual(["Open", "Fill", "Paste"]);
});

test("a saved version selects the row picked, previews, reverts and names by id", () => {
  const {
    list,
    savedList,
    renderer,
    button,
    log,
    selectedVersion,
    canRestore,
    panel,
    text,
    selected,
  } = setup();
  const revert = button("Revert");
  const details = requiredFixtureValue(
    requiredFixtureValue(
      requiredFixtureValue(
        revert.parent,
        "a saved version selects the row picked, previews, reverts and names by id requires revert.parent",
      ).parent,
      "a saved version selects the row picked, previews, reverts and names by id requires revert.parent!.parent",
    ).parent,
    "a saved version selects the row picked, previews, reverts and names by id requires revert.parent!.parent!.parent",
  );
  expect(widgetKernel(details).state.layout.hidden).toBe(true);
  // The named version's row inside the session, not the pinned one.
  renderer.emit(press(savedList.childNodes[3].id));
  expect(log).toEqual(["select:7"]);
  expect(savedList.childNodes.map((r) => widgetKernel(r).state.semantics.selected)).toEqual([
    false,
    false,
    false,
    true,
    false,
    false,
  ]);
  expect(selected()).toEqual([false, false, false, false]);
  expect(widgetKernel(details).state.layout.hidden).toBe(false);
  panel.setPreview(new Text("preview of 7"));
  expect(text("preview of 7")).toBeDefined();
  renderer.emit(press(revert.id));
  renderer.emit(press(button("Name…").id));
  expect(log).toEqual(["select:7", "restore:7", "name:7"]);
  canRestore.set(false);
  expect(revert.isEnabled()).toBe(false);
  // Picking a step leaves the version; its preview goes with it.
  renderer.emit(press(list.childNodes[1].id));
  expect(log.slice(-2)).toEqual(["select:null", "jump:1"]);
  expect(selectedVersion.get()).toBeNull();
  expect(all(panel).some((n) => widgetKernel(n).state.content.text === "preview of 7")).toBe(false);
});

test("a session offers Revert to Start and expands to all its versions", () => {
  const { savedList, savedText, renderer, button, log } = setup();
  renderer.emit(press(savedList.childNodes[1].id));
  expect(log).toEqual(["session:w"]);
  expect(text2(button("Show All (4)"))).toBe("Show All (4)");
  renderer.emit(press(button("Revert to Start").id));
  expect(log.at(-1)).toBe("revert-session:w");
  renderer.emit(press(button("Show All (4)").id));
  expect(savedText()).toEqual([
    "Sent to Ada",
    "Wrench",
    "9:15 AM",
    "9:40 AM",
    "Sent to Ada",
    "10:50 AM",
    "Sep 2 8:00 AM",
  ]);
  expect(text2(button("Show Less"))).toBe("Show Less");
});

function text2(node: WidgetNode): string | undefined {
  return optionalTestKernel(all(node).find((n) => widgetKernel(n).state.content.text !== undefined))
    ?.state.content.text;
}

test("Name This Version… names the document as it is now", () => {
  const { renderer, button, log } = setup();
  renderer.emit(press(button("Name This Version…").id));
  expect(log).toEqual(["name-current"]);
});

test("history off (a share session): steps dim and refuse, versions still preview", () => {
  const { list, savedList, timeline, renderer, log, opacity, text } = setup();
  const notice = text("History is off");
  expect(widgetKernel(notice).state.layout.hidden).toBe(true);
  timeline.set({ ...timeline.get(), enabled: false });
  expect(widgetKernel(notice).state.layout.hidden).toBe(false);
  expect(opacity()).toEqual([0.45, 0.45, 0.45, 0.45]);
  renderer.emit(press(list.childNodes[0].id));
  expect(log).toEqual([]);
  renderer.emit(press(savedList.childNodes[5].id));
  expect(log).toEqual(["select:1"]);
});

test("a reset names where the history now starts; a limit reports drops; empty Saved says so", () => {
  const { timeline, rowText, text, saved } = setup();
  saved.set({ named: [], sessions: [], older: [] });
  expect(widgetKernel(text("No saved versions yet")).state.layout.hidden).toBe(false);
  expect(widgetKernel(text("Earlier steps were cleared")).state.layout.hidden).toBe(true);
  timeline.set({ ...timelineOf([], 0), reset: { id: 99, label: "Resize canvas", icon: "resize" } });
  expect(rowText()).toEqual(["Resize canvas"]);
  expect(widgetKernel(text("Earlier steps were cleared")).state.layout.hidden).toBe(false);
  timeline.set({ ...timelineOf(["Fill"], 1), dropped: 2 });
  expect(widgetKernel(text("2 older steps discarded.")).state.layout.hidden).toBe(false);
});

test("a file that keeps no versions says so and offers no Name This Version…", () => {
  const { panel, saved, versionsUnavailable, text, button } = setup();
  saved.set({ named: [], sessions: [], older: [] });
  const unavailable = text("No versions are kept here.");
  const footer = requiredFixtureValue(
    all(panel).find((n) => n.childNodes.includes(button("Name This Version…"))),
    "history-panel.test.ts: the Name This Version… footer",
  );
  expect(widgetKernel(unavailable).state.layout.hidden).toBe(true);
  expect(widgetKernel(footer).state.layout.hidden).toBe(false);
  versionsUnavailable.set(true);
  expect(widgetKernel(unavailable).state.layout.hidden).toBe(false);
  expect(widgetKernel(text("No saved versions yet")).state.layout.hidden).toBe(true);
  expect(widgetKernel(footer).state.layout.hidden).toBe(true);
});

test("an earlier file's versions are offered while there are some", () => {
  const { earlierOffer, log, renderer, button, text } = setup();
  const offer = "An earlier file of this name has 2 versions.";
  earlierOffer.set(offer);
  expect(text(offer)).toBeDefined();
  renderer.emit(press(button("Take Over").id));
  expect(log).toEqual(["take-over"]);
});

test("what is true of all saved versions is said above them", () => {
  const { panel, versionsNotice, text } = setup();
  expect(all(panel).some((n) => widgetKernel(n).state.content.text?.startsWith("Older"))).toBe(
    false,
  );
  versionsNotice.set("Older versions were let go.");
  const notice = text("Older versions were let go.");
  expect(widgetKernel(notice).state.layout.hidden).toBe(false);
  versionsNotice.set(null);
  expect(widgetKernel(notice).state.layout.hidden).toBe(true);
});
