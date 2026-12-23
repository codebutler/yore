import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { Command } from "../../commands.ts";
import { computed, signal } from "../../../std/signal.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { recordingEnvironment } from "../../test-environment.ts";
import type { KeyInput } from "../../../platform/keyboard.ts";
import { Menu } from "../menu-tree.ts";
import { submenuList, type PaletteWindow } from "../palette-model.ts";
import { PaletteSearch } from "../palette-search.ts";
import { openCommandPalette, type CommandPalette } from "./command-palette.ts";
import type { ListView } from "./list-view.ts";

const rectangle = {
  type: "rect",
  rect: { left: 0, top: 0, right: 400, bottom: 300, width: 400, height: 300 },
} as const;

const key = (value: string): KeyInput => ({
  kind: "down",
  key: value,
  code: value,
  keyCode: 0,
  location: 0,
  repeat: false,
  shift: false,
  alt: false,
  ctrl: false,
  meta: false,
  inText: true,
  composing: false,
  preventDefault() {},
  consume() {},
});

function fixture(commands: readonly Command[], title: readonly string[] = []) {
  const host = recordingEnvironment(800);
  // Measurements the popover asks for; a scroll-to command takes one too.
  for (let i = 0; i < 64; i++) host.renderer.commandResults.push(rectangle);
  const window: PaletteWindow = { commands: () => commands, getTitleCommands: () => title };
  const open = (
    extra: {
      searches?: readonly PaletteSearch[];
      query?: string;
    } = {},
  ) =>
    openCommandPalette(
      { window, at: { center: 200, top: 30 }, width: 400, ...extra },
      host.environment,
    );
  return { host, open };
}

function click(host: ReturnType<typeof recordingEnvironment>, id: number) {
  host.renderer.emit({
    type: "press",
    id,
    button: 0,
    clientX: 10,
    clientY: 10,
    clickCount: 1,
    bounds: { left: 0, top: 0, right: 100, bottom: 30, width: 100, height: 30 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
}

const labels = (palette: CommandPalette) => palette.entries().map((entry) => entry.label);

const ran: string[] = [];
const cmd = (id: string, label: string, group = "") =>
  new Command(id, label).group(group).onRun(() => void ran.push(id));

test("push, back, back at root is a no-op", () => {
  const card = cmd("card", "Card").submenu([cmd("card.new", "New Card")]);
  const { host, open } = fixture([cmd("window.close", "Close", "Window"), card], ["card"]);
  try {
    const palette = open();
    expect(palette.depth()).toBe(1);
    expect(labels(palette)).toEqual(["Card", "", "Window"]);
    // The root cannot be popped.
    palette.back();
    expect(palette.depth()).toBe(1);
    // ← and Backspace on an empty field do nothing at the root either.
    host.keyboard.dispatch(key("ArrowLeft"));
    expect(palette.depth()).toBe(1);
    // The curated list chooses no row: Enter does nothing until the user arrows.
    expect(palette.entries().some((entry) => entry.chosen)).toBe(false);
    host.keyboard.dispatch(key("Enter"));
    expect(palette.depth()).toBe(1);
    expect(palette.lifecycle).toBe("mounted");
    // Enter on a row that opens pushes its list, with a back row.
    host.keyboard.dispatch(key("ArrowDown"));
    host.keyboard.dispatch(key("Enter"));
    expect(palette.depth()).toBe(2);
    expect(labels(palette)).toEqual(["Card", "", "New Card"]);
    // The back row is the list's title, ruled off; the first command is chosen.
    expect(palette.entries()[0].kind).toBe("back");
    expect(palette.entries()[2].chosen).toBe(true);
    host.keyboard.dispatch(key("Backspace"));
    expect(palette.depth()).toBe(1);
    // → also opens; the back row pops.
    host.keyboard.dispatch(key("ArrowDown"));
    host.keyboard.dispatch(key("ArrowRight"));
    expect(palette.depth()).toBe(2);
    palette.pick(0);
    expect(palette.depth()).toBe(1);
    expect(palette.lifecycle).toBe("mounted");
    palette.push(submenuList(card));
    expect(palette.depth()).toBe(2);
    palette.back();
    palette.back();
    expect(palette.depth()).toBe(1);
  } finally {
    host.environment.dispose();
  }
});

test("nothing is chosen in the curated list; a query chooses its best match", () => {
  const { host, open } = fixture(
    [cmd("edit.undo", "Undo", "Edit"), cmd("window.close", "Close", "Window")],
    [],
  );
  ran.length = 0;
  try {
    const palette = open();
    expect(palette.entries().some((entry) => entry.chosen)).toBe(false);
    // An accidental Enter on open runs nothing.
    host.keyboard.dispatch(key("Enter"));
    expect(ran).toEqual([]);
    expect(palette.lifecycle).toBe("mounted");
    // Typing chooses the best match, and Enter runs it.
    palette.type("clo");
    expect(palette.entries()[0].chosen).toBe(true);
    // Clearing the query goes back to no choice.
    palette.type("");
    expect(palette.entries().some((entry) => entry.chosen)).toBe(false);
    palette.type("clo");
    host.keyboard.dispatch(key("Enter"));
    expect(ran).toEqual(["window.close"]);
  } finally {
    host.environment.dispose();
  }
});

test("a pushed list, a popped one and a new query start at the top", () => {
  const card = cmd("card", "Card").submenu([cmd("card.new", "New Card")]);
  const { host, open } = fixture([cmd("window.close", "Close", "Window"), card], ["card"]);
  try {
    const palette = open();
    const scrolledTop = () =>
      host.renderer.commands.filter(
        (command) => command.type === "scroll-to" && command.top === 0 && command.left === 0,
      ).length;
    let before = scrolledTop();
    host.keyboard.dispatch(key("ArrowDown"));
    host.keyboard.dispatch(key("Enter"));
    expect(palette.depth()).toBe(2);
    expect(scrolledTop()).toBeGreaterThan(before);
    before = scrolledTop();
    palette.back();
    expect(scrolledTop()).toBeGreaterThan(before);
    before = scrolledTop();
    palette.type("clo");
    expect(scrolledTop()).toBeGreaterThan(before);
  } finally {
    host.environment.dispose();
  }
});

test("typing in a pushed list searches only that list", () => {
  const card = cmd("card", "Card").submenu([
    cmd("card.new", "New Card"),
    cmd("card.delete", "Delete Card"),
  ]);
  const { host, open } = fixture([cmd("window.minimize", "Minimize", "Window"), card], ["card"]);
  try {
    const palette = open();
    // At the root, typing searches everything, children as "Parent ▸ Child".
    palette.type("new");
    expect(labels(palette)).toEqual(["Card ▸ New Card"]);
    palette.type("mini");
    expect(labels(palette)).toEqual(["Minimize"]);
    palette.type("");
    palette.pick(0);
    expect(palette.depth()).toBe(2);
    palette.type("mini");
    expect(labels(palette)).toEqual([]);
    palette.type("del");
    expect(labels(palette)).toEqual(["Delete Card"]);
    // Picking a found command runs it and closes the palette.
    ran.length = 0;
    host.keyboard.dispatch(key("Enter"));
    expect(ran).toEqual(["card.delete"]);
    expect(palette.lifecycle).toBe("disposed");
  } finally {
    host.environment.dispose();
  }
});

test("picking a disabled row does nothing", () => {
  const { host, open } = fixture(
    [cmd("save", "Save").enabled(false), cmd("window.close", "Close", "Window")],
    ["save"],
  );
  try {
    const palette = open();
    const save = palette.entries()[0];
    expect(save.label).toBe("Save");
    expect(save.disabled).toBe(true);
    // The dimmed row says so to assistive technology too.
    type Node = {
      state: { content: { text?: string }; semantics: { disabled?: boolean } };
      children: readonly Node[];
    };
    const texts = (node: Node): string[] => [
      ...(node.state.content.text ? [node.state.content.text] : []),
      ...node.children.flatMap(texts),
    ];
    const disabled: string[][] = [];
    const walk = (node: Node) => {
      if (node.state.semantics.disabled) disabled.push(texts(node));
      node.children.forEach(walk);
    };
    walk(widgetKernel(palette).snapshot() as unknown as Node);
    expect(disabled.some((row) => row.includes("Save"))).toBe(true);
    expect(disabled.some((row) => row.includes("Close"))).toBe(false);
    ran.length = 0;
    palette.pick(0);
    expect(ran).toEqual([]);
    expect(palette.lifecycle).toBe("mounted");
    // Search keeps it, still dimmed and still inert.
    palette.type("save");
    expect(palette.entries().map((e) => [e.label, e.disabled])).toEqual([["Save", true]]);
    host.keyboard.dispatch(key("Enter"));
    expect(ran).toEqual([]);
    expect(palette.lifecycle).toBe("mounted");
  } finally {
    host.environment.dispose();
  }
});

test("checked toggles show checked", () => {
  const wrap = cmd("wrap", "Word Wrap").checked(true);
  const ruler = cmd("ruler", "Ruler").checked(false);
  const { host, open } = fixture(
    [wrap, ruler, cmd("window.close", "Close", "Window")],
    ["wrap", "ruler"],
  );
  try {
    const palette = open();
    expect(palette.entries().map((e) => [e.label, e.checked])).toEqual([
      ["Word Wrap", true],
      ["Ruler", false],
      ["", false],
      ["Window", false],
    ]);
    // A toggle flipped while the palette is open shows at once.
    wrap.checked(false);
    expect(palette.entries()[0].checked).toBe(false);
  } finally {
    host.environment.dispose();
  }
});

test("a radio command shows a radio dot, not a check mark", () => {
  const level = signal("strict");
  const levels = (["standard", "strict"] as const).map((value) =>
    cmd(value, value === "strict" ? "Strict" : "Standard")
      .indicator("radio")
      .bindChecked(computed(() => level.get() === value)),
  );
  const wrap = cmd("wrap", "Word Wrap").checked(true);
  const { host, open } = fixture([...levels, wrap], ["standard", "strict", "wrap"]);
  try {
    const palette = open();
    const shown = palette
      .entries()
      .filter((e) => e.label)
      .map((e) => [e.label, e.checked, e.indicator ?? "check"]);
    expect(shown).toEqual([
      ["Standard", false, "radio"],
      ["Strict", true, "radio"],
      ["Word Wrap", true, "check"],
    ]);
    // The rows draw the dot for the chosen choice and the check for the toggle.
    const icons: string[] = [];
    const walk = (node: {
      state: { content: { icon?: string } };
      children: readonly unknown[];
    }) => {
      if (node.state.content.icon) icons.push(node.state.content.icon);
      for (const child of node.children) walk(child as typeof node);
    };
    walk(widgetKernel(palette).snapshot());
    expect(icons.filter((name) => name === "radio-on").length).toBe(1);
    expect(icons.filter((name) => name === "check").length).toBe(1);
  } finally {
    host.environment.dispose();
  }
});

test("a command's Menu submenu pushes its rows, checks and radios shown", async () => {
  const log: string[] = [];
  const view = cmd("view", "View").submenu(
    new Menu().replaceItems([
      new Menu("Spelling").indicator("check").checked(true),
      new Menu("Dark").indicator("radio").checked(true),
      new Menu().separator(),
      new Menu("Zoom In").onClick(() => void log.push("zoom")),
    ]),
  );
  const { host, open } = fixture([view, cmd("window.close", "Close", "Window")], ["view"]);
  try {
    const palette = open();
    expect(labels(palette)).toEqual(["View", "", "Window"]);
    palette.pick(0);
    // A Menu's rows are read as it opens.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(palette.depth()).toBe(2);
    expect(
      palette.entries().map((e) => [e.kind, e.label, e.checked, e.indicator ?? "check"]),
    ).toEqual([
      ["back", "View", false, "check"],
      ["separator", "", false, "check"],
      ["menu", "Spelling", true, "check"],
      ["menu", "Dark", true, "radio"],
      ["separator", "", false, "check"],
      ["menu", "Zoom In", false, "check"],
    ]);
    palette.pick(5);
    expect(log).toEqual(["zoom"]);
    expect(palette.lifecycle).toBe("disposed");
  } finally {
    host.environment.dispose();
  }
});

test("a window opens its palette with its commands and searches", async () => {
  const { Window, windowSystem } = await import("./window.ts");
  const { PaletteSearch } = await import("../palette-search.ts");
  const { Button } = await import("./button.ts");
  const host = recordingEnvironment(800);
  try {
    const button = new Button("Go");
    const win = new Window({ frame: { name: "palette-window" } });
    win.child(button);
    const log: string[] = [];
    win
      .addCommand(new Command("app.print", "Print…").onRun(() => void log.push("print")))
      .titleCommands(["app.print"])
      .addCommand(
        new Command("window.close", "Close")
          .group("Window")
          .onRun(() => void log.push(`close, focus ${String(focusedId())}`)),
      );
    const notes = new PaletteSearch("@", "Go to a note")
      .onItemsNeeded(() => notes.items([{ id: "a", label: "Apples" }]))
      .onPick(({ id }) => void log.push(`note ${id}`));
    win.addPaletteSearch(notes);
    // Every measurement answers with a box.
    const command = host.renderer.command.bind(host.renderer);
    host.renderer.command = (tree, request) =>
      request.type === "measure" ? rectangle : command(tree, request);
    host.environment.mount(win);
    // A shown, active window: its content can hold the focus.
    win.visible(true).activate();
    // The last widget the renderer was asked to focus.
    const focusedId = () => host.renderer.focusRequests.at(-1)?.id ?? null;
    // The renderer reports the button focused.
    host.renderer.mounts[0].inputs.observeFocus({ id: button.id, focused: true });
    win.openCommandPalette();
    // It opens at once: nothing is read first.
    const palette = requiredFixtureValue(
      windowSystem(win).commandPalette(),
      "a window opens its palette with its commands and searches requires windowSystem(win).commandPalette()",
    );
    expect(palette).not.toBeNull();
    expect(labels(palette)).toEqual(["Print…", "", "Window"]);
    palette.type("@app");
    expect(labels(palette)).toEqual(["Apples"]);
    palette.type("");
    // Close is in the Window page.
    palette.pick(2);
    expect(labels(palette)).toEqual(["Window", "", "Close"]);
    palette.pick(2);
    // The focus went back to the button before Close ran.
    expect(log).toEqual([`close, focus ${String(button.id)}`]);
    expect(palette.lifecycle).toBe("disposed");
  } finally {
    host.environment.dispose();
  }
});

test("a closed palette stops reading the window's commands", () => {
  // With motion on, the palette fades before it is disposed: its reactive
  // scope must end at close, not after the fade.
  const host = recordingEnvironment(800, false);
  // Measurements the popover asks for; a scroll-to command takes one too.
  for (let i = 0; i < 64; i++) host.renderer.commandResults.push(rectangle);
  const wrap = cmd("wrap", "Word Wrap").checked(true);
  let reads = 0;
  const isChecked = wrap.isChecked.bind(wrap);
  wrap.isChecked = () => {
    reads++;
    return isChecked();
  };
  const window: PaletteWindow = { commands: () => [wrap], getTitleCommands: () => ["wrap"] };
  try {
    const palette = openCommandPalette(
      { window, at: { center: 200, top: 30 }, width: 400 },
      host.environment,
    );
    // Open: a toggle repaints the row.
    const before = reads;
    wrap.checked(false);
    expect(reads).toBeGreaterThan(before);
    palette.close();
    const closed = reads;
    wrap.checked(true);
    wrap.enabled(false);
    wrap.label("Wrap");
    expect(reads).toBe(closed);
  } finally {
    host.environment.dispose();
  }
});

test("a palette closes with its window and with its view's generation", async () => {
  const { Window, windowSystem } = await import("./window.ts");
  const { PaletteSearch } = await import("../palette-search.ts");
  const host = recordingEnvironment(800);
  try {
    const win = new Window({ frame: { name: "palette-lifetime" } });
    const command = host.renderer.command.bind(host.renderer);
    host.renderer.command = (tree, request) =>
      request.type === "measure" ? rectangle : command(tree, request);
    host.environment.mount(win);
    win.visible(true).activate();

    // A view's generation adds a command and a search, opens the palette, then goes.
    const picked: string[] = [];
    const endView = widgetKernel(win).beginContentGeneration();
    win.addCommand(cmd("view.go", "Go"));
    win.addPaletteSearch(
      new PaletteSearch("@", "Notes")
        .items([{ id: "a", label: "Apples" }])
        .onPick(({ id }) => void picked.push(id)),
    );
    win.openCommandPalette({ query: "@" });
    const palette = requiredFixtureValue(
      windowSystem(win).commandPalette(),
      "a palette closes with its window and with its view's generation requires windowSystem(win).commandPalette()",
    );
    expect(labels(palette)).toEqual(["Apples"]);
    endView();
    expect(palette.lifecycle).toBe("disposed");
    expect(windowSystem(win).commandPalette()).toBeNull();
    palette.pick(0);
    expect(picked).toEqual([]);

    // Hiding the window closes its palette too.
    win.openCommandPalette();
    const second = requiredFixtureValue(
      windowSystem(win).commandPalette(),
      "a palette closes with its window and with its view's generation requires windowSystem(win).commandPalette()",
    );
    expect(second.lifecycle).toBe("mounted");
    win.visible(false);
    expect(second.lifecycle).toBe("disposed");
    expect(windowSystem(win).commandPalette()).toBeNull();

    // So does disposing it.
    win.visible(true);
    win.openCommandPalette();
    const third = requiredFixtureValue(
      windowSystem(win).commandPalette(),
      "a palette closes with its window and with its view's generation requires windowSystem(win).commandPalette()",
    );
    win.dispose();
    expect(third.lifecycle).toBe("disposed");
  } finally {
    host.environment.dispose();
  }
});

test("→ moves the caret inside typed text; at its end it opens the row", () => {
  const card = cmd("card", "Card").submenu([cmd("card.new", "New Card")]);
  const { host, open } = fixture([card], ["card"]);
  try {
    const palette = open();
    palette.type("car");
    const caretAt = (from: number, to = from) =>
      host.renderer.commandResults.unshift({
        type: "text-selection",
        selection: { start: from, end: to },
      });
    caretAt(1);
    expect(host.keyboard.dispatch(key("ArrowRight")).propagation).toBe("continue");
    expect(palette.depth()).toBe(1);
    caretAt(3);
    host.keyboard.dispatch(key("ArrowRight"));
    expect(palette.depth()).toBe(2);
  } finally {
    host.environment.dispose();
  }
});

test("a click runs the row the keys are on already, as it does any other", () => {
  const { host, open } = fixture([cmd("save", "Save"), cmd("print", "Print")]);
  try {
    for (const [query, id] of [
      ["save", "save"],
      ["pri", "print"],
    ] as const) {
      ran.length = 0;
      const palette = open({ query });
      expect(palette.entries().findIndex((entry) => entry.chosen)).toBe(0);
      // The frame holds the field, a rule and the list's clipping box.
      const list = palette.childNodes[0].childNodes[0].childNodes[2].childNodes[0];
      click(host, list.childNodes[0].id);
      expect(ran).toEqual([id]);
    }
  } finally {
    host.environment.dispose();
  }
});

test("clicking a header or a rule leaves the choice where it was", () => {
  const { host, open } = fixture(
    [cmd("save", "Save"), cmd("print", "Print"), cmd("window.close", "Close", "Window")],
    ["save", "separator", "print"],
  );
  try {
    const palette = open();
    expect(labels(palette)).toEqual(["Save", "", "Print", "", "Window"]);
    host.keyboard.dispatch(key("ArrowDown"));
    host.keyboard.dispatch(key("ArrowDown"));
    expect(palette.entries().findIndex((e) => e.chosen)).toBe(2);
    // A press on the rule's row: the list reports it as its change.
    // The frame holds the field, a rule and the list's clipping box.
    const list = palette.childNodes[0].childNodes[0].childNodes[2].childNodes[0];
    const rule = list.childNodes[1];
    click(host, rule.id);
    expect(palette.entries().findIndex((e) => e.chosen)).toBe(2);
    // The list shows the choice on Print's row, not on the rule.
    expect(String((list as ListView<string>).getValue()).split("\u0001")[0]).toBe("2");
    expect(palette.lifecycle).toBe("mounted");
  } finally {
    host.environment.dispose();
  }
});

test("a search with no prefix takes the plain query; commands move behind >", () => {
  const card = cmd("card", "Card").submenu([cmd("card.new", "New Card")]);
  const { host, open } = fixture([card, cmd("window.close", "Close", "Window")], ["card"]);
  const picked: string[] = [];
  let needed = 0;
  const symbols = new PaletteSearch("", "Go to a symbol, or type > for commands")
    .onItemsNeeded(() => {
      needed++;
      symbols.items([
        { id: "a", label: "Apples" },
        { id: "b", label: "Bananas" },
      ]);
    })
    .onPick(({ id }) => void picked.push(id));
  try {
    // An empty query opens on the search: every item, asked for once.
    const palette = open({ searches: [symbols], query: "" });
    expect(labels(palette)).toEqual(["Apples", "Bananas"]);
    expect(needed).toBe(1);
    palette.type("ban");
    expect(labels(palette)).toEqual(["Bananas"]);
    // `>` is the commands: the curated list, then a search of them.
    palette.type(">");
    expect(labels(palette)).toEqual(["Card", "", "Window"]);
    palette.type("> clo");
    expect(labels(palette)).toEqual(["Close"]);
    // A pushed list keeps the commands in the field, and ← goes back to them.
    palette.type(">");
    host.keyboard.dispatch(key("ArrowDown"));
    host.keyboard.dispatch(key("Enter"));
    expect(palette.depth()).toBe(2);
    expect(labels(palette)).toEqual(["Card", "", "New Card"]);
    host.keyboard.dispatch(key("Backspace"));
    expect(palette.depth()).toBe(1);
    expect(labels(palette)).toEqual(["Card", "", "Window"]);
    palette.type("app");
    palette.pick(0);
    expect(picked).toEqual(["a"]);
    // With no query it opens on the commands.
    const again = open({ searches: [symbols] });
    expect(labels(again)).toEqual(["Card", "", "Window"]);
    again.close();
  } finally {
    host.environment.dispose();
  }
});

test("a window opens on its plain search with an empty query, else on the commands", async () => {
  const { Window, windowSystem } = await import("./window.ts");
  const host = recordingEnvironment(800);
  try {
    const win = new Window({ frame: { name: "palette-plain" } });
    const command = host.renderer.command.bind(host.renderer);
    host.renderer.command = (tree, request) =>
      request.type === "measure" ? rectangle : command(tree, request);
    host.environment.mount(win);
    win.visible(true).activate();
    win.addCommand(cmd("go", "Go")).titleCommands(["go"]);
    win.addPaletteSearch(new PaletteSearch("", "Symbols").items([{ id: "a", label: "Apples" }]));
    win.openCommandPalette({ query: "" });
    expect(
      labels(
        requiredFixtureValue(
          windowSystem(win).commandPalette(),
          "a window opens on its plain search with an empty query, else on the commands requires windowSystem(win).commandPalette()",
        ),
      ),
    ).toEqual(["Apples"]);
    win.openCommandPalette();
    expect(
      labels(
        requiredFixtureValue(
          windowSystem(win).commandPalette(),
          "a window opens on its plain search with an empty query, else on the commands requires windowSystem(win).commandPalette()",
        ),
      ),
    ).toEqual(["Go"]);
  } finally {
    host.environment.dispose();
  }
});

test("a query that matches nothing shows its note, in a list with room for it", () => {
  const { host, open } = fixture([cmd("window.close", "Close", "Window")]);
  try {
    const palette = open();
    palette.type("zzzz");
    expect(labels(palette)).toEqual([]);
    // The frame holds the field, a rule and the list's clipping box.
    const list = palette.childNodes[0].childNodes[0].childNodes[2].childNodes[0];
    // The note is laid over the list: an empty list of no height hid it.
    const minHeight = widgetKernel(list).state.layout.minHeight as { unit: string; value: number };
    expect(minHeight.unit).toBe("px");
    expect(minHeight.value).toBeGreaterThanOrEqual(24);
    const note = list.childNodes.find(
      (child) => widgetKernel(child).state.content.text === "No matching commands",
    );
    expect(note).toBeDefined();
    expect(
      widgetKernel(
        requiredFixtureValue(
          note,
          "a query that matches nothing shows its note, in a list with room for it requires note",
        ),
      ).state.layout.hidden,
    ).not.toBe(true);
  } finally {
    host.environment.dispose();
  }
});

test("a pushed or popped list eases the palette's height to its own", () => {
  const card = cmd("card", "Card").submenu([cmd("card.new", "New Card")]);
  const host = recordingEnvironment(800, false);
  const window: PaletteWindow = {
    commands: () => [card, cmd("window.close", "Close", "Window")],
    getTitleCommands: () => ["card"],
  };
  // The list's box measures as tall as its list: the root's three rows, or
  // the pushed list's two.
  let palette: CommandPalette | null = null;
  let boxId: unknown = null;
  const command = host.renderer.command.bind(host.renderer);
  host.renderer.command = (tree, request) =>
    request.type === "measure"
      ? {
          type: "rect",
          rect: {
            ...rectangle.rect,
            height:
              request.id === boxId
                ? (requiredFixtureValue(
                    palette,
                    "a pushed or popped list eases the palette's height to its own requires palette",
                  ).depth() === 1
                    ? 3
                    : 2) * 20
                : rectangle.rect.height,
          },
        }
      : command(tree, request);
  try {
    palette = openCommandPalette(
      { window, at: { center: 200, top: 30 }, width: 400 },
      host.environment,
    );
    const box = palette.childNodes[0].childNodes[0].childNodes[2];
    boxId = box.id;
    const layout = () => widgetKernel(box).snapshot().state;
    palette.pick(0);
    // It rests at the old height for a frame…
    expect(layout().layout.height).toEqual({ unit: "px", value: 60 });
    // …then eases to the new one…
    host.scheduler.advance(0);
    expect(layout().layout.height).toEqual({ unit: "px", value: 40 });
    expect(layout().paint.motion?.properties).toEqual(["height"]);
    // …and hugs its list again once there.
    host.scheduler.advance(200);
    expect(layout().layout.height).toEqual({ unit: "auto" });
    palette.back();
    host.scheduler.advance(0);
    expect(layout().layout.height).toEqual({ unit: "px", value: 60 });
  } finally {
    host.environment.dispose();
  }
});
