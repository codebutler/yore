import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { Window } from "../../sdk/gui/toolkit.ts";
import { addEditCommands } from "../../sdk/gui/internal/edit-commands.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { slideContextMenu, slideTextContextMenu } from "./context-menu.ts";
import { buildSlideView, type SlideViewOpts } from "./view.ts";

function setup(calls: string[]) {
  const record = (name: string) => () => void calls.push(name);
  const host = recordingEnvironment(800);
  const win = new Window({ frame: { name: "slide-context" } });
  const opts: SlideViewOpts = {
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
  };
  const view = buildSlideView(win, opts);
  host.environment.mount(win);
  win.setVisibility(true).activate();
  const remove = addEditCommands(win);
  return {
    win,
    view,
    done: () => {
      remove();
      const disposer: unknown = Reflect.get(view, "dispose");
      expect(typeof disposer).toBe("function");
      if (typeof disposer !== "function") throw new Error("Slide view disposer is unavailable");
      Reflect.apply(disposer, view, []);
      host.environment.dispose();
    },
  };
}

const ROWS = [
  "edit.undo",
  "edit.redo",
  null,
  "slide.new-card",
  "slide.duplicate-card",
  "slide.delete-card",
];

test("the card's context menu rows are the window's commands, in order", () => {
  const { win, done } = setup([]);
  try {
    const items = slideContextMenu(win).items();
    expect(items.length).toBe(ROWS.length);
    ROWS.forEach((id, index) => {
      if (id === null) {
        expect(items[index].isSeparator()).toBe(true);
        return;
      }
      const command = requiredFixtureValue(
        win.command(id),
        "the card's context menu rows are the window's commands, in order requires win.command(id)",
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

test("the text box context menu exposes the same edit commands as the palette", () => {
  const { win, done } = setup([]);
  try {
    const ids = [
      "edit.undo",
      "edit.redo",
      null,
      "edit.cut",
      "edit.copy",
      "edit.paste",
      "edit.select-all",
    ];
    const items = slideTextContextMenu(win).items();
    expect(items).toHaveLength(ids.length);
    ids.forEach((id, index) => {
      if (id === null) {
        expect(items[index].isSeparator()).toBe(true);
        return;
      }
      const command = requiredFixtureValue(
        win.command(id),
        "the text box context menu exposes the same edit commands as the palette requires win.command(id)",
      );
      expect(items[index].getText()).toBe(command.getLabel());
      expect(items[index].getShortcutHint()).toBe(command.shortcutHint());
    });
  } finally {
    done();
  }
});

test("choosing a Card row runs its command once", () => {
  const calls: string[] = [];
  const { win, done } = setup(calls);
  try {
    const items = slideContextMenu(win).items();
    items[3].click();
    items[4].click();
    expect(calls).toEqual(["new-card", "duplicate-card"]);
  } finally {
    done();
  }
});

test("a row follows its command's enabled state as the card count and gate change", () => {
  const calls: string[] = [];
  const { win, view, done } = setup(calls);
  try {
    const items = slideContextMenu(win).items();
    expect(items[5].isEnabled()).toBe(false);
    view.setCardCount(3);
    expect(items[5].isEnabled()).toBe(true);
    view.setAuthoringEnabled(false);
    expect([3, 4, 5].map((i) => items[i].isEnabled())).toEqual([false, false, false]);
    items[3].click();
    expect(calls).toEqual([]);
  } finally {
    done();
  }
});
