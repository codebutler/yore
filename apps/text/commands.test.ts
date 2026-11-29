import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import { Button, Menu, Window, type Widget } from "../../sdk/gui/toolkit.ts";
import { signal } from "../../sdk/std/signal.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { isReadingAloud } from "./text-model.ts";
import { buildTextView, type TextViewOpts } from "./view.ts";

function recordingWindow(renderer: RecordingRenderer): Window {
  const root = new Window({ frame: { name: "commands-window", noTitlebar: true, noResize: true } });
  const mounted = root.mount(renderer, "commands-window");
  root.own(() => {
    mounted.unmount();
  });
  windowSystem(root).reveal(false);
  return root;
}

function opts(calls: string[], over: Partial<TextViewOpts> = {}): TextViewOpts {
  return {
    initialDoc: "",
    language: null,
    readOnly: false,
    wordWrap: signal(false),
    voiceMenu: new Menu(),
    speaking: () => false,
    onChange: () => {},
    onUserEdit: () => {},
    onSelectionChange: () => {},
    onPreviewToggle: () => calls.push("preview"),
    onWordWrapToggle: () => calls.push("wrap"),
    onSpeakToggle: () => calls.push("speak"),
    onShare: () => calls.push("share"),
    onShareStatusClick: () => {},
    ...over,
  };
}

test("Text declares its commands, a title list and an empty default toolbar", () => {
  const view = buildTextView(recordingWindow(new RecordingRenderer()), opts([]));
  const win = view.handle.root;
  const ids = win.commands().map((c) => c.id);
  for (const id of ["text.preview", "text.word-wrap", "text.voice"]) expect(ids).toContain(id);
  // Text does not print today, so there is no print command.
  expect(ids).not.toContain("text.print");
  // Word Wrap and Voice ▸ as specified, with the Speak and YoreLink rows the
  // titlebar menu also carried (dropping them would lose Text's sharing).
  expect(win.getTitleCommands()).toEqual([
    "text.word-wrap",
    "separator",
    "text.speak",
    "text.voice",
    "separator",
    "text.share",
  ]);
  // An empty toolbar by default (Customize Toolbar… adds to it): a fresh
  // profile's Text window looks as it did.
  expect(win.toolbarEntries()).toEqual([]);
  expect(win.command("text.word-wrap")?.getGroup()).toBe("View");
  expect(win.command("text.voice")?.getGroup()).toBe("Speech");
  expect(win.command("text.preview")?.getIcon()).toBe("eye");
  view.dispose();
});

test("the commands follow and drive the view's state", () => {
  const calls: string[] = [];
  const wordWrap = signal(false);
  const voiceMenu = new Menu();
  const view = buildTextView(
    recordingWindow(new RecordingRenderer()),
    opts(calls, { wordWrap, voiceMenu }),
  );
  const win = view.handle.root;

  const wrap = requiredFixtureValue(
    win.command("text.word-wrap"),
    'the commands follow and drive the view\'s state requires win.command("text.word-wrap")',
  );
  expect(wrap.isChecked()).toBe(false);
  wordWrap.set(true);
  expect(wrap.isChecked()).toBe(true);
  wrap.run();
  expect(calls).toEqual(["wrap"]);

  expect(win.command("text.voice")?.getSubmenu()).toBe(voiceMenu);

  // The preview toggle is only offered for a previewable file.
  const preview = requiredFixtureValue(
    win.command("text.preview"),
    'the commands follow and drive the view\'s state requires win.command("text.preview")',
  );
  expect(preview.isEnabled()).toBe(false);
  // Not previewable: greyed out, and not checked (no preview is on).
  expect(preview.isChecked()).toBe(false);
  view.handle.setPreviewToggleVisible(true);
  expect(preview.isEnabled()).toBe(true);
  expect(preview.isChecked()).toBe(true);
  view.handle.setPreviewToggleActive(false);
  expect(preview.isChecked()).toBe(false);
  expect(preview.getTooltip()).toBe("Show preview");
  preview.run();
  expect(calls).toEqual(["wrap", "preview"]);
  view.dispose();
});

test("the statusbar's eye is the Preview command's button, shown for a previewable file", () => {
  const calls: string[] = [];
  const renderer = new RecordingRenderer();
  const view = buildTextView(recordingWindow(renderer), opts(calls));
  const all = (node: Widget): Widget[] => [
    node,
    ...node.childNodes.flatMap((child) => all(child as Widget)),
  ];
  const eye = all(view.handle.root).find(
    (node) =>
      node instanceof Button && node.childNodes.some((child) => child.state.content.icon === "eye"),
  ) as Button;
  expect(eye).toBeDefined();
  expect(eye.isHidden()).toBe(true);
  view.handle.setPreviewToggleVisible(true);
  expect(eye.isHidden()).toBe(false);
  expect(eye.state.content.tooltip).toBe("Hide preview");
  renderer.emit({
    type: "press",
    id: eye.id,
    button: 0,
    clientX: 1,
    clientY: 1,
    clickCount: 1,
    bounds: { left: 0, top: 0, right: 2, bottom: 2, width: 2, height: 2 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  expect(calls).toEqual(["preview"]);
  view.dispose();
});

test("the YoreLink row follows whether the document is shared", () => {
  const view = buildTextView(recordingWindow(new RecordingRenderer()), opts([]));
  const share = requiredFixtureValue(
    view.handle.root.command("text.share"),
    'the YoreLink row follows whether the document is shared requires view.root.command("text.share")',
  );
  expect(share.getLabel()).toBe("YoreLink…");
  expect([share.getGroup(), share.getIcon()]).toEqual(["Share", "handshake"]);
  // Sharing has begun, before any status has arrived.
  view.handle.setSharing(true);
  expect(share.getLabel()).toBe("Stop YoreLink");
  view.handle.setSharing(false);
  expect(share.getLabel()).toBe("YoreLink…");
  view.dispose();
});

test("a joining peer's window has no YoreLink command, nor a row for it", () => {
  const view = buildTextView(
    recordingWindow(new RecordingRenderer()),
    opts([], { onShare: undefined }),
  );
  expect(view.handle.root.command("text.share")).toBeNull();
  expect(view.handle.root.getTitleCommands()).toEqual([
    "text.word-wrap",
    "separator",
    "text.speak",
    "text.voice",
  ]);
  view.dispose();
});

test("the Speak row follows speech started after the window mounted", () => {
  // Text's real wiring: the entry is only known once the window has mounted,
  // so the first evaluation sees none; speech starting later must still flip
  // the label.
  const speakingEntry = signal<object | null>(null);
  let entry: object | undefined;
  const view = buildTextView(
    recordingWindow(new RecordingRenderer()),
    opts([], { speaking: () => isReadingAloud(speakingEntry, () => entry) }),
  );
  const speak = requiredFixtureValue(
    view.handle.root.command("text.speak"),
    'the Speak row follows speech started after the window mounted requires view.root.command("text.speak")',
  );
  expect(speak.getLabel()).toBe("Speak");
  entry = {};
  speakingEntry.set(entry);
  expect(speak.getLabel()).toBe("Stop Speaking");
  // Another window's document being read does not mark this one.
  speakingEntry.set({});
  expect(speak.getLabel()).toBe("Speak");
  view.dispose();
});

test("the titlebar no longer carries Text's rows", () => {
  const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
  expect(source).not.toContain("extraMenuItems");
});
