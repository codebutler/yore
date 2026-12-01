import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { buildPageView, type PageViewOpts } from "./view.ts";

function recordingWindow(renderer: RecordingRenderer): Window {
  const root = new Window({ frame: { name: "page-commands", noTitlebar: true, noResize: true } });
  const mounted = root.mount(renderer, "page-commands");
  root.own(() => {
    mounted.unmount();
  });
  windowSystem(root).reveal(false);
  return root;
}

function opts(calls: string[], over: Partial<PageViewOpts> = {}): PageViewOpts {
  return {
    onCmd: (cmd) => calls.push(`cmd:${cmd}`),
    onBlockStyle: (v) => calls.push(`block:${v}`),
    onFontFamily: (v) => calls.push(`font:${v}`),
    onFontSize: (v) => calls.push(`size:${v}`),
    onLink: () => calls.push("link"),
    onFancyText: () => calls.push("fancy"),
    onClipart: () => calls.push("clipart"),
    onFind: () => calls.push("find"),
    onReplace: () => calls.push("replace"),
    onPrint: () => calls.push("print"),
    onShare: () => calls.push("share"),
    canShare: true,
    onColor: () => {},
    onColorOpen: () => {},
    onShareStatusClick: () => {},
    ...over,
  };
}

function build(renderer: RecordingRenderer, o: PageViewOpts) {
  return buildPageView(recordingWindow(renderer), o);
}

/** A key press on the focused editor, as the renderer reports it. */
function press(renderer: RecordingRenderer, id: string, key: string, mods = {}) {
  return renderer.emit({
    type: "key",
    id,
    kind: "down",
    key,
    code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
    modifiers: { shift: false, ctrl: false, meta: false, alt: false, ...mods },
    repeat: false,
    composing: false,
  });
}

const IDS = [
  "page.bold",
  "page.italic",
  "page.underline",
  "page.strike",
  "page.subscript",
  "page.superscript",
  "page.align-left",
  "page.align-center",
  "page.align-right",
  "page.bullet-list",
  "page.numbered-list",
  "page.outdent",
  "page.indent",
  "page.link",
  "page.fancy-text",
  "page.clipart",
  "page.find",
  "page.replace",
  "page.print",
  "page.share",
];

test("Page declares its commands, a title list and the default toolbar", () => {
  const view = build(new RecordingRenderer(), opts([]));
  const win = view.handle.root;
  const ids = win.commands().map((c) => c.id);
  for (const id of IDS) expect(ids).toContain(id);
  expect(win.getTitleCommands()).toEqual(["page.print", "separator", "page.share"]);
  expect(win.toolbarEntries()).toEqual([
    "page.block-style",
    "page.font",
    "page.font-size",
    "separator",
    "page.bold",
    "page.italic",
    "page.underline",
    "page.strike",
    "page.subscript",
    "page.superscript",
    "separator",
    "page.color",
  ]);
  expect(win.toolbarItems().map((item) => item.id)).toEqual([
    "page.block-style",
    "page.font",
    "page.font-size",
    "page.color",
  ]);
  expect(win.command("page.bold")?.getGroup()).toBe("Format");
  expect(win.command("page.link")?.getGroup()).toBe("Insert");
  expect(win.command("page.print")?.getIcon()).toBe("printer");
  expect(win.command("page.share")?.getIcon()).toBe("handshake");
  // Find reads as every editor's Find (find.find): "Find…", in Edit.
  const find = requiredFixtureValue(
    win.command("page.find"),
    'Page declares its commands, a title list and the default toolbar requires win.command("page.find")',
  );
  expect([find.getLabel(), find.getGroup(), find.getIcon()]).toEqual(["Find…", "Edit", "search"]);
  view.dispose();
});

test("the titlebar menu rows are gone from the document config", () => {
  const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
  expect(source).not.toContain("extraMenuItems");
});

test("a format command is checked from the caret's active states", () => {
  const calls: string[] = [];
  const view = build(new RecordingRenderer(), opts(calls));
  const win = view.handle.root;
  const bold = requiredFixtureValue(
    win.command("page.bold"),
    'a format command is checked from the caret\'s active states requires win.command("page.bold")',
  );
  expect(bold.isChecked()).toBe(false);
  view.handle.setActiveCmds(new Set(["bold", "insertOrderedList"]));
  expect(bold.isChecked()).toBe(true);
  expect(win.command("page.numbered-list")?.isChecked()).toBe(true);
  expect(win.command("page.italic")?.isChecked()).toBe(false);
  // Indent is a command, not a state the caret is in.
  expect(win.command("page.indent")?.isChecked()).toBeNull();
  bold.run();
  requiredFixtureValue(
    win.command("page.indent"),
    'a format command is checked from the caret\'s active states requires win.command("page.indent")',
  ).run();
  expect(calls).toEqual(["cmd:bold", "cmd:indent"]);
  view.dispose();
});

test("each converted chord runs its command once, with the editor focused", () => {
  const calls: string[] = [];
  const renderer = new RecordingRenderer();
  const view = build(renderer, opts(calls));
  const id = view.handle.editor.id;
  for (const [key, label] of [
    ["f", "find"],
    ["h", "replace"],
    ["p", "print"],
    ["b", "cmd:bold"],
    ["i", "cmd:italic"],
    ["u", "cmd:underline"],
  ] as const) {
    calls.length = 0;
    const response = press(renderer, id, key, { ctrl: true });
    expect(calls).toEqual([label]);
    expect(response).toMatchObject({ type: "consume" });
  }
  // A plain key is no chord.
  calls.length = 0;
  press(renderer, id, "p");
  expect(calls).toEqual([]);
  view.dispose();
});

test("the YoreLink command follows whether the document is shared", () => {
  const view = build(new RecordingRenderer(), opts([]));
  const share = requiredFixtureValue(
    view.handle.root.command("page.share"),
    'the YoreLink command follows whether the document is shared requires view.root.command("page.share")',
  );
  expect(share.getLabel()).toBe("YoreLink…");
  view.handle.setSharing(true);
  expect(share.getLabel()).toBe("Stop YoreLink");
  view.handle.setSharing(false);
  expect(share.getLabel()).toBe("YoreLink…");
  view.dispose();
});

test("a joining peer's window has the same commands but no YoreLink one, and no doc.*", () => {
  const calls: string[] = [];
  const view = build(new RecordingRenderer(), opts(calls, { canShare: false }));
  const win = view.handle.root;
  expect(win.command("page.share")).toBeNull();
  expect(win.commands().some((c) => c.id.startsWith("doc."))).toBe(false);
  expect(win.getTitleCommands()).toEqual(["page.print"]);
  expect(win.command("page.print")).toBeDefined();
  view.dispose();
});
