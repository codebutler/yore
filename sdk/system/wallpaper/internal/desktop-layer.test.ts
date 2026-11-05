import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { Box, Color, Window } from "../../../gui/toolkit.ts";
import { establishWindowLifetime } from "../../../gui/internal/window-lifetime.ts";
import { Form } from "../../../gui/form.ts";
import { Command } from "../../../gui/commands.ts";
import { recordingWindowEnvironment } from "../../../gui/test-environment.ts";
import { deferKeyDefault, type KeyDeferral } from "../../../gui/internal/key-hold.ts";
import { windowSystem } from "../../../gui/internal/window-system.ts";
import {
  bindDesktopWindowSystem,
  createDesktopWindowSystem,
} from "../../windows/internal/desktop-window-binding.ts";
import type { KeyInput } from "../../../platform/keyboard.ts";
import { mountDesktopLayer } from "../../wallpaper.ts";

let host: ReturnType<typeof recordingWindowEnvironment>;
let system: ReturnType<typeof createDesktopWindowSystem>;
let unbind: () => void;
beforeEach(() => {
  host = recordingWindowEnvironment(800, 600);
  system = createDesktopWindowSystem(host.scheduler);
  unbind = bindDesktopWindowSystem(system);
});
afterEach(() => {
  unbind();
  system.dispose();
  host.environment.dispose();
});
function key(value: string, extra: Partial<KeyInput> = {}): KeyInput {
  return {
    kind: "down",
    key: value,
    code: value,
    keyCode: 0,
    location: 0,
    repeat: false,
    composing: false,
    inText: false,
    ctrl: false,
    meta: false,
    alt: false,
    shift: false,
    preventDefault() {},
    consume() {},
    ...extra,
  };
}
function press(value: string, extra: Partial<KeyInput> = {}) {
  const result = host.keyboard.dispatch(key(value, extra));
  host.keyboard.dispatch(key(value, { ...extra, kind: "up" }));
  return result;
}
function activeWindow() {
  const win = new Window();
  host.environment.mount(win);
  system.register(win);
  windowSystem(win).reveal(false);
  system.bringToFront(win);
  expect(system.activeWindow()).toBe(win);
  return win;
}

test("a layer hides without disposing its content and ends with its lifetime", () => {
  const life = new AbortController();
  const content = new Box();
  const layer = mountDesktopLayer(content, {
    kind: "wallpaper",
    signal: life.signal,
    environment: host.environment,
  });
  expect(content.lifecycle).toBe("mounted");
  expect(layer.isVisible()).toBe(true);
  layer.hide();
  expect(layer.isVisible()).toBe(false);
  expect(content.lifecycle).toBe("mounted");
  layer.show();
  expect(layer.isVisible()).toBe(true);
  life.abort();
  expect(content.lifecycle).toBe("disposed");
  expect(layer.isVisible()).toBe(false);
  layer.show();
  layer.dispose();
  expect(layer.isVisible()).toBe(false);
});

test("a form's content fills the layer and survives until after awaited Unload", async () => {
  const content = new Box();
  const form = new Form().child(content);
  await form.load();
  const layer = mountDesktopLayer(form, {
    kind: "wallpaper",
    background: Color.red,
    environment: host.environment,
  });
  expect(content.lifecycle).toBe("mounted");
  expect(form.lifecycle).toBe("detached");
  expect(host.windows.presented).toHaveLength(0);
  let release!: () => void;
  form.onUnload(async () => {
    expect(layer.isVisible()).toBe(true);
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    expect(content.lifecycle).toBe("mounted");
  });
  const closing = form.close();
  release();
  await closing;
  expect(layer.isVisible()).toBe(false);
  expect(content.lifecycle).toBe("disposed");
});

test("command-only wallpaper leaves icon keys alone and reads live shortcuts", () => {
  const runs: string[] = [];
  const win = new Window();
  const save = new Command("save", "Save").onRun(() => {
    runs.push("save");
  });
  win.addCommand(save);
  mountDesktopLayer(win, { kind: "wallpaper", environment: host.environment });
  expect(press("Enter").nativeDefault).toBe("allow");
  expect(press("Escape").nativeDefault).toBe("allow");
  press("s", { ctrl: true });
  expect(runs).toEqual([]);
  save.shortcut("Ctrl+S");
  expect(press("s", { ctrl: true }).nativeDefault).toBe("suppress");
  expect(runs).toEqual(["save"]);
  activeWindow();
  expect(press("s", { ctrl: true }).nativeDefault).toBe("allow");
  expect(runs).toEqual(["save"]);
});

test("opted-in wallpaper hears keys with a window active, never text or hidden-layer keys", () => {
  const heard: string[] = [];
  const win = new Window().onKeyDown((e) => {
    heard.push(e.key);
  });
  const layer = mountDesktopLayer(win, {
    kind: "wallpaper",
    keys: true,
    environment: host.environment,
  });
  activeWindow();
  press("a");
  press("b", { inText: true });
  layer.hide();
  press("c");
  layer.show();
  press("d");
  layer.dispose();
  press("e");
  expect(heard).toEqual(["a", "d"]);
});

test("a held wallpaper key prevents or replays its command exactly once", () => {
  let answer: KeyDeferral | null = null;
  let runs = 0;
  const win = new Window().onKeyDown(() => {
    answer = deferKeyDefault();
  });
  win.addCommand(
    new Command("save", "Save").shortcut("Ctrl+S").onRun(() => {
      runs++;
    }),
  );
  const layer = mountDesktopLayer(win, {
    kind: "wallpaper",
    keys: true,
    environment: host.environment,
  });
  press("s", { ctrl: true });
  expect(runs).toBe(0);
  expect(answer).not.toBeNull();
  answer!.answer("prevent");
  expect(runs).toBe(0);
  press("s", { ctrl: true });
  answer!.answer("default");
  answer!.answer("default");
  expect(runs).toBe(1);
  press("s", { ctrl: true });
  layer.dispose();
  answer!.answer("default");
  expect(runs).toBe(1);
});

test("a saver never installs a key route even when keys were requested", () => {
  const heard: string[] = [];
  const content = new Box().onKeyDown((e) => {
    heard.push(e.key);
  });
  const layer = mountDesktopLayer(content, {
    kind: "saver",
    keys: true,
    pointer: "auto",
    environment: host.environment,
  });
  expect(press("Enter").nativeDefault).toBe("allow");
  expect(heard).toEqual([]);
  expect(layer.kind).toBe("saver");
});

test("a form layer uses its own lifetime and its replacement is independent", async () => {
  const caller = new AbortController();
  const own = new AbortController();
  const form = new Form().child(new Box());
  establishWindowLifetime(form, own.signal);
  await form.load();
  const first = mountDesktopLayer(form, {
    kind: "wallpaper",
    signal: caller.signal,
    environment: host.environment,
  });
  caller.abort();
  expect(first.isVisible()).toBe(true);
  await form.close();
  expect(first.isVisible()).toBe(false);
  const replacement = new Form().child(new Box());
  const next = new AbortController();
  establishWindowLifetime(replacement, next.signal);
  await replacement.load();
  const second = mountDesktopLayer(replacement, {
    kind: "wallpaper",
    environment: host.environment,
  });
  own.abort();
  expect(second.isVisible()).toBe(true);
  next.abort();
  expect(second.isVisible()).toBe(false);
  replacement.dispose();
});

test("a layer with an aborted lifetime refuses before moving its content", () => {
  const own = new AbortController();
  own.abort();
  const content = new Box();
  expect(() =>
    mountDesktopLayer(content, {
      kind: "wallpaper",
      signal: own.signal,
      environment: host.environment,
    }),
  ).toThrow("ended");
  expect(content.lifecycle).toBe("detached");
  content.dispose();
});

test("one window cannot be mounted twice, including after disposal", () => {
  const content = new Box();
  const window = new Window().child(content);
  const layer = mountDesktopLayer(window, { kind: "wallpaper", environment: host.environment });
  expect(() =>
    mountDesktopLayer(window, { kind: "wallpaper", environment: host.environment }),
  ).toThrow("belongs to a desktop layer");
  expect(content.lifecycle).toBe("mounted");
  layer.dispose();
  expect(() =>
    mountDesktopLayer(window, { kind: "wallpaper", environment: host.environment }),
  ).toThrow("belongs to a desktop layer");
  window.dispose();
});

test("failed mount restores the window's content and allows retry", () => {
  const content = new Box();
  const window = new Window().child(content);
  const failed = recordingWindowEnvironment();
  failed.environment.dispose();
  expect(() =>
    mountDesktopLayer(window, { kind: "wallpaper", environment: failed.environment }),
  ).toThrow("disposed");
  expect(window.childNodes).toEqual([content]);
  expect(content.lifecycle).toBe("detached");
  const layer = mountDesktopLayer(window, { kind: "wallpaper", environment: host.environment });
  expect(layer.isVisible()).toBe(true);
  layer.dispose();
  window.dispose();
});

test("failed key registration restores mounted content and permits another layer", () => {
  const content = new Box();
  const win = new Window().child(content);
  const push = spyOn(host.environment.services.keyboard, "push").mockImplementationOnce(() => {
    throw new Error("key registration refused");
  });
  try {
    expect(() =>
      mountDesktopLayer(win, { kind: "wallpaper", environment: host.environment }),
    ).toThrow("key registration refused");
  } finally {
    push.mockRestore();
  }
  expect(win.childNodes).toEqual([content]);
  expect(content.lifecycle).toBe("detached");
  const layer = mountDesktopLayer(win, { kind: "wallpaper", environment: host.environment });
  expect(layer.isVisible()).toBe(true);
  layer.dispose();
  win.dispose();
});
