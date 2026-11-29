import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { sourceRows } from "../../sdk/gui/internal/menu-tree.ts";
import { bindStorageHost, type KeyValueStorage } from "../../sdk/platform/storage-host.ts";
import { buildFlashView } from "./view.ts";
import { createFlashDriver } from "./flash-window.ts";

// The catalog fetches from the Internet Archive; a headless view gets a fetch
// that never answers.
const realFetch = globalThis.fetch;
let unbind = () => {};
function memory(): KeyValueStorage {
  const map = new Map<string, string>();
  return {
    get: (key) => map.get(key) ?? null,
    set: (key, value) => {
      map.set(key, value);
    },
    delete: (key) => {
      map.delete(key);
    },
    clear: () => {
      map.clear();
    },
    entries: (prefix = "") => [...map].filter(([key]) => key.startsWith(prefix)),
  };
}
const local = memory();
beforeAll(() => {
  globalThis.fetch = (() => new Promise(() => {})) as unknown as typeof fetch;
  unbind = bindStorageHost({ local, session: memory(), onLocalChange: () => () => {} });
});
afterAll(() => {
  globalThis.fetch = realFetch;
  unbind();
});

function build() {
  const root = new Window({ frame: { name: "flash-commands", noTitlebar: true, noResize: true } });
  const mounted = root.mount(new RecordingRenderer(), "flash-commands");
  root.own(() => {
    mounted.unmount();
  });
  windowSystem(root).reveal(false);
  const view = buildFlashView(root);
  const driver = createFlashDriver(
    view.handle.console,
    {
      setStatus: (text) => {
        view.handle.setStatus(text);
      },
      backToCatalog: () => {
        view.handle.backToCatalog();
      },
    },
    root,
    view.handle.commands,
    view.handle.recentsMenu,
  );
  return {
    win: root,
    view,
    done: () => {
      driver.teardown();
      view.dispose();
    },
  };
}

test("Flash declares its commands, the title list and the movie toolbar as default", () => {
  local.clear();
  const { win, done } = build();
  const spec: Array<[string, string, string | null, string[]]> = [
    ["flash.open", "Open Movie…", "folder", ["mod+o"]],
    ["flash.open-recent", "Open Recent", null, []],
    ["flash.catalog", "Back to Catalog", "arrow-left", []],
    ["flash.rewind", "Rewind", "prev", []],
    ["flash.play", "Play", "play", []],
    ["flash.pause", "Pause", "pause", []],
    ["flash.about", "About Flash", "info-box", []],
  ];
  for (const [id, label, icon, chords] of spec) {
    const command = requiredFixtureValue(
      win.command(id),
      "Flash declares its commands, the title list and the movie toolbar as default requires win.command(id)",
    );
    expect([id, command.getLabel(), command.getIcon(), command.getShortcuts()]).toEqual([
      id,
      label,
      icon,
      chords,
    ]);
  }
  expect(
    requiredFixtureValue(
      win.command("flash.about"),
      'Flash declares its commands, the title list and the movie toolbar as default requires win.command("flash.about")',
    ).getGroup(),
  ).toBe("Help");
  expect(win.getTitleCommands()).toEqual([
    "flash.open",
    "flash.open-recent",
    "flash.catalog",
    "separator",
    "flash.about",
  ]);
  expect(win.toolbarEntries()).toEqual([
    "flash.open",
    "flash.open-recent",
    "flash.catalog",
    "separator",
    "flash.rewind",
    "flash.play",
    "flash.pause",
  ]);
  // One command per chord.
  const seen = new Map<string, string>();
  for (const command of win.commands())
    for (const chord of command.getShortcuts()) {
      expect([chord, seen.get(chord)]).toEqual([chord, undefined]);
      seen.set(chord, command.id);
    }
  done();
});

test("with no movie loaded only Open and About are available", () => {
  local.clear();
  const { win, done } = build();
  const enabled = win
    .commands()
    .filter((c) => c.isEnabled())
    .map((c) => c.id);
  expect(enabled.sort()).toEqual(["flash.about", "flash.open"]);
  done();
});

test("open-recent lists recents and Clear Recent empties it", async () => {
  local.clear();
  local.set(
    "yore.document.recents:Flash",
    JSON.stringify(["/Home/Games/pong.swf", "/Home/Games/snake.swf"]),
  );
  const { win, done } = build();
  const recent = requiredFixtureValue(
    win.command("flash.open-recent"),
    'open-recent lists recents and Clear Recent empties it requires win.command("flash.open-recent")',
  );
  expect(recent.isEnabled()).toBe(true);
  const menu = requiredFixtureValue(
    recent.getSubmenu(),
    "open-recent lists recents and Clear Recent empties it requires recent.getSubmenu()",
  );
  await sourceRows(menu);
  expect(menu.items().map((row) => row.getText())).toEqual([
    "pong.swf",
    "snake.swf",
    "",
    "Clear Recent Movies",
  ]);
  requiredFixtureValue(
    menu.items().at(-1),
    "open-recent lists recents and Clear Recent empties it requires menu.items().at(-1)",
  ).click();
  expect(
    JSON.parse(
      requiredFixtureValue(
        local.get("yore.document.recents:Flash"),
        'open-recent lists recents and Clear Recent empties it requires local.get("yore.document.recents:Flash")',
      ),
    ),
  ).toEqual([]);
  expect(recent.isEnabled()).toBe(false);
  await sourceRows(menu);
  expect(menu.items()).toHaveLength(0);
  done();
});
