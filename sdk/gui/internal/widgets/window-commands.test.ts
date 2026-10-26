import { expect, test } from "bun:test";
import { Command } from "../../commands.ts";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { Button } from "./button.ts";
import { Window } from "./window.ts";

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
  const mounted = win.mount(renderer, "test");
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
  const mounted = win.mount(renderer, "test");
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
