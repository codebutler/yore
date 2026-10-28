import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import {
  bindFileSystem,
  type FileSystemHost,
} from "../../sdk/system/files/internal/files-binding.ts";

// A fake console session: the real one starts a libretro core in a worker.
const calls: string[] = [];
const session = {
  pause: () => calls.push("pause"),
  resume: () => calls.push("resume"),
  reset: () => calls.push("reset"),
  setMuted: (m: boolean) => calls.push(m ? "mute" : "unmute"),
  saveState: (n: number) => calls.push("save" + n),
  loadState: (n: number) => calls.push("load" + n),
  dispose: async () => {},
};
mock.module("../../sdk/lib/retro.ts", () => ({ startRetro: async () => session }));
const { buildRetroView } = await import("./view.ts");
const { createRetroDriver } = await import("./retro-window.ts");

// The gallery lists /Home/Games and watches it; an empty filesystem is enough.
let unbind = () => {};
beforeAll(() => {
  unbind = bindFileSystem({
    list: async () => [],
    watch: () => ({ cancel() {} }),
    readBlob: async () => new Blob([new Uint8Array(4)]),
    invalidate() {},
  } as unknown as FileSystemHost);
});
afterAll(() => unbind());

function recordingWindow(): Window {
  const root = new Window({ frame: { name: "retro-commands", noTitlebar: true, noResize: true } });
  const mounted = root.mount(new RecordingRenderer(), "retro-commands");
  root.own(() => mounted.unmount());
  windowSystem(root).reveal(false);
  return root;
}

function build() {
  const win = recordingWindow();
  const view = buildRetroView(win);
  const driver = createRetroDriver(view);
  return { win, view, driver };
}

test("Retro declares its commands, About in the title list and the old toolbar", () => {
  const { win, view, driver } = build();
  const spec: Array<[string, string, string, string[]]> = [
    ["retro.games", "Games", "gamepad", []],
    ["retro.open", "Open ROM…", "folder", ["mod+o"]],
    ["retro.pause", "Pause", "pause", []],
    ["retro.reset", "Reset", "reload", []],
    ["retro.save-state", "Save State", "download", []],
    ["retro.load-state", "Load State", "upload", []],
    ["retro.mute", "Mute", "volume-2", []],
    ["retro.about", "About Retro", "info-box", []],
  ];
  for (const [id, label, icon, chords] of spec) {
    const command = win.command(id)!;
    expect([id, command.getLabel(), command.getIcon(), command.getShortcuts()]).toEqual([
      id,
      label,
      icon,
      chords,
    ]);
  }
  expect(win.command("retro.about")!.getGroup()).toBe("Help");
  expect(win.getTitleCommands()).toEqual(["retro.about"]);
  expect(win.toolbarEntries()).toEqual([
    "retro.games",
    "retro.open",
    "separator",
    "retro.pause",
    "retro.reset",
    "retro.save-state",
    "retro.load-state",
    "retro.mute",
  ]);
  // One command per chord.
  const seen = new Map<string, string>();
  for (const command of win.commands())
    for (const chord of command.getShortcuts()) {
      expect([chord, seen.get(chord)]).toEqual([chord, undefined]);
      seen.set(chord, command.id);
    }
  driver.teardown();
  view.dispose();
});

test("with no game only Open ROM and About are available", () => {
  const { win, view, driver } = build();
  const enabled = win
    .commands()
    .filter((c) => c.isEnabled())
    .map((c) => c.id);
  expect(enabled.sort()).toEqual(["retro.about", "retro.open"]);
  driver.teardown();
  view.dispose();
});

test("a running game enables the controls; Pause and Mute toggle their labels and glyphs", async () => {
  const { win, view, driver } = build();
  calls.length = 0;
  await driver.loadRom({ path: "/Home/Games/mario.nes", origName: "mario.nes" });
  for (const id of ["games", "pause", "reset", "save-state", "load-state", "mute"])
    expect([id, win.command("retro." + id)!.isEnabled()]).toEqual([id, true]);

  const pause = win.command("retro.pause")!;
  pause.run();
  expect([pause.getLabel(), pause.getIcon()]).toEqual(["Resume", "play"]);
  pause.run();
  expect([pause.getLabel(), pause.getIcon()]).toEqual(["Pause", "pause"]);

  const mute = win.command("retro.mute")!;
  mute.run();
  expect([mute.getLabel(), mute.getIcon()]).toEqual(["Unmute", "volume-x"]);
  mute.run();
  expect([mute.getLabel(), mute.getIcon()]).toEqual(["Mute", "volume-2"]);

  win.command("retro.reset")!.run();
  win.command("retro.save-state")!.run();
  win.command("retro.load-state")!.run();
  expect(calls).toEqual(["pause", "resume", "mute", "unmute", "reset", "save1", "load1"]);

  // Games returns to the gallery: the controls switch off again.
  win.command("retro.games")!.run();
  expect(win.command("retro.pause")!.isEnabled()).toBe(false);
  expect(win.command("retro.games")!.isEnabled()).toBe(false);
  driver.teardown();
  view.dispose();
});
