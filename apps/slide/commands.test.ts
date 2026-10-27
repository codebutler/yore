import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import { Window, type Widget } from "../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { windowFrameNode } from "../../sdk/gui/internal/window-frame/frame-node.ts";
import { buildSlideView, type SlideViewOpts } from "./view.ts";

function recordingWindow(renderer = new RecordingRenderer()): Window {
  const root = new Window({ frame: { name: "slide-commands", noResize: true } });
  const mounted = root.mount(renderer, "slide-commands");
  root.own(() => mounted.unmount());
  windowSystem(root).reveal(false);
  return root;
}

function opts(calls: string[] = [], over: Partial<SlideViewOpts> = {}): SlideViewOpts {
  const record = (name: string) => () => void calls.push(name);
  return {
    onToolPick() {},
    onClipart() {},
    onBgToggle: record("bg"),
    onNewCard: record("new-card"),
    onNewBg: record("new-bg"),
    onDuplicateCard: record("duplicate-card"),
    onDeleteCard: record("delete-card"),
    onPrint: record("print"),
    onShare: record("share"),
    canShare: true,
    onPlay: record("play"),
    onPresent: record("present"),
    onPlayStop() {},
    onPrev() {},
    onNext() {},
    onCardLabelClick() {},
    onPaintToolPick() {},
    onPaintSize() {},
    onShareStatusClick() {},
    ...over,
  };
}

const IDS = [
  "slide.edit-background",
  "slide.new-card",
  "slide.new-background",
  "slide.duplicate-card",
  "slide.delete-card",
  "slide.card",
  "slide.play",
  "slide.present",
  "slide.print",
  "slide.share",
];

/** Whether the window's frame draws a toolbar slot now (the slot is the frame's
 *  `WindowToolbar` child; there is no public accessor for it). */
function slotShown(win: Window): boolean {
  return windowFrameNode(win).childNodes.some(
    (child) =>
      child.constructor.name === "WindowToolbar" && !(child as unknown as Widget).isHidden(),
  );
}

function press(renderer: RecordingRenderer, id: number, key: string, shift = false) {
  return renderer.emit({
    type: "key",
    id,
    kind: "down",
    key,
    code: `Key${key.toUpperCase()}`,
    modifiers: { shift, ctrl: true, meta: false, alt: false },
    repeat: false,
    composing: false,
  });
}

test("Slide declares its commands, a title list and the default toolbar", () => {
  const view = buildSlideView(recordingWindow(), opts());
  const win = view.root;
  const ids = win.commands().map((c) => c.id);
  for (const id of IDS) expect(ids).toContain(id);
  expect(win.getTitleCommands()).toEqual(["slide.print", "slide.card", "separator", "slide.share"]);
  expect(win.toolbarEntries()).toEqual([
    "slide.edit-background",
    "separator",
    "slide.new-card",
    "slide.new-background",
    "slide.delete-card",
    "separator",
    "slide.play",
    "slide.present",
  ]);
  expect(win.command("slide.edit-background")?.getIcon()).toBe("section-copy");
  expect(win.command("slide.new-card")?.getIcon()).toBe("plus");
  expect(win.command("slide.new-background")?.getIcon()).toBe("section-plus");
  expect(win.command("slide.delete-card")?.getIcon()).toBe("trash");
  expect(win.command("slide.duplicate-card")?.getIcon()).toBe("copy");
  // One glyph, one meaning: no two Slide commands share an icon.
  const icons = win
    .commands()
    .map((c) => c.getIcon())
    .filter((icon): icon is string => icon !== null && icon !== "");
  expect(new Set(icons).size).toBe(icons.length);
  expect(win.command("slide.play")?.getIcon()).toBe("play");
  expect(win.command("slide.present")?.getIcon()).toBe("expand");
  expect(win.command("slide.print")?.getIcon()).toBe("printer");
  expect(win.command("slide.share")?.getIcon()).toBe("handshake");
  expect(win.command("slide.new-card")?.getGroup()).toBe("Card");
  expect(win.command("slide.play")?.getGroup()).toBe("Show");
  expect(win.command("slide.print")?.getGroup()).toBe("File");
  expect(win.command("slide.share")?.getGroup()).toBe("Share");
  expect(win.command("slide.duplicate-card")?.getShortcuts()).toEqual(["mod+d"]);
  expect(win.command("slide.print")?.getShortcuts()).toEqual(["mod+p"]);
});

test("slide.card is a submenu of the Card commands", () => {
  const view = buildSlideView(recordingWindow(), opts());
  const card = view.root.command("slide.card")!;
  expect(card.getChildren().map((c) => c.id)).toEqual([
    "slide.new-card",
    "slide.duplicate-card",
    "slide.delete-card",
  ]);
});

test("the titlebar menu rows are gone from the document config", () => {
  const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
  expect(source).not.toContain("extraMenuItems");
  expect(source).not.toContain("titleMenu");
});

test("play hides the slot and stop restores it", () => {
  const view = buildSlideView(recordingWindow(), opts());
  const win = view.root;
  expect(slotShown(win)).toBe(true);
  view.setPlayActive(true);
  expect(slotShown(win)).toBe(false);
  // Hiding is not the user's choice, and the commands still have their chords.
  expect(win.toolbarHidden()).toBe(false);
  view.setPlayActive(false);
  expect(slotShown(win)).toBe(true);
});

test("the authoring gate disables the Card commands, not Play or Print", () => {
  const view = buildSlideView(recordingWindow(), opts());
  const win = view.root;
  view.setAuthoringEnabled(false);
  for (const id of [
    "slide.new-card",
    "slide.new-background",
    "slide.duplicate-card",
    "slide.delete-card",
  ])
    expect(win.command(id)?.isEnabled()).toBe(false);
  for (const id of ["slide.play", "slide.present", "slide.print", "slide.edit-background"])
    expect(win.command(id)?.isEnabled()).toBe(true);
  view.setAuthoringEnabled(true);
  expect(win.command("slide.new-card")?.isEnabled()).toBe(true);
});

test("Delete Card is off on a one-card stack and on while the gate is closed", () => {
  const view = buildSlideView(recordingWindow(), opts());
  const command = view.root.command("slide.delete-card")!;
  // A fresh view has one card.
  expect(command.isEnabled()).toBe(false);
  view.setCardCount(2);
  expect(command.isEnabled()).toBe(true);
  view.setAuthoringEnabled(false);
  expect(command.isEnabled()).toBe(false);
  view.setAuthoringEnabled(true);
  view.setCardCount(1);
  expect(command.isEnabled()).toBe(false);
});

test("Edit Background is a toggle checked from the background view", () => {
  const view = buildSlideView(recordingWindow(), opts());
  const command = view.root.command("slide.edit-background")!;
  expect(command.isChecked()).toBe(false);
  view.setBgActive(true);
  expect(command.isChecked()).toBe(true);
});

test("each command dispatches to the app", () => {
  const calls: string[] = [];
  const view = buildSlideView(recordingWindow(), opts(calls));
  view.setCardCount(2);
  for (const id of IDS.filter((id) => id !== "slide.card")) view.root.command(id)?.run();
  expect(calls).toEqual([
    "bg",
    "new-card",
    "new-bg",
    "duplicate-card",
    "delete-card",
    "play",
    "present",
    "print",
    "share",
  ]);
});

test("Ctrl/Cmd+D and Ctrl/Cmd+P each run their command once", () => {
  const renderer = new RecordingRenderer();
  const calls: string[] = [];
  const view = buildSlideView(recordingWindow(renderer), opts(calls));
  press(renderer, view.stageHost.id, "d");
  expect(calls).toEqual(["duplicate-card"]);
  calls.length = 0;
  press(renderer, view.stageHost.id, "p");
  expect(calls).toEqual(["print"]);
});

test("the chord does nothing while the authoring gate is closed", () => {
  const renderer = new RecordingRenderer();
  const calls: string[] = [];
  const view = buildSlideView(recordingWindow(renderer), opts(calls));
  view.setAuthoringEnabled(false);
  press(renderer, view.stageHost.id, "d");
  expect(calls).toEqual([]);
});

test("the YoreLink command follows whether the stack is shared", () => {
  const view = buildSlideView(recordingWindow(), opts());
  const share = view.root.command("slide.share")!;
  expect(share.getLabel()).toBe("YoreLink…");
  view.setSharing(true);
  expect(share.getLabel()).toBe("Stop YoreLink");
  view.setSharing(false);
  expect(share.getLabel()).toBe("YoreLink…");
});

test("a joining peer's window has the same commands but no YoreLink one, and no doc.*", () => {
  const view = buildSlideView(recordingWindow(), opts([], { canShare: false }));
  const win = view.root;
  expect(win.command("slide.share")).toBeNull();
  expect(win.commands().some((c) => c.id.startsWith("doc."))).toBe(false);
  expect(win.getTitleCommands()).toEqual(["slide.print", "slide.card"]);
  expect(win.command("slide.play")).toBeDefined();
});

test("while a card's text is edited, Ctrl/Cmd+D stays with the text", () => {
  const renderer = new RecordingRenderer();
  const calls: string[] = [];
  const view = buildSlideView(recordingWindow(renderer), opts(calls));
  view.setEditingText(true);
  expect(view.root.command("slide.duplicate-card")?.isEnabled()).toBe(false);
  press(renderer, view.stageHost.id, "d");
  expect(calls).toEqual([]);
  view.setEditingText(false);
  press(renderer, view.stageHost.id, "d");
  expect(calls).toEqual(["duplicate-card"]);
});
