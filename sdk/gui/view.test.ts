import { expect, test } from "bun:test";
import { RecordingRenderer } from "./widget-kernel.ts";
import { effect, signal } from "../std/signal.ts";
import { formatShortcut, mountView, type ViewCx } from "./view.ts";
import { Button } from "./internal/widgets/button.ts";
import { Box } from "./internal/widgets/box.ts";
import { Text } from "./internal/widgets/text.ts";
import { Window } from "./internal/widgets/window.ts";
import { windowSystem } from "./internal/window-system.ts";

function counterView(log: string[]) {
  return (cx: ViewCx) => {
    const count = signal(0);
    const label = new Text("0");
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

function keyDown(renderer: RecordingRenderer, id: string, key: string, mods = {}) {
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

test("a labeled action is a window command with its bound key", () => {
  const renderer = new RecordingRenderer();
  const window = new Window({ frame: { name: "commands" } });
  const target = new Button("x");
  window.child(target);
  window.mount(renderer, "desktop");
  const log: string[] = [];
  const view = mountView(window, (cx) => {
    cx.action("find", () => log.push("find"), { label: "Find…", icon: "search" });
    cx.bindKeys({ "mod+f": "find" });
    return { root: cx.window, cx };
  });
  const command = window.command("find");
  expect(command?.getLabel()).toBe("Find…");
  expect(command?.getIcon()).toBe("search");
  expect(command?.getShortcut()).toBe("mod+f");
  expect(view.cx.shortcut("find")).toBe("Ctrl+F");
  const response = keyDown(renderer, target.id, "f", { ctrl: true });
  expect(log).toEqual(["find"]);
  expect(response).toMatchObject({ type: "consume" });
  expect(window.command("find")?.run()).toBe(true);
  expect(log).toEqual(["find", "find"]);
  view.dispose();
  expect(window.command("find")).toBeNull();
});

test("bindKeys before the labeled action still binds the command's key", () => {
  const renderer = new RecordingRenderer();
  const window = new Window({ frame: { name: "commands-late" } });
  const target = new Button("x");
  window.child(target);
  window.mount(renderer, "desktop");
  const log: string[] = [];
  const view = mountView(window, (cx) => {
    cx.bindKeys({ "mod+g": "go" });
    cx.action("go", () => log.push("go"), { label: "Go" });
    return { root: cx.window };
  });
  keyDown(renderer, target.id, "g", { ctrl: true });
  expect(log).toEqual(["go"]);
  view.dispose();
});

test("an unlabeled action is a key binding only", () => {
  const renderer = new RecordingRenderer();
  const window = new Window({ frame: { name: "commands-plain" } });
  window.mount(renderer, "desktop");
  windowSystem(window).selectInputLead(true);
  windowSystem(window).reveal(false);
  const log: string[] = [];
  const view = mountView(window, (cx) => {
    cx.action("internal", () => log.push("internal"));
    cx.bindKeys({ "mod+i": "internal" });
    return { root: cx.window };
  });
  expect(window.commands()).toEqual([]);
  const result = renderer.mounts[0]!.inputs.key({
    kind: "down",
    key: "i",
    code: "KeyI",
    keyCode: 73,
    location: 0,
    repeat: false,
    shift: false,
    alt: false,
    ctrl: true,
    meta: false,
    inText: false,
    composing: false,
    preventDefault() {},
    consume() {},
  });
  expect(result.handled).toBe(true);
  expect(log).toEqual(["internal"]);
  view.dispose();
});

test("registering a labeled action twice replaces its command", () => {
  const renderer = new RecordingRenderer();
  const window = new Window({ frame: { name: "commands-twice" } });
  const target = new Button("x");
  window.child(target);
  window.mount(renderer, "desktop");
  const log: string[] = [];
  const view = mountView(window, (cx) => {
    cx.action("find", () => log.push("first"), { label: "Find" });
    cx.action("find", () => log.push("second"), { label: "Find Again" });
    cx.bindKeys({ "mod+f": "find" });
    return { root: cx.window };
  });
  expect(window.commands().map((c) => c.getLabel())).toEqual(["Find Again"]);
  keyDown(renderer, target.id, "f", { ctrl: true });
  expect(log).toEqual(["second"]);
  view.dispose();
});
