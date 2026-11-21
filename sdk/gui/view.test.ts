import { recordingEnvironment } from "./test-environment.ts";
import { widgetKernel } from "./internal/widget-kernel-access.ts";
import { expect, spyOn, test } from "bun:test";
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
    cx.action("bump", () => {
      count.set(count.get() + 1);
    });
    cx.bindKeys({ "+": "bump" });
    cx.window.own(() => log.push("owned cleanup"));
    const root = cx.window.flexCol().child(new Box().child(label));
    return { root, count, label, bump: () => cx.dispatch("bump") };
  };
}

test("disposing a view keeps the window mounted and a second view builds into it", () => {
  const renderer = new RecordingRenderer();
  const window = new Window({ frame: { name: "counter" } });
  widgetKernel(window).mount(renderer, "desktop");
  const empty = widgetKernel(window).snapshot();
  const log: string[] = [];

  const first = mountView(window, counterView(log));
  expect(first.handle.bump()).toBe(true);
  expect(widgetKernel(first.handle.label).state.content.text).toBe("1");
  const firstTree = widgetKernel(window).snapshot();

  first.dispose();
  expect(window.lifecycle).toBe("mounted");
  expect(widgetKernel(window).snapshot()).toEqual(empty);
  expect(first.handle.label.lifecycle).toBe("disposed");
  expect(log).toEqual(["owned cleanup"]);
  // The disposed view's effects are gone: a late signal write changes nothing.
  first.handle.count.set(99);
  expect(widgetKernel(first.handle.label).state.content.text).toBe("1");

  const { handle: second } = mountView(window, counterView(log));
  expect(window.lifecycle).toBe("mounted");
  const secondTree = widgetKernel(window).snapshot();
  expect(secondTree.state).toEqual(firstTree.state);
  expect(secondTree.children.map((c) => c.kind)).toEqual(firstTree.children.map((c) => c.kind));
  expect(second.bump()).toBe(true);
  expect(widgetKernel(second.label).state.content.text).toBe("1");
  first.dispose(); // idempotent, and never disturbs the second generation
  expect(second.label.lifecycle).toBe("mounted");
});

test("mount retains the setup handle and owns its content generation independently", () => {
  const window = new Window({ frame: { name: "handle" } });
  widgetKernel(window).mount(new RecordingRenderer(), "desktop");
  let reads = 0;
  let handleDisposals = 0;
  const handle = {
    root: window,
    get value() {
      return ++reads;
    },
    dispose() {
      handleDisposals++;
    },
  };
  const mounted = mountView(window, () => handle);
  expect(mounted.handle).toBe(handle);
  expect(reads).toBe(0);
  expect(mounted.handle.value).toBe(1);
  mounted.dispose();
  expect(handleDisposals).toBe(0);
  mounted.handle.dispose();
  expect(handleDisposals).toBe(1);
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
  widgetKernel(window).mount(renderer, "desktop");
  const { handle: view } = mountView(window, (cx) => {
    cx.action("find", () => {});
    cx.bindKeys({ "mod+f": "find", f3: "find" });
    return { root: cx.window, cx };
  });
  expect(view.cx.shortcut("find")).toBe("Ctrl+F");
  expect(view.cx.shortcut("missing")).toBeNull();
});

function keyDown(renderer: RecordingRenderer, id: Window["id"], key: string, mods = {}) {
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
  widgetKernel(window).mount(renderer, "desktop");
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
  expect(view.handle.cx.shortcut("find")).toBe("Ctrl+F");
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
  widgetKernel(window).mount(renderer, "desktop");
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
  widgetKernel(window).mount(renderer, "desktop");
  windowSystem(window).selectInputLead(true);
  windowSystem(window).reveal(false);
  const log: string[] = [];
  const view = mountView(window, (cx) => {
    cx.action("internal", () => log.push("internal"));
    cx.bindKeys({ "mod+i": "internal" });
    return { root: cx.window };
  });
  expect(window.commands()).toEqual([]);
  const result = renderer.mounts[0].inputs.key({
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
  widgetKernel(window).mount(renderer, "desktop");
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

test("view dispatch owns the exact Promise before a reentrant window disposal", async () => {
  const host = recordingEnvironment();
  const window = new Window({ frame: { name: "async-view" } });
  host.environment.mount(window);
  const pending = Promise.withResolvers<number>();
  const failure = { save: "failed" };
  const calls: string[] = [];
  const own = spyOn(host.environment.retirement, "own");
  const view = mountView(window, (cx) => {
    cx.action("save", () => {
      calls.push("save");
      window.dispose();
      return pending.promise;
    });
    return { root: window, save: () => cx.dispatch("save") };
  });
  try {
    expect(view.handle.save()).toBe(true);
    expect(calls).toEqual(["save"]);
    expect(window.lifecycle).toBe("disposed");
    expect(own).toHaveBeenCalledWith(pending.promise);
    let settled = false;
    const retirement = host.environment.retirement.settled().then(
      () => {
        settled = true;
      },
      (error: unknown) => {
        settled = true;
        return error;
      },
    );
    await Promise.resolve();
    expect(settled).toBe(false);
    pending.reject(failure);
    expect(await retirement).toBe(failure);
  } finally {
    pending.resolve(42);
    own.mockRestore();
    view.dispose();
    host.environment.dispose();
  }
});

test("view actions preserve eager boolean dispatch and bare callback invocation", () => {
  const window = new Window();
  const failure = new Error("synchronous action failure");
  let calls = 0;
  const view = mountView(window, (cx) => {
    cx.action("value", function (this: unknown) {
      expect(this).toBeUndefined();
      calls++;
      return 42;
    });
    cx.action("record", () => ({ result: 42 }));
    cx.action("throws", () => {
      throw failure;
    });
    return { root: window, dispatch: (name: string) => cx.dispatch(name) };
  });
  try {
    expect(view.handle.dispatch("missing")).toBe(false);
    expect(view.handle.dispatch("value")).toBe(true);
    expect(calls).toBe(1);
    expect(view.handle.dispatch("record")).toBe(true);
    expect(() => view.handle.dispatch("throws")).toThrow(failure);
  } finally {
    view.dispose();
    window.dispose();
  }
});

test("detached view actions report a shared pending failure once", async () => {
  const window = new Window();
  const pending = Promise.withResolvers<number>();
  const failure = { operation: "failed" };
  const log = spyOn(console, "error").mockImplementation(() => {});
  const view = mountView(window, (cx) => {
    cx.action("save", () => pending.promise, { label: "Save" });
    return { root: window, save: () => cx.dispatch("save") };
  });
  try {
    expect(view.handle.save()).toBe(true);
    expect(view.handle.save()).toBe(true);
    expect(window.command("save")?.run()).toBe(true);
    pending.reject(failure);
    await Bun.sleep(0);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith("[view] action rejected:", failure);
  } finally {
    pending.resolve(42);
    log.mockRestore();
    view.dispose();
    window.dispose();
  }
});

test("mounted view aliases retire one shared rejection without duplicating its identity", async () => {
  const host = recordingEnvironment();
  const window = new Window();
  host.environment.mount(window);
  const pending = Promise.withResolvers<number>();
  const view = mountView(window, (cx) => {
    cx.action("first", () => pending.promise);
    cx.action("second", () => pending.promise);
    return { root: window, dispatch: (name: string) => cx.dispatch(name) };
  });
  try {
    expect(view.handle.dispatch("first")).toBe(true);
    expect(view.handle.dispatch("second")).toBe(true);
    const retirement = host.environment.retirement.settled().then(
      () => ({ kind: "resolved" as const }),
      (error: unknown) => ({ kind: "rejected" as const, error }),
    );
    pending.reject(undefined);
    expect(await retirement).toEqual({ kind: "rejected", error: undefined });
  } finally {
    pending.resolve(42);
    view.dispose();
    window.dispose();
    host.environment.dispose();
  }
});
