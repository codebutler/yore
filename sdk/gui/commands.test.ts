import { required as requiredFixtureValue } from "../std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { Command } from "./commands.ts";
import { Box } from "./internal/widgets/box.ts";
import { RecordingRenderer } from "./widget-kernel.ts";
import { Menu, menuRows, sourceRows, watchMenu } from "./internal/menu-tree.ts";
import { signal } from "../std/signal.ts";
import { availableShortcuts, formatShortcut, setShortcutPlatform } from "./shortcuts.ts";
import { widgetKernel } from "./internal/widget-kernel-access.ts";
import { MENU_CARET_TRAILING } from "../platform/renderer/widget-defaults.ts";

describe("Command", () => {
  test("runs only while enabled", () => {
    const log: string[] = [];
    const command = new Command("go", "Go");
    expect(command.run()).toBe(false); // no handler
    command.onRun((e) => void log.push(e.command.id));
    expect(command.run()).toBe(true);
    command.enabled(false);
    expect(command.isEnabled()).toBe(false);
    expect(command.run()).toBe(false);
    command.enabled(true);
    expect(command.run()).toBe(true);
    expect(log).toEqual(["go", "go"]);
  });

  test("keeps a tag the handler can read from the event", () => {
    const seen: unknown[] = [];
    const command = new Command("go", "Go");
    expect(command.getTag()).toBeNull();
    command.tag({ row: 3 }).onRun((e) => void seen.push(e.command.getTag()));
    command.run();
    expect(seen).toEqual([{ row: 3 }]);
  });

  test("binding enabled or checked again replaces the earlier binding", () => {
    const first = signal(true);
    const second = signal(false);
    const command = new Command("go", "Go").bindEnabled(first).bindChecked(first);
    expect(command.isEnabled()).toBe(true);
    command.bindEnabled(second).bindChecked(second);
    expect(command.isEnabled()).toBe(false);
    expect(command.isChecked()).toBe(false);
    // The first signal no longer reaches the command.
    first.set(true);
    first.set(false);
    first.set(true);
    expect(command.isEnabled()).toBe(false);
    expect(command.isChecked()).toBe(false);
    second.set(true);
    expect(command.isEnabled()).toBe(true);
    expect(command.isChecked()).toBe(true);
  });

  test("tooltip and hint derive from label and first chord", () => {
    const command = new Command("go", "Go");
    expect(command.getTooltip()).toBe("Go");
    expect(command.shortcutHint()).toBeNull();
    expect(command.getShortcut()).toBeNull();
    command.shortcut("mod+p", "f1");
    expect(command.getShortcut()).toBe("mod+p");
    expect(command.getShortcuts()).toEqual(["mod+p", "f1"]);
    expect(command.shortcutHint()).toBe(formatShortcut("mod+p"));
    command.tooltip("Go somewhere");
    expect(command.getTooltip()).toBe("Go somewhere");
    command.tooltip(null);
    expect(command.getTooltip()).toBe("Go");
    command.shortcut(null);
    expect(command.getShortcuts()).toEqual([]);
    expect(command.getGroup()).toBe("");
    expect(new Command("x").getLabel()).toBe("");
  });

  test("browser tab hints and handlers use an available alternate for reserved chords", () => {
    setShortcutPlatform("mac", true);
    try {
      for (const key of ["n", "t"]) {
        const command = new Command(`new-${key}`).shortcut(`mod+${key}`);
        expect(command.getShortcuts()).toEqual([`mod+${key}`]);
        expect(availableShortcuts(command.getShortcuts())).toEqual([
          `mod+alt+${key}`,
          `mod+${key}`,
        ]);
        expect(command.shortcutHint()).toBe(`⌥⌘${key.toUpperCase()}`);
      }
      expect(new Command("close").shortcut("mod+w").shortcutHint()).toBe("⌘W");
      expect(new Command("reply").shortcut("mod+r").getShortcuts()).toEqual(["mod+r"]);
      expect(new Command("other").shortcut("mod+n", "mod+alt+n").getShortcuts()).toEqual([
        "mod+n",
        "mod+alt+n",
      ]);
      setShortcutPlatform("mac");
      expect(new Command("native").shortcut("mod+n").getShortcuts()).toEqual(["mod+n"]);
      setShortcutPlatform("other", true);
      expect(availableShortcuts(["mod+w"])).toEqual(["mod+alt+w", "mod+w"]);
    } finally {
      setShortcutPlatform("other");
    }
  });

  test("menuItem follows label, enabled and checked", async () => {
    const pendingOperations: Promise<unknown>[] = [];
    const log: string[] = [];
    const command = new Command("go", "Go").icon("play").shortcut("mod+p");
    command.onRun(() => void log.push("ran"));
    const root = new Menu().add(command.menuItem());
    const row = async () => (await sourceRows(root))[0];
    expect(await row()).toMatchObject({
      label: "Go",
      iconName: "play",
      shortcut: formatShortcut("mod+p"),
    });
    command.label("Go Now");
    command.enabled(false);
    expect(await row()).toMatchObject({ label: "Go Now", disabled: true });
    command.enabled(true);
    command.checked(true);
    expect((await row()).current).toBe(true);
    command.checked(null);
    expect((await row()).current).toBeFalsy();
    pendingOperations.push(Promise.resolve((await row()).action?.()));
    expect(log).toEqual(["ran"]);

    await Promise.all(pendingOperations);
  });

  test("menuItem({ label }) keeps its own text while the rest follows the command", async () => {
    const pendingOperations: Promise<unknown>[] = [];
    const log: string[] = [];
    const command = new Command("page.link", "Insert Link…").icon("link");
    command.onRun(() => void log.push("ran"));
    const root = new Menu().add(command.menuItem({ label: "Edit Link…" }));
    const row = async () => (await sourceRows(root))[0];
    expect(await row()).toMatchObject({ label: "Edit Link…", iconName: "link" });
    // A change to the command (editability flipping, a relabel) no longer
    // resets the row's wording to the command's label.
    command.enabled(false);
    expect(await row()).toMatchObject({ label: "Edit Link…", disabled: true });
    command.label("Insert Hyperlink…");
    command.enabled(true);
    expect(await row()).toMatchObject({ label: "Edit Link…" });
    expect((await row()).disabled).toBeFalsy();
    pendingOperations.push(Promise.resolve((await row()).action?.()));
    expect(log).toEqual(["ran"]);

    await Promise.all(pendingOperations);
  });

  test("a radio command's menu row draws a radio dot on or off", async () => {
    const strict = new Command("strict", "Strict").indicator("radio").checked(true);
    const wrap = new Command("wrap", "Word Wrap").checked(true);
    expect(strict.getIndicator()).toBe("radio");
    expect(wrap.getIndicator()).toBe("check");
    const root = new Menu().add(strict.menuItem()).add(wrap.menuItem());
    const rows = async () => await sourceRows(root);
    expect((await rows())[0]).toMatchObject({ indicator: "radio", current: true });
    // A check command keeps its plain check mark: no indicator, current while on.
    expect((await rows())[1].indicator).toBeUndefined();
    expect((await rows())[1].current).toBe(true);
    strict.checked(false);
    expect((await rows())[0]).toMatchObject({ indicator: "radio" });
    expect((await rows())[0].current).toBeFalsy();
  });

  test("bindEnabled is reactive", () => {
    const on = signal(false);
    const command = new Command("go", "Go").bindEnabled(on);
    expect(command.isEnabled()).toBe(false);
    on.set(true);
    expect(command.isEnabled()).toBe(true);
    const checked = signal<boolean | null>(null);
    command.bindChecked(checked);
    expect(command.isChecked()).toBeNull();
    checked.set(true);
    expect(command.isChecked()).toBe(true);
  });

  test("a hidden command does not run, and its button and menu row hide", async () => {
    const log: string[] = [];
    const shown = signal(false);
    const command = new Command("go", "Go").bindVisible(shown);
    command.onRun(() => void log.push("ran"));
    const button = command.toolButton();
    const menu = new Menu("").add(command.menuItem());
    expect(command.isVisible()).toBe(false);
    expect(button.isVisible()).toBe(false);
    expect(await sourceRows(menu)).toHaveLength(0);
    expect(command.run()).toBe(false);
    shown.set(true);
    expect(button.isVisible()).toBe(true);
    expect(await sourceRows(menu)).toHaveLength(1);
    expect(command.run()).toBe(true);
    expect(log).toEqual(["ran"]);
  });

  test("toolButton follows the command", () => {
    const log: string[] = [];
    const command = new Command("go", "Go").shortcut("mod+p");
    command.onRun(() => void log.push("ran"));
    const button = command.toolButton();
    expect(button.getLook()).toBe("tool");
    expect(button.getText()).toBe("Go");
    expect(button.getTooltip()).toBe("Go (" + formatShortcut("mod+p") + ")");
    command.icon("play");
    expect(button.getIconName()).toBe("play");
    expect(button.getText()).toBe("");
    expect(button.isPressed()).toBe(false);
    command.checked(true);
    expect(button.isPressed()).toBe(true);
    command.enabled(false);
    expect(button.isEnabled()).toBe(false);
    command.enabled(true);
    command.tooltip("Go there");
    expect(button.getTooltip()).toBe("Go there (" + formatShortcut("mod+p") + ")");
    command.shortcut(null);
    expect(button.getTooltip()).toBe("Go there");
  });

  test("a text toolButton with a submenu is a labeled picker, an icon one keeps the corner caret", () => {
    const kids = [new Command("a", "A"), new Command("b", "B")];
    const command = new Command("pick", "Filter").submenu(kids);
    const button = command.toolButton();
    const state = () => widgetKernel(button).state;
    expect(state().paint.menuCaret).toBe("trailing");
    expect(state().layout.paddingRight).toBe(MENU_CARET_TRAILING.padRight);
    command.icon("filter");
    expect(state().paint.menuCaret).toBeUndefined();
    expect(state().layout.paddingRight).toBeUndefined();
    command.icon(null);
    expect(state().paint.menuCaret).toBe("trailing");
    // No submenu, no caret.
    expect(
      widgetKernel(new Command("go", "Go").toolButton()).state.paint.menuCaret,
    ).toBeUndefined();
    // An icon command with a submenu never gets the trailing caret.
    expect(
      widgetKernel(new Command("m", "M").icon("filter").submenu(kids).toolButton()).state.paint
        .menuCaret,
    ).toBeUndefined();
  });

  test("a toolButton keeps the focus where it is when pressed", () => {
    const button = new Command("copy", "Copy").toolButton();
    expect(widgetKernel(button).state.control.pressFocus).toBe("keep");
  });

  test("an iconLabel toolButton shows its glyph over its label", () => {
    const command = new Command("save", "Save").icon("save").shortcut("mod+s");
    const button = command.toolButton("iconLabel");
    expect(button.getLook()).toBe("iconLabel");
    expect(button.getIconName()).toBe("save");
    expect(button.getText()).toBe("Save");
    expect(button.getTooltip()).toBe("Save (" + formatShortcut("mod+s") + ")");
    command.label("Save All");
    expect(button.getText()).toBe("Save All");
    expect(button.getTooltip()).toBe("Save All (" + formatShortcut("mod+s") + ")");
    command.icon(null);
    expect(button.getIconName()).toBe("");
    expect(button.getText()).toBe("Save All");
  });

  test("a row made before its command's submenu opens it, and shows what comes later", async () => {
    const command = new Command("lists", "Add to List");
    const popup = new Menu().add(command.menuItem());
    expect((await sourceRows(popup))[0]?.items).toBeUndefined();
    const lists = new Menu();
    command.submenu(lists);
    const items = (await sourceRows(popup))[0]?.items;
    if (!(items instanceof Menu)) throw new Error("the row has no submenu");
    expect(await sourceRows(items)).toEqual([]);
    // A program in a worker puts the items in once the submenu is open.
    let redrawn = 0;
    const stop = watchMenu(items, () => redrawn++);
    lists.add(new Menu("Engineers"));
    expect(redrawn).toBe(1);
    expect(menuRows(items).map((r) => r.label)).toEqual(["Engineers"]);
    stop();
    command.submenu([new Command("a", "A")]);
    expect(menuRows(items).map((r) => r.label)).toEqual(["A"]);
  });

  test("a Menu submenu is read when asked", async () => {
    const recents = new Menu("Recents");
    let opened = 0;
    recents.onOpen(() => {
      opened++;
      recents.replaceItems([new Menu("a.txt")]);
    });
    const command = new Command("recent", "Recent").submenu(recents);
    expect(command.getSubmenu()).toBe(recents);
    expect(opened).toBe(0); // not read until asked
    const rows = await sourceRows(new Menu().add(command.menuItem()));
    expect(opened).toBe(0); // the row exists; the submenu is not filled yet
    const inner = await sourceRows(
      requiredFixtureValue(
        rows[0].items,
        "a Menu submenu is read when asked requires rows[0].items",
      ),
    );
    expect(opened).toBe(1);
    expect(inner.map((r) => r.label)).toEqual(["a.txt"]);
    // opened again, it is filled again (the items are lent, then returned)
    const again = await sourceRows(
      requiredFixtureValue(
        rows[0].items,
        "a Menu submenu is read when asked requires rows[0].items",
      ),
    );
    expect(opened).toBe(2);
    expect(again.map((r) => r.label)).toEqual(["a.txt"]);

    const kids = [new Command("a", "A"), new Command("b", "B")];
    const parent = new Command("p", "P").submenu(kids);
    expect(parent.getChildren()).toEqual(kids);
    expect(parent.getSubmenu()).toBeNull();
    expect(command.getChildren()).toEqual([]);
    const parentRows = await sourceRows(new Menu().add(parent.menuItem()));
    expect(
      (
        await sourceRows(
          requiredFixtureValue(
            parentRows[0].items,
            "a Menu submenu is read when asked requires parentRows[0].items",
          ),
        )
      ).map((r) => r.label),
    ).toEqual(["A", "B"]);
    expect(
      parent
        .toolButton()
        .getMenu()
        ?.items()
        .map((m) => m.getText()),
    ).toEqual(["A", "B"]);
  });

  test("a disabled command's menuItem click is a no-op", async () => {
    const pendingOperations: Promise<unknown>[] = [];
    const log: string[] = [];
    const command = new Command("go", "Go").enabled(false);
    command.onRun(() => void log.push("ran"));
    const [row] = await sourceRows(new Menu().add(command.menuItem()));
    pendingOperations.push(Promise.resolve(row.action?.()));
    expect(log).toEqual([]);

    await Promise.all(pendingOperations);
  });

  test("clicking toolButton runs the command", () => {
    const log: string[] = [];
    const command = new Command("go", "&Go");
    command.onRun(() => void log.push("ran"));
    const button = command.toolButton();
    const r = new RecordingRenderer({
      keyboardDelivery: "direct",
      tabExecutor: "shared",
      buttonExecutor: { pointer: "shared", key: "shared", programmatic: "shared" },
      checkExecutor: {
        checkbox: { pointer: "shared", key: "shared", programmatic: "shared" },
        radio: { pointer: "shared", key: "shared", programmatic: "shared", arrows: "shared" },
      },
      sliderExecutor: { pointer: "shared", key: "shared" },
      editingExecutor: "shared",
      scrollExecutor: { wheel: "shared", key: "shared", reveal: "shared" },
    });
    const mounted = widgetKernel(new Box().child(button)).mount(r, "commands");
    // A real key press through the kernel: Alt+G is the caption's access key.
    r.mounts[0].inputs.key({
      kind: "down",
      key: "g",
      code: "KeyG",
      keyCode: 0,
      location: 0,
      repeat: false,
      shift: false,
      alt: true,
      ctrl: false,
      meta: false,
      inText: false,
      composing: false,
      preventDefault() {},
      consume() {},
    });
    expect(log).toEqual(["ran"]);
    mounted.dispose();
  });

  test("a released menu row is not kept alive by the command", async () => {
    const command = new Command("go", "Go");
    const make = () => new WeakRef(command.menuItem());
    const refs = Array.from({ length: 100 }, make);
    for (let i = 0; i < 5; i++) {
      Bun.gc(true);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    // Conservative stack scanning may pin a few (it pinned 3 under load);
    // before the fix all of them lived.
    expect(refs.filter((ref) => ref.deref() !== undefined).length).toBeLessThanOrEqual(10);
    // the command still works and later changes do not touch released rows
    command.label("Go again");
    expect(command.getLabel()).toBe("Go again");
  });
});
