import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Window } from "../../sdk/gui/toolkit.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { providePainterWorkers } from "../../sdk/gui/internal/painter-workers.ts";
import { buildUsageView } from "./view.ts";
import { scanning } from "./store.ts";

// The sunburst draws in a painter worker the desktop starts; a headless view
// gets one that never paints, which is all the commands need.
beforeAll(() => {
  providePainterWorkers(() => ({
    thread: {} as never,
    post() {},
    onMessage: () => () => {},
    onError: () => () => {},
    terminate() {},
  }));
});
afterAll(() => {
  providePainterWorkers(null);
});

function build() {
  const host = recordingEnvironment(800);
  const win = new Window({ frame: { name: "usage-commands" } });
  host.environment.mount(win);
  const view = buildUsageView(win);
  return {
    win,
    view,
    done: () => {
      view.dispose();
      host.environment.dispose();
    },
  };
}

test("Usage declares Rescan, an empty title list and the old toolbar as default", () => {
  const { win, done } = build();
  const rescan = requiredFixtureValue(
    win.command("usage.rescan"),
    'Usage declares Rescan, an empty title list and the old toolbar as default requires win.command("usage.rescan")',
  );
  expect([rescan.getLabel(), rescan.getIcon(), rescan.getShortcuts()]).toEqual([
    "Rescan",
    "reload",
    ["mod+r", "f5"],
  ]);
  expect(win.getTitleCommands()).toEqual([]);
  expect(win.toolbarEntries()).toEqual([
    "usage.root",
    "usage.rescan",
    "flexible-space",
    "usage.total",
  ]);
  expect(win.toolbarItems().map((i) => i.id)).toEqual(["usage.root", "usage.total"]);
  // One command per chord.
  const seen = new Map<string, string>();
  for (const command of win.commands())
    for (const chord of command.getShortcuts()) {
      expect([chord, seen.get(chord)]).toEqual([chord, undefined]);
      seen.set(chord, command.id);
    }
  done();
});

test("Rescan keeps its reload chords claimed while a scan is running", () => {
  const { win, done } = build();
  const rescan = requiredFixtureValue(
    win.command("usage.rescan"),
    'Rescan keeps its reload chords claimed while a scan is running requires win.command("usage.rescan")',
  );
  scanning.set(false);
  expect(rescan.isEnabled()).toBe(true);
  scanning.set(true);
  expect(rescan.isEnabled()).toBe(true);
  scanning.set(false);
  done();
});
