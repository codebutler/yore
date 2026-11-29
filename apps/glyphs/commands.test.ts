import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { recordingWindowEnvironment } from "../../sdk/gui/test-environment.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { buildGlyphsView } from "./view.ts";

function recordingWindow() {
  const host = recordingWindowEnvironment(640, 540);
  const root = new Window({ frame: { name: "glyphs-commands", noTitlebar: true, noResize: true } });
  host.environment.mount(root);
  windowSystem(root).reveal(false);
  return { root, host };
}

test("Glyphs declares its search command, an empty title list and the search field as default", () => {
  const { root: win, host } = recordingWindow();
  const view = buildGlyphsView(win);
  const search = requiredFixtureValue(
    win.command("glyphs.focus-search"),
    'Glyphs declares its search command, an empty title list and the search field as default requires win.command("glyphs.focus-search")',
  );
  expect([search.getLabel(), search.getIcon(), search.getShortcuts()]).toEqual([
    "Search",
    "search",
    ["/", "mod+f"],
  ]);
  expect(win.getTitleCommands()).toEqual([]);
  expect(win.toolbarEntries()).toEqual(["glyphs.search"]);
  expect(win.toolbarItems().map((i) => i.id)).toEqual(["glyphs.search"]);
  // One command per chord; the select-arrow actions stay unlabeled keys.
  const seen = new Map<string, string>();
  for (const command of win.commands())
    for (const chord of command.getShortcuts()) {
      expect([chord, seen.get(chord)]).toEqual([chord, undefined]);
      seen.set(chord, command.id);
    }
  expect(win.commands().some((c) => c.id.startsWith("select-"))).toBe(false);
  view.dispose();
  host.environment.dispose();
});
