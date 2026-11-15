// view.ts — Atlas's commands/search/statusbar CHROME (sdk/gui toolkit). The
// map itself — canvas drawing, pan/zoom pointer handling, tiled-data
// streaming, pushpins, and the edition/layers menu — is DOM-owning engine
// machinery that stays in map-canvas.ts (the routing graph search itself is
// pure and lives in store.ts). This file owns only the toolbar/search/
// statusbar widgets, wires their clicks straight to the engine's plain
// methods, and hands map-canvas.ts the retained stage Box it composes into.

import {
  Box,
  Command,
  SearchField,
  ToolbarItem,
  StatusBar,
  each,
  effect,
  computed,
  accentColor as accent,
  windowColor as bgWindow,
  percent,
  type Window,
  Style,
  Text,
} from "../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import { createAtlasState, type AtlasMode, type CitySuggestion } from "./store.ts";
import { mountAtlasEngine } from "./map-canvas.ts";

type AtlasEngine = ReturnType<typeof mountAtlasEngine>;

export interface AtlasViewHandle {
  root: Window;
  onQuit(): void;
}

function atlasView(cx: ViewCx): AtlasViewHandle {
  const state = createAtlasState();

  const stage = new Box().grow().minH(0).relative().clip();
  const engine: AtlasEngine = mountAtlasEngine(stage, state, cx.window);

  // ── Commands ─────────────────────────────────────────────────────
  // The old toolbar's buttons. Atlas has no titlebar commands (its title
  // list is empty); the toolbar below is where they live.
  const modeCommand = (mode: AtlasMode, label: string, icon: string) =>
    new Command(`atlas.mode-${mode}`, label)
      .icon(icon)
      .group("Map")
      .bindChecked(computed(() => state.mode.get() === mode))
      .onRun(() => {
        engine.setMode(mode);
      });
  const layersCommand = new Command("atlas.layers", "Map Layers")
    .icon("database")
    .group("Map")
    .submenu(engine.layersMenu())
    .bindChecked(state.editionActive);
  for (const command of [
    modeCommand("pan", "Pan & Zoom", "globe"),
    modeCommand("pin", "Drop Pushpin", "flag"),
    modeCommand("route", "Plan Route", "target"),
    // Plain + and - (= is + without Shift), as in Viewer; the browser's own
    // ⌘+/⌘- page zoom is left alone.
    new Command("atlas.zoom-in", "Zoom In")
      .icon("plus")
      .group("Map")
      .shortcut("+", "=")
      .onRun(() => {
        engine.zoomAt("in");
      }),
    new Command("atlas.zoom-out", "Zoom Out")
      .icon("minus")
      .group("Map")
      .shortcut("-")
      .onRun(() => {
        engine.zoomAt("out");
      }),
    new Command("atlas.clear", "Clear Pins & Route")
      .icon("trash")
      .group("Map")
      .onRun(() => {
        engine.clearAll();
      }),
    layersCommand,
  ])
    cx.window.addCommand(command);
  cx.window.titleCommands([]);

  const suggestRow = (c: CitySuggestion) =>
    new Box()
      .padX(8)
      .padY(3)
      .nowrap()
      .cursor("pointer")
      .hover(new Style().background(accent(0.25)))
      .onClick(() => {
        state.query.set(c.name);
        engine.goToCity(c);
      })
      .child(new Text().style("inline").text(c.state ? `${c.name}, ${c.state}` : c.name));

  const suggestList = each(state.suggestions, suggestRow)
    .absolute()
    .top(percent(100))
    .right(0)
    .z(20)
    .minW(170)
    .maxH(240)
    .scrollY()
    .background(bgWindow())
    .border(accent(0.3))
    .shadow(accent(0.2), 2, 2, 0)
    .bindVisible(computed(() => state.suggestions.get().length > 0));

  const search = new SearchField({ placeholder: "Find a city…" })
    .bindValue(state.query)
    .onInput((value) => {
      state.query.set(value);
    })
    .w(190)
    .relative()
    .onEnter((v) => {
      engine.searchEnter(v);
    })
    .onEscape(() => {
      state.suggestions.set([]);
    })
    .onBlur(() =>
      setTimeout(() => {
        state.suggestions.set([]);
      }, 150),
    );
  // The field's own two-way Signal already keeps state.query current on
  // every keystroke; drive the engine's live suggestion search off it.
  search.own(
    effect(() => {
      engine.searchCities(state.query.get());
    }),
  );

  const searchWrap = new Box().relative();
  searchWrap.children([search, suggestList]);

  // The city search with its suggestion popup is a toolbar item, pinned at
  // the end after the arrangement's flexible space.
  cx.window.addToolbarItem(
    new ToolbarItem("atlas.search", "Search").icon("search").content(searchWrap),
  );
  cx.window.toolbar(
    [
      "atlas.mode-pan",
      "atlas.mode-pin",
      "atlas.mode-route",
      "atlas.zoom-in",
      "atlas.zoom-out",
      "atlas.clear",
      "atlas.layers",
      "flexible-space",
      "atlas.search",
    ],
    { id: "main" },
  );

  const coords = new Text().style("inline").opacity(0.8);
  const msg = new Text().style("inline").opacity(0.9).ellipsis();
  coords.bindText(state.coords);
  msg.bindText(state.message);
  const status = new StatusBar().flexRow().justify("between").gap(12);
  status.children([coords, msg]);

  const root = cx.window;
  root.fill().minH(0).children([stage, status]);

  return {
    root,
    onQuit: () => {
      engine.onQuit();
    },
  };
}

export function buildAtlasView(window: Window): AtlasViewHandle {
  const view = mountView(window, atlasView);
  return {
    root: view.root,
    onQuit: () => {
      view.onQuit();
      view.dispose();
    },
  };
}
