import { expect, test } from "bun:test";
import { RecordingRenderer } from "./widget-kernel.ts";
import { effect, signal } from "../std/signal.ts";
import { formatShortcut, mountView, type ViewCx } from "./view.ts";
import { Box } from "./internal/widgets/box.ts";
import { Label } from "./internal/widgets/label.ts";
import { Window } from "./internal/widgets/window.ts";

function counterView(log: string[]) {
  return (cx: ViewCx) => {
    const count = signal(0);
    const label = new Label("0");
    effect(() => label.text(String(count.get())));
    cx.action("bump", () => count.set(count.get() + 1));
    cx.bindKeys({ "+": "bump" });
    cx.window.own(() => log.push("owned cleanup"));
    const root = cx.window.flexCol().child(new Box().child(label));
    return { root, count, label, bump: () => cx.dispatch("bump") };
  };
}

test("disposing a view keeps the window mounted and a second view builds into it", () => {
  const renderer = new RecordingRenderer();
  const window = new Window({ frame: { name: "counter" } });
  window.mount(renderer, "desktop");
  const empty = window.snapshot();
  const log: string[] = [];

  const first = mountView(window, counterView(log));
  expect(first.bump()).toBe(true);
  expect(first.label.state.content.text).toBe("1");
  const firstTree = window.snapshot();

  first.dispose();
  expect(window.lifecycle).toBe("mounted");
  expect(window.snapshot()).toEqual(empty);
  expect(first.label.lifecycle).toBe("disposed");
  expect(log).toEqual(["owned cleanup"]);
  // The disposed view's effects are gone: a late signal write changes nothing.
  first.count.set(99);
  expect(first.label.state.content.text).toBe("1");

  const second = mountView(window, counterView(log));
  expect(window.lifecycle).toBe("mounted");
  const secondTree = window.snapshot();
  expect(secondTree.state).toEqual(firstTree.state);
  expect(secondTree.children.map((c) => c.kind)).toEqual(firstTree.children.map((c) => c.kind));
  expect(second.bump()).toBe(true);
  expect(second.label.state.content.text).toBe("1");
  first.dispose(); // idempotent, and never disturbs the second generation
  expect(second.label.lifecycle).toBe("mounted");
});

test("a shortcut hint is the keymap's own chord, as display text", () => {
  expect(formatShortcut("f5")).toBe("F5");
  expect(formatShortcut("shift+f5")).toBe("Shift+F5");
  expect(formatShortcut("mod+shift+z")).toBe("Ctrl+Shift+Z");
  expect(formatShortcut("ctrl+pause")).toBe("Ctrl+Break");
  expect(formatShortcut("+")).toBe("+");
  expect(formatShortcut("delete")).toBe("Delete");

  const renderer = new RecordingRenderer();
  const window = new Window({ frame: { name: "keys" } });
  window.mount(renderer, "desktop");
  const view = mountView(window, (cx) => {
    cx.action("find", () => {});
    cx.bindKeys({ "mod+f": "find", f3: "find" });
    return { root: cx.window, cx };
  });
  expect(view.cx.shortcut("find")).toBe("Ctrl+F");
  expect(view.cx.shortcut("missing")).toBeNull();
});

test("labeled actions are palette commands, their hints from the keymap", () => {
  const renderer = new RecordingRenderer();
  const window = new Window({ frame: { name: "commands" } });
  window.mount(renderer, "desktop");
  const log: string[] = [];
  const view = mountView(window, (cx) => {
    cx.action("find", () => log.push("find"), { label: "Find…", icon: "search" });
    cx.action("tidy", () => log.push("tidy"), { label: "Tidy Up", shortcut: "F9" });
    cx.action("internal", () => log.push("internal"));
    cx.bindKeys({ "mod+f": "find" });
    return { root: cx.window, commands: () => cx.commands() };
  });
  const commands = view.commands();
  expect(commands.map((c) => [c.label, c.shortcut, c.icon])).toEqual([
    ["Find…", "Ctrl+F", "search"],
    ["Tidy Up", "F9", undefined],
  ]);
  commands[1]!.run();
  expect(log).toEqual(["tidy"]);
  view.dispose();
});
