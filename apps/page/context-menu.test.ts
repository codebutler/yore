import { expect, test } from "bun:test";
import { Box, Window } from "../../sdk/gui/toolkit.ts";
import { addEditCommands } from "../../sdk/gui/internal/edit-commands.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { pageContextMenu } from "./context-menu.ts";
import { buildPageView, type PageViewOpts } from "./view.ts";

function setup(calls: string[] = []) {
  const host = recordingEnvironment(800);
  const win = new Window({ frame: { name: "page-context" } });
  const opts: PageViewOpts = {
    onCmd: (cmd) => calls.push(`cmd:${cmd}`),
    onBlockStyle: () => {},
    onFontFamily: () => {},
    onFontSize: () => {},
    onLink: () => calls.push("link"),
    onFancyText: () => {},
    onClipart: () => {},
    onFind: () => {},
    onReplace: () => {},
    onPrint: () => {},
    onShare: () => {},
    canShare: true,
    onColor: () => {},
    onColorOpen: () => {},
    onShareStatusClick: () => {},
  };
  const view = buildPageView(win, opts);
  host.environment.mount(win);
  win.setVisibility(true).activate();
  const remove = addEditCommands(win);
  return {
    win,
    view,
    done: () => {
      remove();
      view.dispose();
      host.environment.dispose();
    },
  };
}

const ROWS = [
  "edit.undo",
  "edit.redo",
  null,
  "edit.cut",
  "edit.copy",
  "edit.paste",
  "edit.select-all",
  null,
  "page.bold",
  "page.italic",
  "page.link",
];

test("the page's context menu rows are the window's commands, in order", () => {
  const { win, done } = setup();
  try {
    const items = pageContextMenu(win, { onLink: false }).items();
    expect(items.length).toBe(ROWS.length);
    ROWS.forEach((id, index) => {
      if (id === null) return expect(items[index]!.isSeparator()).toBe(true);
      const command = win.command(id)!;
      expect(items[index]!.getText()).toBe(command.getLabel());
      expect(items[index]!.getIcon()).toBe(command.getIcon());
      expect(items[index]!.isEnabled()).toBe(command.isEnabled());
      expect(items[index]!.getShortcutHint()).toBe(command.shortcutHint());
    });
  } finally {
    done();
  }
});

test("a link under the pointer makes the Link row an Edit Link row", () => {
  const { win, done } = setup();
  try {
    expect(pageContextMenu(win, { onLink: true }).items()[10]!.getText()).toBe("Edit Link…");
    expect(pageContextMenu(win, { onLink: false }).items()[10]!.getText()).toBe("Insert Link…");
  } finally {
    done();
  }
});

test("choosing Bold, Italic or Link runs its command once", () => {
  const calls: string[] = [];
  const { win, done } = setup(calls);
  try {
    const items = pageContextMenu(win, { onLink: false }).items();
    items[8]!.click();
    items[9]!.click();
    items[10]!.click();
    expect(calls).toEqual(["cmd:bold", "cmd:italic", "link"]);
  } finally {
    done();
  }
});

test("choosing an Edit row runs the focused surface's operation once", () => {
  // The rich-text editor needs a real renderer to edit; any surface that
  // declares the operations shows the same routing.
  const host = recordingEnvironment(800);
  const win = new Window({ frame: { name: "page-context-edit" } });
  const ran: string[] = [];
  const surface = new Box()
    .takeFocusOnPress()
    .editOperations(["select-all", "copy"])
    .onEditCommand((operation) => void ran.push(operation));
  win.child(surface);
  host.environment.mount(win);
  win.setVisibility(true).activate();
  const remove = addEditCommands(win);
  try {
    host.renderer.mounts.at(-1)!.inputs.observeFocus({ id: surface.id, focused: true });
    const items = pageContextMenu(win, { onLink: false }).items();
    // Cut is not declared, so its row is off; Copy and Select All are on.
    expect(items.map((i) => i.isEnabled())).toEqual([
      false,
      false,
      true,
      false,
      true,
      false,
      true,
      true,
    ]);
    items[4]!.click();
    items[6]!.click();
    expect(ran).toEqual(["copy", "select-all"]);
  } finally {
    remove();
    host.environment.dispose();
  }
});

test("a read-only page greys out the commands that change it, and so their rows", () => {
  const calls: string[] = [];
  const { win, view, done } = setup(calls);
  try {
    const items = pageContextMenu(win, { onLink: false }).items();
    expect(items[8]!.isEnabled()).toBe(true);
    view.setEditable(false);
    expect([8, 9, 10].map((i) => items[i]!.isEnabled())).toEqual([false, false, false]);
    items[8]!.click();
    expect(calls).toEqual([]);
    view.setEditable(true);
    expect(items[8]!.isEnabled()).toBe(true);
  } finally {
    done();
  }
});
