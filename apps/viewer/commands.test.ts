import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { buildViewerView, type ViewerViewHandlers } from "./view.ts";
import { mountObjViewer } from "./obj-view.ts";

function mount(renderer: RecordingRenderer) {
  const window = new Window({ frame: { name: "viewer-commands", noResize: true } });
  const mounted = window.mount(renderer, "viewer-commands");
  window.own(() => {
    mounted.unmount();
  });
  return window;
}

function build(renderer = new RecordingRenderer(), calls: string[] = []) {
  const note = (name: string) => () => void calls.push(name);
  const handlers: ViewerViewHandlers = {
    onPrev: note("prev"),
    onNext: note("next"),
    onFirst: note("first"),
    onLast: note("last"),
    onZoomOut: note("zoom-out"),
    onZoomIn: note("zoom-in"),
    onFind: note("find"),
    onOpen: note("open"),
    onPageCommit: note("page-commit"),
    onZoomChange: note("zoom-change"),
    onOutlineSelect: () => {},
    onSearchInput: () => {},
    onSearchEnter: () => {},
    onMatchClick: () => {},
  };
  return buildViewerView(mount(renderer), handlers);
}

function press(
  renderer: RecordingRenderer,
  id: number,
  key: string,
  mods: Partial<{ ctrl: boolean; meta: boolean; shift: boolean; alt: boolean }> = {},
  inText = false,
) {
  return renderer.emit({
    type: "key",
    id,
    kind: "down",
    inText,
    inLocalControl: false,
    key,
    code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
    modifiers: { shift: false, ctrl: false, meta: false, alt: false, ...mods },
    repeat: false,
    composing: false,
  });
}

const IDS = [
  "viewer.previous-page",
  "viewer.next-page",
  "viewer.first-page",
  "viewer.last-page",
  "viewer.zoom-in",
  "viewer.zoom-out",
  "viewer.find",
  "viewer.open",
];

test("Shift with a page key still turns pages, once, and not while typing", () => {
  const renderer = new RecordingRenderer();
  const calls: string[] = [];
  const view = build(renderer, calls);
  const id = view.root.id;
  for (const key of ["ArrowRight", "PageDown", "ArrowLeft", "PageUp", "Home", "End"])
    press(renderer, id, key, { shift: true });
  expect(calls).toEqual(["next", "next", "prev", "prev", "first", "last"]);
  calls.length = 0;
  press(renderer, id, "ArrowRight", { shift: true }, true);
  expect(calls).toEqual([]);
});

test("the PDF window declares its commands, a title list and the old toolbar as the default slot", () => {
  const win = build().root;
  const ids = win.commands().map((c) => c.id);
  for (const id of IDS) expect(ids).toContain(id);
  expect(win.getTitleCommands()).toEqual([]);
  expect(win.toolbarEntries()).toEqual([
    "viewer.previous-page",
    "viewer.page",
    "viewer.next-page",
    "separator",
    "viewer.zoom-out",
    "viewer.zoom",
    "viewer.zoom-in",
    "flexible-space",
    "viewer.find",
  ]);
  expect(win.toolbarItems().map((i) => i.id)).toEqual(["viewer.page", "viewer.zoom"]);
});

test("labels, icons, groups and chords", () => {
  const win = build().root;
  const spec: Array<[string, string, string | null, string, string[]]> = [
    [
      "viewer.previous-page",
      "Previous Page",
      "chevron-up",
      "Go",
      ["arrowleft", "pageup", "shift+arrowleft", "shift+pageup"],
    ],
    [
      "viewer.next-page",
      "Next Page",
      "chevron-down",
      "Go",
      ["arrowright", "pagedown", "shift+arrowright", "shift+pagedown"],
    ],
    ["viewer.first-page", "First Page", "arrow-bar-up", "Go", ["home", "shift+home"]],
    ["viewer.last-page", "Last Page", "arrow-bar-down", "Go", ["end", "shift+end"]],
    ["viewer.zoom-in", "Zoom In", "plus", "View", ["+", "=", "mod++", "mod+="]],
    ["viewer.zoom-out", "Zoom Out", "minus", "View", ["-", "mod+-"]],
    ["viewer.find", "Find…", "search", "Edit", ["mod+f"]],
    ["viewer.open", "Open PDF…", null, "File", []],
  ];
  for (const [id, label, icon, group, chords] of spec) {
    const command = requiredFixtureValue(
      win.command(id),
      "labels, icons, groups and chords requires win.command(id)",
    );
    expect([
      command.getLabel(),
      command.getIcon(),
      command.getGroup(),
      command.getShortcuts(),
    ]).toEqual([label, icon, group, chords]);
  }
});

test("the Pages, Contents and Find panels are the dock's View commands", () => {
  const view = build();
  const find = requiredFixtureValue(
    view.root.command("view.panel.search"),
    'the Pages, Contents and Find panels are the dock\'s View commands requires view.root.command("view.panel.search")',
  );
  expect(find.getLabel()).toBe("Find");
  expect(find.isChecked()).toBe(true);
  view.dock.close("search");
  expect(find.isChecked()).toBe(false);
  for (const id of ["thumbs", "outline"])
    expect(view.root.command(`view.panel.${id}`)).toBeTruthy();
});

test("each converted chord runs its command once", () => {
  const renderer = new RecordingRenderer();
  const calls: string[] = [];
  const id = build(renderer, calls).root.id;
  const cases: Array<[string, Parameters<typeof press>[3], string]> = [
    ["ArrowLeft", {}, "prev"],
    ["PageUp", {}, "prev"],
    ["ArrowRight", {}, "next"],
    ["PageDown", {}, "next"],
    ["Home", {}, "first"],
    ["End", {}, "last"],
    ["+", {}, "zoom-in"],
    ["=", {}, "zoom-in"],
    ["+", { ctrl: true, shift: true }, "zoom-in"],
    ["=", { ctrl: true }, "zoom-in"],
    ["-", {}, "zoom-out"],
    ["-", { meta: true }, "zoom-out"],
    ["f", { ctrl: true }, "find"],
  ];
  for (const [key, mods, name] of cases) {
    calls.length = 0;
    press(renderer, id, key, mods);
    expect([key, mods, calls]).toEqual([key, mods, [name]]);
  }
});

test("plain chords are left to the page-number field, but mod+f is not", () => {
  const renderer = new RecordingRenderer();
  const calls: string[] = [];
  const id = build(renderer, calls).root.id;
  for (const key of ["ArrowLeft", "Home", "End", "-", "+"]) press(renderer, id, key, {}, true);
  expect(calls).toEqual([]);
  press(renderer, id, "f", { ctrl: true }, true);
  expect(calls).toEqual(["find"]);
});

test("Alt and unrelated modified arrows do not turn pages", () => {
  const renderer = new RecordingRenderer();
  const calls: string[] = [];
  const id = build(renderer, calls).root.id;
  press(renderer, id, "ArrowRight", { alt: true });
  press(renderer, id, "ArrowRight", { ctrl: true });
  press(renderer, id, "ArrowRight", { shift: true, alt: true });
  expect(calls).toEqual([]);
});

test("the 3D window declares an empty slot, so it draws no strip", () => {
  return fixturePromise(() => {
    const window = mount(new RecordingRenderer());
    const model = mountObjViewer(window);
    expect(window.toolbarEntries()).toEqual([]);
    expect(window.commands().filter((c) => c.id.startsWith("viewer."))).toEqual([]);
    model.dispose();
  });
});

test("the window handler and the hand-built toolbar are gone", () => {
  const engine = readFileSync(new URL("./engine.ts", import.meta.url), "utf8");
  expect(engine).not.toContain("window.onKey");
  const view = readFileSync(new URL("./view.ts", import.meta.url), "utf8");
  expect(view).not.toContain("new Toolbar(");
});
