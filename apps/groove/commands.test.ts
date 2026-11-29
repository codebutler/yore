import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { RecordingRenderer, type WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { signal } from "../../sdk/std/signal.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { addEditCommands } from "../../sdk/gui/internal/edit-commands.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { blankSong } from "./midi-file.ts";
import { createEditor } from "./model.ts";
import { createTransport } from "./transport.ts";
import { buildGrooveView } from "./view.ts";

function recordingWindow(renderer = new RecordingRenderer()): Window {
  const root = new Window({ frame: { name: "groove-commands", noResize: true } });
  const mounted = root.mount(renderer, "groove-commands");
  root.own(() => {
    mounted.unmount();
  });
  windowSystem(root).reveal(false);
  return root;
}

function build(window: Window, calls: string[] = []) {
  const editor = createEditor(blankSong(), () => {});
  const real = createTransport(editor);
  const transport = { ...real, toggle: () => void calls.push("toggle") } as typeof real;
  const view = buildGrooveView(window, {
    editor,
    transport,
    saveStatus: signal("Saved"),
    library: () => void calls.push("library"),
    report: () => {},
  });
  return { editor, view, transport: real };
}

function press(
  renderer: RecordingRenderer,
  id: number,
  key: string,
  mods: Partial<{ ctrl: boolean; meta: boolean; shift: boolean }> = {},
  inText = false,
  inLocalControl = false,
) {
  return renderer.emit({
    type: "key",
    id,
    kind: "down",
    inText,
    inLocalControl,
    key,
    code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
    modifiers: { shift: false, ctrl: false, meta: false, alt: false, ...mods },
    repeat: false,
    composing: false,
  });
}

const IDS = [
  "groove.library",
  "groove.play",
  "groove.stop",
  "groove.tool-select",
  "groove.tool-draw",
  "groove.octave-down",
  "groove.octave-up",
  "groove.delete",
];

test("Groove declares its commands, a title list and the old toolbar as the default slot", () => {
  const win = build(recordingWindow()).view.handle.root;
  const ids = win.commands().map((c) => c.id);
  for (const id of IDS) expect(ids).toContain(id);
  expect(win.getTitleCommands()).toEqual(["groove.library"]);
  expect(win.toolbarEntries()).toEqual([
    "groove.library",
    "groove.play",
    "groove.stop",
    "groove.tempo",
    "flexible-space",
    "groove.beat",
  ]);
  expect(win.toolbarItems().map((i) => i.id)).toEqual(["groove.tempo", "groove.beat"]);
});

test("labels, icons, groups and chords", () => {
  const win = build(recordingWindow()).view.handle.root;
  const play = requiredFixtureValue(
    win.command("groove.play"),
    'labels, icons, groups and chords requires win.command("groove.play")',
  );
  expect([play.getLabel(), play.getIcon(), play.getShortcuts()]).toEqual([
    "Play / Pause",
    "play",
    ["space"],
  ]);
  expect(
    requiredFixtureValue(
      win.command("groove.stop"),
      'labels, icons, groups and chords requires win.command("groove.stop")',
    ).getLabel(),
  ).toBe("Stop and Rewind");
  expect(
    requiredFixtureValue(
      win.command("groove.stop"),
      'labels, icons, groups and chords requires win.command("groove.stop")',
    ).getIcon(),
  ).toBe("stop");
  // The slot and the controls row keep their old text buttons.
  const spec: Array<[string, string, string | null]> = [
    ["groove.library", "Library…", null],
    ["groove.tool-select", "Select", null],
    ["groove.tool-draw", "Draw", null],
    ["groove.octave-down", "Oct −", null],
    ["groove.octave-up", "Oct +", null],
  ];
  for (const [id, label, icon] of spec) {
    const command = requiredFixtureValue(
      win.command(id),
      "labels, icons, groups and chords requires win.command(id)",
    );
    expect([command.getLabel(), command.getIcon()]).toEqual([label, icon]);
  }
  expect(play.toolButton().getTooltip()).toBe("Play / pause (Space)");
  expect(
    requiredFixtureValue(
      win.command("groove.library"),
      'labels, icons, groups and chords requires win.command("groove.library")',
    ).getTooltip(),
  ).toBe("Open a MIDI from your music library");
  expect(
    requiredFixtureValue(
      win.command("groove.delete"),
      'labels, icons, groups and chords requires win.command("groove.delete")',
    ).getShortcuts(),
  ).toEqual(["delete", "backspace"]);
});

test("the play command is checked while the song plays", () => {
  const { view, transport } = build(recordingWindow());
  const play = requiredFixtureValue(
    view.handle.root.command("groove.play"),
    'the play command is checked while the song plays requires view.root.command("groove.play")',
  );
  expect(play.isChecked()).toBe(false);
  (transport.playing as unknown as { set(v: boolean): void }).set(true);
  expect(play.isChecked()).toBe(true);
});

test("the tool commands follow and set the piano roll's tool", () => {
  const win = build(recordingWindow()).view.handle.root;
  const select = requiredFixtureValue(
    win.command("groove.tool-select"),
    'the tool commands follow and set the piano roll\'s tool requires win.command("groove.tool-select")',
  );
  const draw = requiredFixtureValue(
    win.command("groove.tool-draw"),
    'the tool commands follow and set the piano roll\'s tool requires win.command("groove.tool-draw")',
  );
  const state = () => [select.isChecked(), draw.isChecked()];
  expect(state()).toEqual([true, false]);
  draw.run();
  expect(state()).toEqual([false, true]);
  select.run();
  expect(state()).toEqual([true, false]);
});

test("the octave commands move the visible range within bounds", () => {
  const { editor, view } = build(recordingWindow());
  const down = requiredFixtureValue(
    view.handle.root.command("groove.octave-down"),
    'the octave commands move the visible range within bounds requires view.root.command("groove.octave-down")',
  );
  const up = requiredFixtureValue(
    view.handle.root.command("groove.octave-up"),
    'the octave commands move the visible range within bounds requires view.root.command("groove.octave-up")',
  );
  expect(editor.topPitch.get()).toBe(84);
  down.run();
  expect(editor.topPitch.get()).toBe(72);
  for (let i = 0; i < 10; i++) down.run();
  expect(editor.topPitch.get()).toBe(35);
  for (let i = 0; i < 20; i++) up.run();
  expect(editor.topPitch.get()).toBeLessThanOrEqual(127);
});

test("the octave buttons say what they do, in their tooltips and names", () => {
  const { view } = build(recordingWindow());
  expect(
    requiredFixtureValue(
      view.handle.root.command("groove.octave-down"),
      'the octave buttons say what they do, in their tooltips and names requires view.root.command("groove.octave-down")',
    ).getTooltip(),
  ).toBe("Lower octave");
  expect(
    requiredFixtureValue(
      view.handle.root.command("groove.octave-up"),
      'the octave buttons say what they do, in their tooltips and names requires view.root.command("groove.octave-up")',
    ).getTooltip(),
  ).toBe("Higher octave");
  const names = descendants(view.handle.root)
    .filter((node) => node.kind === "button")
    .map((node) => node.state.semantics.label);
  expect(names).toContain("Lower octave");
  expect(names).toContain("Higher octave");
});

test("Space toggles playback once, but not while a text field has focus", () => {
  const renderer = new RecordingRenderer();
  const calls: string[] = [];
  const { view } = build(recordingWindow(renderer), calls);
  press(renderer, view.handle.canvas.id, " ");
  expect(calls).toEqual(["toggle"]);
  calls.length = 0;
  // The tempo field (or any input) is a text field: typing a space is its own.
  press(renderer, view.handle.canvas.id, " ", {}, true);
  expect(calls).toEqual([]);
  // A focused control that uses the key itself (the Select, a button) keeps it.
  press(renderer, view.handle.canvas.id, " ", {}, false, true);
  expect(calls).toEqual([]);
});

test("Delete removes the selected notes once and is left alone with none", () => {
  const renderer = new RecordingRenderer();
  const { editor, view } = build(recordingWindow(renderer));
  editor.add(0, 60);
  editor.selection.set(
    requiredFixtureValue(editor.active.get(), "editor fixture has an active lane").notes.map(
      (n) => n.id,
    ),
  );
  const count = () =>
    requiredFixtureValue(editor.active.get(), "editor fixture has an active lane").notes.length;
  expect(count()).toBe(1);
  expect(
    requiredFixtureValue(
      view.handle.root.command("groove.delete"),
      'Delete removes the selected notes once and is left alone with none requires view.root.command("groove.delete")',
    ).isEnabled(),
  ).toBe(true);
  press(renderer, view.handle.canvas.id, "Delete");
  expect(count()).toBe(0);
  expect(
    requiredFixtureValue(
      view.handle.root.command("groove.delete"),
      'Delete removes the selected notes once and is left alone with none requires view.root.command("groove.delete")',
    ).isEnabled(),
  ).toBe(false);
});

test("pressing the piano roll gives it the focus, so the edit keys reach it", () => {
  const renderer = new RecordingRenderer();
  const { view } = build(recordingWindow(renderer));
  renderer.emit({
    type: "vector-canvas-pointer",
    id: view.handle.canvas.id,
    sample: { phase: "down", x: 1, y: 1, pointerId: 1, pointerType: "mouse", button: 0 },
  } as never);
  expect(renderer.focusRequests.map((request) => request.id)).toContain(view.handle.canvas.id);
});

test("with the piano roll focused, Copy and Paste run once and Undo uses the history", () => {
  const host = recordingEnvironment(800);
  const win = new Window({ frame: { name: "groove-edit" } });
  const { editor, view } = build(win);
  host.environment.mount(win);
  win.setVisibility(true).activate();
  const remove = addEditCommands(win);
  try {
    editor.add(0, 60);
    const notes = () =>
      requiredFixtureValue(editor.active.get(), "editor fixture has an active lane").notes.length;
    editor.selection.set(
      requiredFixtureValue(editor.active.get(), "editor fixture has an active lane").notes.map(
        (n) => n.id,
      ),
    );
    requiredFixtureValue(
      host.renderer.mounts.at(-1),
      "with the piano roll focused, Copy and Paste run once and Undo uses the history requires host.renderer.mounts.at(-1)",
    ).inputs.observeFocus({ id: view.handle.canvas.id, focused: true });
    requiredFixtureValue(
      win.command("edit.copy"),
      'with the piano roll focused, Copy and Paste run once and Undo uses the history requires win.command("edit.copy")',
    ).run();
    requiredFixtureValue(
      win.command("edit.paste"),
      'with the piano roll focused, Copy and Paste run once and Undo uses the history requires win.command("edit.paste")',
    ).run();
    expect(notes()).toBe(2);
    requiredFixtureValue(
      win.command("edit.undo"),
      'with the piano roll focused, Copy and Paste run once and Undo uses the history requires win.command("edit.undo")',
    ).run();
    expect(notes()).toBe(1);
    requiredFixtureValue(
      win.command("edit.redo"),
      'with the piano roll focused, Copy and Paste run once and Undo uses the history requires win.command("edit.redo")',
    ).run();
    expect(notes()).toBe(2);
    requiredFixtureValue(
      win.command("edit.select-all"),
      'with the piano roll focused, Copy and Paste run once and Undo uses the history requires win.command("edit.select-all")',
    ).run();
    expect(editor.selection.get().length).toBe(2);
    requiredFixtureValue(
      win.command("edit.cut"),
      'with the piano roll focused, Copy and Paste run once and Undo uses the history requires win.command("edit.cut")',
    ).run();
    expect(notes()).toBe(0);
  } finally {
    remove();
    host.environment.dispose();
  }
});

function descendants(root: WidgetNode): WidgetNode[] {
  return [root, ...root.childNodes.flatMap(descendants)];
}

test("after a track row is pressed, Copy, Paste and Select All still act on the notes once", () => {
  const host = recordingEnvironment(800);
  const win = new Window({ frame: { name: "groove-track-edit" } });
  const { editor, view } = build(win);
  host.environment.mount(win);
  win.setVisibility(true).activate();
  const remove = addEditCommands(win);
  try {
    editor.add(0, 60);
    const notes = () =>
      requiredFixtureValue(editor.active.get(), "editor fixture has an active lane").notes.length;
    editor.selection.set(
      requiredFixtureValue(editor.active.get(), "editor fixture has an active lane").notes.map(
        (n) => n.id,
      ),
    );
    // A track row is a button with the track's name in it.
    const trackButton = descendants(view.handle.root).find(
      (node) =>
        node.kind === "button" &&
        descendants(node).some(
          (child) => child.state.content.text === "CH 1 · Acoustic Grand Piano",
        ),
    );
    expect(trackButton).toBeDefined();
    requiredFixtureValue(
      host.renderer.mounts.at(-1),
      "after a track row is pressed, Copy, Paste and Select All still act on the notes once requires host.renderer.mounts.at(-1)",
    ).inputs.observeFocus({
      id: requiredFixtureValue(
        trackButton,
        "after a track row is pressed, Copy, Paste and Select All still act on the notes once requires trackButton",
      ).id,
      focused: true,
    });
    editor.selection.set([]);
    requiredFixtureValue(
      win.command("edit.select-all"),
      'after a track row is pressed, Copy, Paste and Select All still act on the notes once requires win.command("edit.select-all")',
    ).run();
    expect(editor.selection.get().length).toBe(1);
    requiredFixtureValue(
      win.command("edit.copy"),
      'after a track row is pressed, Copy, Paste and Select All still act on the notes once requires win.command("edit.copy")',
    ).run();
    requiredFixtureValue(
      win.command("edit.paste"),
      'after a track row is pressed, Copy, Paste and Select All still act on the notes once requires win.command("edit.paste")',
    ).run();
    expect(notes()).toBe(2);
    // The roll keeps its own answer while it has the focus: one paste.
    requiredFixtureValue(
      host.renderer.mounts.at(-1),
      "after a track row is pressed, Copy, Paste and Select All still act on the notes once requires host.renderer.mounts.at(-1)",
    ).inputs.observeFocus({ id: view.handle.canvas.id, focused: true });
    requiredFixtureValue(
      win.command("edit.paste"),
      'after a track row is pressed, Copy, Paste and Select All still act on the notes once requires win.command("edit.paste")',
    ).run();
    expect(notes()).toBe(3);
  } finally {
    remove();
    host.environment.dispose();
  }
});

test("the titlebar menu is gone from the document config and the view", () => {
  const index = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
  expect(index).not.toContain("extraMenuItems");
  expect(index).not.toContain("titleMenu");
  const view = readFileSync(new URL("./view.ts", import.meta.url), "utf8");
  expect(view).not.toContain("win.menu(");
  expect(view).not.toContain("installAuxiliaryTitleMenu");
  // The window key handler keeps only the arrows; every other key it used to
  // handle is a command chord or an edit operation now.
  const handler = view.slice(
    view.indexOf("cx.window.onKey("),
    view.indexOf("const root = cx.window"),
  );
  expect(handler).toContain("ArrowUp");
  for (const gone of ['" "', '"Delete"', '"Backspace"', '"z"', '"c"', '"v"', '"a"'])
    expect(handler).not.toContain(gone);
});
