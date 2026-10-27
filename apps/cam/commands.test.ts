import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { sourceRows } from "../../sdk/gui/internal/menu-tree.ts";
import { buildCamView } from "./view.ts";
import { FILTERS } from "./filters.ts";

function recordingWindow(): Window {
  const root = new Window({ frame: { name: "cam-commands", noTitlebar: true, noResize: true } });
  const mounted = root.mount(new RecordingRenderer(), "cam-commands");
  root.own(() => mounted.unmount());
  windowSystem(root).reveal(false);
  return root;
}

function build(calls: string[], state = { index: 1, noBg: false }) {
  return buildCamView(recordingWindow(), {
    filterIndex: () => state.index,
    noBackground: () => state.noBg,
    onFilterSelect: (i) => {
      state.index = i;
      calls.push(`filter:${i}`);
    },
    onNoBackgroundToggle: () => {
      state.noBg = !state.noBg;
      calls.push("nobg");
    },
    onSnapshot: () => calls.push("snap"),
    onDetail: () => {},
  });
}

test("Cam declares its commands, an empty title list and the old toolbar as default", () => {
  const view = build([]);
  const win = view.root;
  const snap = win.command("cam.snapshot")!;
  expect([snap.getLabel(), snap.getIcon(), snap.getShortcuts()]).toEqual(["SNAP", null, ["space"]]);
  expect(snap.getTooltip()).toBe("Save snapshot to Desktop");
  expect(win.command("cam.filter")?.getTooltip()).toBe("Filter");
  expect(win.getTitleCommands()).toEqual([]);
  expect(win.toolbarEntries()).toEqual([
    "cam.filter",
    "cam.snapshot",
    "flexible-space",
    "cam.detail",
  ]);
  expect(win.toolbarItems().map((i) => i.id)).toEqual(["cam.detail"]);
  // One command per chord.
  const seen = new Map<string, string>();
  for (const command of win.commands())
    for (const chord of command.getShortcuts()) {
      expect([chord, seen.get(chord)]).toEqual([chord, undefined]);
      seen.set(chord, command.id);
    }
});

test("Snapshot runs the app's snapshot", () => {
  const calls: string[] = [];
  const view = build(calls);
  view.root.command("cam.snapshot")!.run();
  expect(calls).toEqual(["snap"]);
});

test("the filter command is a submenu of radio rows and a No Background check, and its label follows the filter", async () => {
  const calls: string[] = [];
  const state = { index: 1, noBg: false };
  const view = build(calls, state);
  const filter = view.root.command("cam.filter")!;
  expect(filter.getLabel()).toBe("ASCII");
  const menu = filter.getSubmenu()!;
  await sourceRows(menu);
  const rows = menu.items();
  const radios = rows.filter((r) => r.getIndicator() === "radio");
  expect(radios.map((r) => r.getText())).toEqual(FILTERS.map((f) => f.label));
  expect(radios.map((r) => r.isChecked())).toEqual(FILTERS.map((_, i) => i === 1));
  const noBg = rows[rows.length - 1]!;
  expect([noBg.getText(), noBg.getIndicator(), noBg.isChecked()]).toEqual([
    "No Background",
    "check",
    false,
  ]);
  radios[3]!.click();
  noBg.click();
  expect(calls).toEqual(["filter:3", "nobg"]);
  view.setFilterLabel("DITHER");
  expect(filter.getLabel()).toBe("DITHER");
});
