// view.ts — Atlas's toolbar/search/statusbar CHROME (sdk/gui toolkit). The
// map itself — canvas drawing, pan/zoom pointer handling, tiled-data
// streaming, pushpins, and the edition/layers menu — is DOM-owning engine
// machinery that stays in map-canvas.ts (the routing graph search itself is
// pure and lives in store.ts). This file owns only the toolbar/search/
// statusbar widgets, wires their clicks straight to the engine's plain
// methods, and hands map-canvas.ts the retained stage Box it composes into.

import {
  Box,
  Toolbar,
  Icon,
  SearchField,
  StatusBar,
  each,
  effect,
  computed,
  accentColor as accent,
  windowColor as bgWindow,
  percent,
  type Window,
  type ReadSignal,
  Style,
  Text,
  Button,
} from "../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import { createAtlasState, type AtlasMode, type CitySuggestion } from "./store.ts";
import { mountAtlasEngine } from "./map-canvas.ts";

type AtlasEngine = ReturnType<typeof mountAtlasEngine>;

export interface AtlasViewHandle {
  root: Window;
  onQuit(): void;
}

function modeButton(
  mode: AtlasMode,
  icon: string,
  tip: string,
  current: ReadSignal<AtlasMode>,
  engine: { setMode(m: AtlasMode): void },
): Button {
  return new Button()
    .look("tool")
    .child(new Icon(icon))
    .tooltip(tip)
    .bindPressed(computed(() => current.get() === mode))
    .onClick(() => engine.setMode(mode));
}

function atlasView(cx: ViewCx): AtlasViewHandle {
  const state = createAtlasState();

  const stage = new Box().grow().minH(0).relative().clip();
  const engine: AtlasEngine = mountAtlasEngine(stage, state, cx.window);

  const toolbar = new Toolbar();
  toolbar.children([
    modeButton("pan", "globe", "Pan & zoom", state.mode, engine),
    modeButton("pin", "flag", "Drop pushpin", state.mode, engine),
    modeButton("route", "target", "Plan route", state.mode, engine),
    new Button()
      .look("tool")
      .child(new Icon("plus"))
      .tooltip("Zoom in")
      .onClick(() => engine.zoomAt("in")),
    new Button()
      .look("tool")
      .child(new Icon("minus"))
      .tooltip("Zoom out")
      .onClick(() => engine.zoomAt("out")),
    new Button()
      .look("tool")
      .child(new Icon("trash"))
      .tooltip("Clear pins & route")
      .onClick(() => engine.clearAll()),
    new Button()
      .look("tool")
      .child(new Icon("database"))
      .tooltip("Map layers")
      .bindPressed(state.editionActive)
      .onClick((e) => engine.openEditionMenu(e.bounds.left, e.bounds.bottom)),
  ]);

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
    .onInput((value) => state.query.set(value))
    .w(190)
    .relative()
    .onEnter((v) => engine.searchEnter(v))
    .onEscape(() => state.suggestions.set([]))
    .onBlur(() => setTimeout(() => state.suggestions.set([]), 150));
  // The field's own two-way Signal already keeps state.query current on
  // every keystroke; drive the engine's live suggestion search off it.
  search.own(
    effect(() => {
      engine.searchCities(state.query.get());
    }),
  );

  const searchWrap = new Box().relative();
  searchWrap.children([search, suggestList]);

  toolbar.child(new Box().grow()); // pushes the search field to the toolbar's end
  toolbar.child(searchWrap);

  const coords = new Text().style("inline").opacity(0.8);
  const msg = new Text().style("inline").opacity(0.9).ellipsis();
  coords.bindText(state.coords);
  msg.bindText(state.message);
  const status = new StatusBar().flexRow().justify("between").gap(12);
  status.children([coords, msg]);

  const root = cx.window;
  root.fill().minH(0).children([toolbar, stage, status]);

  return { root, onQuit: () => engine.onQuit() };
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
