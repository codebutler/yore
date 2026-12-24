import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Box, Window } from "../../sdk/gui/toolkit.ts";
import { addEditCommands } from "../../sdk/gui/internal/edit-commands.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { pageContextMenu } from "./context-menu.ts";
import { createPageDriver, type PageEntry } from "./driver.ts";
import { buildPageView, type PageViewOpts } from "./view.ts";

const EMPTY_PAGE = { nodeType: 11, namespace: null, attributes: {}, childNodes: [] };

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
  win.visible(true).activate();
  const remove = addEditCommands(win);
  return {
    host,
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
      if (id === null) {
        expect(items[index].isSeparator()).toBe(true);
        return;
      }
      const command = requiredFixtureValue(
        win.command(id),
        "the page's context menu rows are the window's commands, in order requires win.command(id)",
      );
      expect(items[index].getText()).toBe(command.getLabel());
      expect(items[index].getIcon()).toBe(command.getIcon());
      expect(items[index].isEnabled()).toBe(command.isEnabled());
      expect(items[index].getShortcutHint()).toBe(command.shortcutHint());
    });
  } finally {
    done();
  }
});

test("a link under the pointer makes the Link row an Edit Link row", () => {
  const { win, done } = setup();
  try {
    expect(pageContextMenu(win, { onLink: true }).items()[10].getText()).toBe("Edit Link…");
    expect(pageContextMenu(win, { onLink: false }).items()[10].getText()).toBe("Insert Link…");
  } finally {
    done();
  }
});

test("choosing Bold, Italic or Link runs its command once", () => {
  const calls: string[] = [];
  const { win, done } = setup(calls);
  try {
    const items = pageContextMenu(win, { onLink: false }).items();
    items[8].click();
    items[9].click();
    items[10].click();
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
  win.visible(true).activate();
  const remove = addEditCommands(win);
  try {
    requiredFixtureValue(
      host.renderer.mounts.at(-1),
      "choosing an Edit row runs the focused surface's operation once requires host.renderer.mounts.at(-1)",
    ).inputs.observeFocus({ id: surface.id, focused: true });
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
    items[4].click();
    items[6].click();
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
    expect(items[8].isEnabled()).toBe(true);
    view.handle.setEditable(false);
    // One setter: the editor and the commands follow the same answer.
    expect(view.handle.editor.isEditable()).toBe(false);
    expect([8, 9, 10].map((i) => items[i].isEnabled())).toEqual([false, false, false]);
    items[8].click();
    expect(calls).toEqual([]);
    view.handle.setEditable(true);
    expect(view.handle.editor.isEditable()).toBe(true);
    expect(items[8].isEnabled()).toBe(true);
  } finally {
    done();
  }
});

test("a connected peer's editor and its format commands share one editability", () => {
  const { win, view, done } = setup();
  try {
    // A joining peer starts read-only, then becomes editable once connected
    // (index.ts's share-status path calls the same setter both times).
    view.handle.setEditable(false);
    expect(view.handle.editor.isEditable()).toBe(false);
    for (const id of ["page.bold", "page.link", "page.fancy-text", "page.clipart"])
      expect([
        id,
        requiredFixtureValue(
          win.command(id),
          "a connected peer's editor and its format commands share one editability requires win.command(id)",
        ).isEnabled(),
      ]).toEqual([id, false]);
    view.handle.setEditable(true);
    expect(view.handle.editor.isEditable()).toBe(true);
    for (const id of ["page.bold", "page.link", "page.fancy-text", "page.clipart"])
      expect([
        id,
        requiredFixtureValue(
          win.command(id),
          "a connected peer's editor and its format commands share one editability requires win.command(id)",
        ).isEnabled(),
      ]).toEqual([id, true]);
  } finally {
    done();
  }
});

test("editability has one owner: nothing sets the editor's editable state behind the view", () => {
  for (const file of ["./index.ts", "./driver.ts"]) {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    expect(source).not.toMatch(/surface\??\.setEditable\(/);
  }
  const share = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
  expect(share).toContain("entry.view.setEditable(editable)");
});

test("a right-click in the page, through the driver, focuses the editor first", () => {
  const host = recordingEnvironment(800);
  const win = new Window({ frame: { name: "page-driver-context" } });
  const view = buildPageView(win, {
    onCmd: () => {},
    onBlockStyle: () => {},
    onFontFamily: () => {},
    onFontSize: () => {},
    onLink: () => {},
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
  });
  host.environment.mount(win);
  win.visible(true).activate();
  const remove = addEditCommands(win);
  try {
    const entry = {
      win,
      view: view.handle,
      driver: null,
      // (A page with no file yet: what is asked here needs none.)
      id: null,
      path: "/Home/Documents/Page/x.page",
      surface: null,
      history: null,
      saveTimer: null,
      writable: true,
      isPeer: false,
      shareMod: null,
      shareInfo: null,
      unfollow: null,
      collabRead: () => "",
      collabCheckpointDocument: () => fixturePromise(() => ({ source: "", tree: EMPTY_PAGE })),
      collabReceive: () => Promise.resolve(null),
    } as unknown as PageEntry;
    const driver = createPageDriver(entry);
    // The load that follows needs a real renderer; the menu does not.
    driver.ready.catch(() => {});
    const commands = host.renderer.commands.length;
    host.renderer.commandResults.push({
      type: "rect",
      rect: { left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 },
    });
    host.renderer.emit({
      type: "rich-text-context-menu",
      id: view.handle.editor.id,
      sample: {
        clientX: 5,
        clientY: 5,
        modifiers: { shift: false, alt: false, ctrl: false, meta: false },
        selection: { from: 0, to: 0, direction: "forward" },
        selectedText: "",
        link: null,
        embed: null,
        editable: true,
      },
    });
    const sent = host.renderer.commands.slice(commands);
    // The editor was asked for the focus, so it is the Edit commands' target.
    expect(
      sent.some(
        (c) =>
          c.type === "rich-text" &&
          "id" in c &&
          c.id === view.handle.editor.id &&
          c.action.type === "focus",
      ),
    ).toBe(true);
  } finally {
    remove();
    host.environment.dispose();
  }
});

test("embed failures retain the mounted owner and original error through reentrant disposal", async () => {
  const { host, win, view, done } = setup();
  const checkpoint = spyOn(view.handle.editor, "checkpointHtml").mockImplementation(() =>
    Promise.resolve(""),
  );
  const entry: PageEntry = {
    win,
    view: view.handle,
    driver: null,
    id: null,
    path: null,
    surface: null,
    history: null,
    saveTimer: null,
    writable: true,
    isPeer: true,
    shareMod: null,
    shareInfo: null,
    unfollow: null,
    collabRead: () => "",
    collabCheckpointDocument: () => Promise.reject(new Error("uninitialized document checkpoint")),
    collabReceive: () => Promise.reject(new Error("uninitialized receiver")),
    collabAdmit: () => EMPTY_PAGE,
    collabWritten: ({ source }) => ({ html: source }),
    collabHistory: () => {},
  };
  // Supply the semantic editor-query port; the real controller and event
  // dispatch still run, while no rendering engine is needed for an empty peer.
  const history = spyOn(view.handle.editor, "history").mockReturnValue(null);
  const html = spyOn(view.handle.editor, "getHtml").mockReturnValue("");
  const plain = spyOn(view.handle.editor, "plainText").mockReturnValue("");
  const format = spyOn(view.handle.editor, "formatState").mockReturnValue({
    active: [],
    block: "",
  });
  const driver = createPageDriver(entry);
  const failure = new Error("embed snapshot failed");
  const own = spyOn(host.environment.retirement, "own");
  try {
    await driver.ready;
    html.mockImplementation(function (this: typeof view.handle.editor) {
      expect(this).toBe(view.handle.editor);
      win.dispose();
      throw failure;
    });
    host.renderer.emit({
      type: "rich-text-embed",
      id: view.handle.editor.id,
      embed: {
        id: "fancy-1",
        kind: "fancytext",
        from: 0,
        double: true,
        rect: { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 },
      },
    });
    expect(own).toHaveBeenCalledTimes(1);
    const error = await host.environment.retirement.settled().then(
      () => null,
      (reason: unknown) => reason,
    );
    expect(error).toBe(failure);
    expect(entry.id).toBeNull();
    expect(entry.path).toBeNull();
  } finally {
    html.mockRestore();
    history.mockRestore();
    plain.mockRestore();
    format.mockRestore();
    own.mockRestore();
    checkpoint.mockRestore();
    driver.cancelPendingUi();
    done();
  }
});
