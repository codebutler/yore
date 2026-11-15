import { fixturePromise } from "../../../std/testing/promise.ts";
import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { Command } from "../../commands.ts";
import { setShortcutPlatform } from "../../shortcuts.ts";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { UiEnvironment } from "../../../platform/ui-environment.ts";
import { UiKeyboard } from "../../../platform/ui-keyboard.ts";
import { ManualUiScheduler } from "../../../platform/ui-scheduler.ts";
import { themePalette } from "../../../platform/theme-palette.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { Button } from "./button.ts";
import { Slider } from "./slider.ts";
import { Window, windowSystem } from "./window.ts";

function press(
  renderer: RecordingRenderer,
  id: string,
  key: string,
  mods: { ctrl?: boolean; meta?: boolean; alt?: boolean; shift?: boolean } = {},
) {
  return renderer.emit({
    type: "key",
    id,
    kind: "down",
    key,
    code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
    modifiers: {
      shift: mods.shift ?? false,
      ctrl: mods.ctrl ?? false,
      meta: mods.meta ?? false,
      alt: mods.alt ?? false,
    },
    repeat: false,
    composing: false,
  });
}

function setup() {
  const renderer = new RecordingRenderer();
  const button = new Button("Go");
  const win = new Window({ frame: { name: "window-commands" } });
  win.child(button);
  const mounted = widgetKernel(win).mount(renderer, "test");
  return { renderer, button, win, mounted };
}

test("a chord runs its command once", () => {
  const { renderer, button, win, mounted } = setup();
  let runs = 0;
  win.addCommand(
    new Command("go", "Go").shortcut("mod+p").onRun(() => {
      runs++;
    }),
  );
  const response = press(renderer, button.id, "p", { ctrl: true });
  expect(runs).toBe(1);
  expect(response).toMatchObject({ type: "consume" });
  mounted.dispose();
});

test("a submenu child's chord runs it", () => {
  const { renderer, button, win, mounted } = setup();
  const ran: string[] = [];
  const left = new Command("tile-left", "Left")
    .shortcut("ctrl+alt+shift+arrowleft")
    .onRun(() => void ran.push("left"));
  win.addCommand(new Command("tile", "Tile").submenu([left]));
  const response = press(renderer, button.id, "ArrowLeft", { ctrl: true, alt: true, shift: true });
  expect(ran).toEqual(["left"]);
  expect(response).toMatchObject({ type: "consume" });
  mounted.dispose();
});

test("a submenu child's browser-tab alternate runs once and matches its hint", () => {
  setShortcutPlatform("other", true);
  const { renderer, button, win, mounted } = setup();
  try {
    const ran: string[] = [];
    const newTab = new Command("tab.new", "New Tab")
      .shortcut("mod+t")
      .onRun(() => void ran.push("new tab"));
    win.addCommand(new Command("tabs", "Tabs").submenu([newTab]));
    expect(newTab.shortcutHint()).toBe("Ctrl+Alt+T");
    expect(press(renderer, button.id, "t", { ctrl: true, alt: true })).toMatchObject({
      type: "consume",
    });
    expect(ran).toEqual(["new tab"]);
  } finally {
    mounted.dispose();
    setShortcutPlatform("other");
  }
});

test("browser-tab Close Tab and Close Window have separate keys", () => {
  setShortcutPlatform("other", true);
  const { renderer, button, win, mounted } = setup();
  try {
    const ran: string[] = [];
    win.addCommand(
      new Command("window.close", "Close Window")
        .shortcut("ctrl+alt+shift+w")
        .onRun(() => void ran.push("window")),
    );
    win.addCommand(
      new Command("tab.close", "Close Tab").shortcut("mod+w").onRun(() => void ran.push("tab")),
    );
    expect(press(renderer, button.id, "w", { ctrl: true, alt: true })).toMatchObject({
      type: "consume",
    });
    expect(press(renderer, button.id, "w", { ctrl: true, alt: true, shift: true })).toMatchObject({
      type: "consume",
    });
    expect(ran).toEqual(["tab", "window"]);
  } finally {
    mounted.dispose();
    setShortcutPlatform("other");
  }
});

test("a plain-key chord does not fire while typing", () => {
  const renderer = new RecordingRenderer();
  const input = new Button("x");
  const win = new Window({ frame: { name: "window-commands-text" } });
  win.child(input);
  let runs = 0;
  win.addCommand(
    new Command("go", "Go").shortcut("f5").onRun(() => {
      runs++;
    }),
  );
  win.addCommand(
    new Command("plain", "Plain").shortcut("g").onRun(() => {
      runs += 10;
    }),
  );
  const mounted = widgetKernel(win).mount(renderer, "test");
  // The renderer reports whether the focus is in a text field.
  renderer.emit({
    type: "key",
    id: input.id,
    kind: "down",
    key: "g",
    code: "KeyG",
    modifiers: { shift: false, ctrl: false, meta: false, alt: false },
    repeat: false,
    composing: false,
    inText: true,
  });
  expect(runs).toBe(0);
  press(renderer, input.id, "g");
  expect(runs).toBe(10);
  mounted.dispose();
});

test("a focused widget that consumes the key keeps it", () => {
  const { renderer, button, win, mounted } = setup();
  let runs = 0;
  win.addCommand(
    new Command("go", "Go").shortcut("mod+p").onRun(() => {
      runs++;
    }),
  );
  button.onKeyStroke((sample) => (sample.key === "p" ? { type: "consume" } : undefined));
  press(renderer, button.id, "p", { ctrl: true });
  expect(runs).toBe(0);
  mounted.dispose();
});

test("deliverKey uses kernel capture, propagation and response merging without commands", () => {
  const { button, win, mounted } = setup();
  const calls: string[] = [];
  let commands = 0;
  win.addCommand(
    new Command("go", "Go").shortcut("mod+p").onRun(() => {
      commands++;
    }),
  );
  widgetKernel(win).onKeyEvent(() => {
    calls.push("window capture");
    return { type: "prevent-default" };
  }, "capture");
  button.onKeyStroke(() => {
    calls.push("button bubble");
    return { type: "stop-propagation" };
  });
  win.onKeyStroke(() => void calls.push("window bubble"));

  const response = windowSystem(win).deliverKey(
    {
      kind: "down",
      key: "p",
      code: "KeyP",
      keyCode: 80,
      location: 0,
      repeat: false,
      composing: false,
      inText: false,
      inLocalControl: false,
      shift: false,
      ctrl: true,
      alt: false,
      meta: false,
    },
    button,
  );

  expect(calls).toEqual(["window capture", "button bubble"]);
  expect(response).toEqual({ type: "consume" });
  expect(commands).toBe(0);
  mounted.dispose();
});

test("every chord of a multi-chord command runs it", () => {
  const { renderer, button, win, mounted } = setup();
  let runs = 0;
  win.addCommand(
    new Command("save", "Save").shortcut("mod+s", "f2").onRun(() => {
      runs++;
    }),
  );
  press(renderer, button.id, "s", { ctrl: true });
  press(renderer, button.id, "F2");
  expect(runs).toBe(2);
  mounted.dispose();
});

test("a disabled command's chord is not consumed", () => {
  const { renderer, button, win, mounted } = setup();
  let runs = 0;
  win.addCommand(
    new Command("go", "Go")
      .shortcut("mod+p")
      .enabled(false)
      .onRun(() => {
        runs++;
      }),
  );
  const response = press(renderer, button.id, "p", { ctrl: true });
  expect(runs).toBe(0);
  expect(response).not.toMatchObject({ type: "consume" });
  mounted.dispose();
});

test("duplicate ids throw; removeCommand forgets the chords", () => {
  const { renderer, button, win, mounted } = setup();
  let runs = 0;
  win.addCommand(
    new Command("go", "Go").shortcut("mod+p").onRun(() => {
      runs++;
    }),
  );
  expect(() => win.addCommand(new Command("go", "Again"))).toThrow("duplicate command id: go");
  expect(win.command("go")?.getLabel()).toBe("Go");
  expect(win.commands().map((c) => c.id)).toEqual(["go"]);
  win.removeCommand("go");
  expect(win.command("go")).toBeNull();
  expect(win.commands()).toEqual([]);
  press(renderer, button.id, "p", { ctrl: true });
  expect(runs).toBe(0);
  // The id is free again.
  win.addCommand(new Command("go", "Go"));
  mounted.dispose();
});

test("titleCommands round-trips", () => {
  const win = new Window({ frame: { name: "window-title-commands" } });
  expect(win.getTitleCommands()).toEqual([]);
  expect(win.titleCommands(["a", "separator", "b"])).toBe(win);
  expect(win.getTitleCommands()).toEqual(["a", "separator", "b"]);
});

test("a repeat keydown runs the command again", () => {
  const { renderer, button, win, mounted } = setup();
  let runs = 0;
  win.addCommand(
    new Command("down", "Down").shortcut("arrowdown").onRun(() => {
      runs++;
    }),
  );
  for (const repeat of [false, true, true]) {
    renderer.emit({
      type: "key",
      id: button.id,
      kind: "down",
      key: "ArrowDown",
      code: "ArrowDown",
      modifiers: { shift: false, ctrl: false, meta: false, alt: false },
      repeat,
      composing: false,
    });
  }
  expect(runs).toBe(3);
  mounted.dispose();
});

test("commands added during a content generation leave with it", () => {
  const { renderer, button, win, mounted } = setup();
  let runs = 0;
  win.addCommand(new Command("system", "System"));
  const dispose = widgetKernel(win).beginContentGeneration();
  win.addCommand(
    new Command("view", "View").shortcut("mod+p").onRun(() => {
      runs++;
    }),
  );
  press(renderer, button.id, "p", { ctrl: true });
  expect(runs).toBe(1);
  dispose();
  expect(win.commands().map((c) => c.id)).toEqual(["system"]);
  press(renderer, button.id, "p", { ctrl: true });
  expect(runs).toBe(1);
  // The next generation registers the same id again, and its keys work.
  widgetKernel(win).beginContentGeneration();
  win.addCommand(
    new Command("view", "View").shortcut("mod+p").onRun(() => {
      runs += 10;
    }),
  );
  press(renderer, button.id, "p", { ctrl: true });
  expect(runs).toBe(11);
  mounted.dispose();
});

test("the window system's commands added during a content generation stay, keys and all", () => {
  const { renderer, button, win, mounted } = setup();
  let runs = 0;
  const dispose = widgetKernel(win).beginContentGeneration();
  windowSystem(win).addCommand(
    new Command("system.late", "Late").shortcut("mod+l").onRun(() => {
      runs++;
    }),
  );
  win.addCommand(new Command("view", "View"));
  dispose();
  expect(win.commands().map((c) => c.id)).toEqual(["system.late"]);
  // Its key still runs it, though the generation took the key listener its
  // first command installed.
  press(renderer, button.id, "l", { ctrl: true });
  expect(runs).toBe(1);
  mounted.dispose();
});

/** A recording UI environment whose keys go through the keyboard broker,
 *  the focus owner first. */
function brokerEnvironment() {
  const renderer = new RecordingRenderer({
    keyboardDelivery: "broker",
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
  const keyboard = new UiKeyboard();
  const scheduler = new ManualUiScheduler();
  const environment = new UiEnvironment(
    {
      geometry: { read: () => ({ width: 320, height: 240, scale: 1 }), subscribe: () => () => {} },
      preferences: {
        read: () => ({
          palette: themePalette("light"),
          colorScheme: "light" as const,
          reducedMotion: true,
        }),
        subscribe: () => () => {},
      },
      scheduler,
      keyboard,
      assets: { read: () => fixturePromise(() => new Uint8Array()) },
      fonts: { ready: async () => {} },
    },
    (root, owner, options) => widgetKernel(root).mount(renderer, "recording", owner, options),
    () => {
      keyboard.dispose();
      scheduler.dispose();
    },
  );
  return { renderer, keyboard, environment };
}

test("a plain-key chord yields to a focused slider's arrows", () => {
  const { renderer, keyboard, environment } = brokerEnvironment();
  const slider = new Slider(5, 0, 10, 1);
  const button = new Button("Go");
  const win = new Window({ frame: { name: "window-commands-slider" } });
  win.child(slider).child(button);
  let runs = 0;
  win.addCommand(
    new Command("right", "Right").shortcut("arrowright").onRun(() => {
      runs++;
    }),
  );
  environment.mount(win);
  win.setVisibility(true);
  const inputs = renderer.mounts[0].inputs;
  const key = () =>
    keyboard.dispatch({
      kind: "down",
      key: "ArrowRight",
      code: "ArrowRight",
      keyCode: 0,
      location: 0,
      repeat: false,
      shift: false,
      alt: false,
      ctrl: false,
      meta: false,
      inText: false,
      composing: false,
      preventDefault() {},
      stopPropagation() {},
      consume() {},
    });
  inputs.observeFocus({ id: slider.id, focused: true });
  key();
  expect(runs).toBe(0);
  inputs.observeFocus({ id: slider.id, focused: false });
  inputs.observeFocus({ id: button.id, focused: true });
  key();
  expect(runs).toBe(1);
  environment.dispose();
});

test("with nothing inside focused, the window's frame runs the commands", () => {
  const { renderer, keyboard, environment } = brokerEnvironment();
  const win = new Window({ frame: { name: "window-commands-unfocused" } });
  win.child(new Button("Go"));
  let runs = 0;
  win.addCommand(new Command("go", "Go").shortcut("f5").onRun(() => void runs++));
  environment.mount(win);
  win.setVisibility(true);
  windowSystem(win).selectInputLead(true);
  const f5 = () =>
    keyboard.dispatch({
      kind: "down",
      key: "F5",
      code: "F5",
      keyCode: 0,
      location: 0,
      repeat: false,
      shift: false,
      alt: false,
      ctrl: false,
      meta: false,
      inText: false,
      composing: false,
      preventDefault() {},
      stopPropagation() {},
      consume() {},
    });
  f5();
  expect(runs).toBe(1);
  // The content hears the key as its own stroke (rootKey), so the commands
  // run first, as they do for a focused widget's key; the app's own key
  // handler hears only a key no command took.
  const heard: string[] = [];
  win.onKey((key) => {
    heard.push(key.key);
  });
  f5();
  expect(runs).toBe(2);
  expect(heard).toEqual([]);
  requiredFixtureValue(
    win.command("go"),
    'with nothing inside focused, the window\'s frame runs the commands requires win.command("go")',
  ).enabled(false);
  f5();
  expect(runs).toBe(2);
  expect(heard).toEqual(["F5"]);
  void renderer;
  environment.dispose();
});

test("a command and Window.onKey on one chord: the command runs once, onKey never hears it", () => {
  // Focused: the command runs while the key bubbles.
  const focused = setup();
  let runs = 0;
  const heard: string[] = [];
  focused.win.addCommand(new Command("go", "Go").shortcut("mod+p").onRun(() => void runs++));
  focused.win.onKey((key) => {
    heard.push(key.key);
  });
  press(focused.renderer, focused.button.id, "p", { ctrl: true });
  expect(runs).toBe(1);
  expect(heard).toEqual([]);
  focused.mounted.dispose();

  // Nothing focused: the content hears the key as a root stroke first.
  const { keyboard, environment } = brokerEnvironment();
  const win = new Window({ frame: { name: "window-commands-collision" } });
  win.child(new Button("Go"));
  let unfocusedRuns = 0;
  const unfocusedHeard: string[] = [];
  win.addCommand(new Command("go", "Go").shortcut("mod+p").onRun(() => void unfocusedRuns++));
  win.onKey((key) => {
    unfocusedHeard.push(key.key);
  });
  environment.mount(win);
  win.setVisibility(true);
  windowSystem(win).selectInputLead(true);
  keyboard.dispatch({
    kind: "down",
    key: "p",
    code: "KeyP",
    keyCode: 0,
    location: 0,
    repeat: false,
    shift: false,
    alt: false,
    ctrl: true,
    meta: false,
    inText: false,
    composing: false,
    preventDefault() {},
    stopPropagation() {},
    consume() {},
  });
  expect(unfocusedRuns).toBe(1);
  expect(unfocusedHeard).toEqual([]);
  environment.dispose();
});

test("a group lead fallback runs its command before onKey, exactly once", () => {
  const { keyboard, environment } = brokerEnvironment();
  const lead = new Window({ frame: { name: "group-lead" } });
  const member = new Window({ frame: { name: "group-member" } });
  const order: string[] = [];
  const command = new Command("go", "Go").shortcut("f5").onRun(() => void order.push("command"));
  lead.addCommand(command);
  lead.onKey(() => void order.push("lead key"));
  member.onKey(() => void order.push("member key"));
  environment.mount(lead);
  environment.mount(member);
  lead.setVisibility(true);
  member.setVisibility(true);
  windowSystem(member).selectInputLead(true, lead);
  const f5 = () =>
    keyboard.dispatch({
      kind: "down",
      key: "F5",
      code: "F5",
      keyCode: 0,
      location: 0,
      repeat: false,
      shift: false,
      alt: false,
      ctrl: false,
      meta: false,
      inText: false,
      composing: false,
      preventDefault() {},
      stopPropagation() {},
      consume() {},
    });
  f5();
  expect(order).toEqual(["member key", "command"]);
  command.enabled(false);
  f5();
  expect(order).toEqual(["member key", "command", "member key", "lead key"]);
  environment.dispose();
});
