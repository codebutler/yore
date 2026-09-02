// view.ts — Atlas's toolbar/search/statusbar CHROME (sdk/gui toolkit). The
// map itself — canvas drawing, pan/zoom pointer handling, tiled-data
// streaming, pushpins, and the edition/layers menu — is DOM-owning engine
// machinery that stays in map-canvas.ts (the routing graph search itself is
// pure and lives in store.ts). This file owns only the toolbar/search/
// statusbar widgets, wires their clicks straight to the engine's plain
// methods, and hands map-canvas.ts the retained stage Box it composes into.

import {
  RWindow as Window,
  RBox as Box,
  Span,
  Toolbar,
  ToolButton,
  Icon,
  SearchField,
  StatusBar,
  retainedEach,
  effect,
  computed,
  accentColor as accent,
  windowColor as bgWindow,
  percent,
  type WindowChrome,
  type ReadSignal,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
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
): ToolButton {
  return new ToolButton()
    .child(new Icon(icon))
    .tooltip(tip)
    .bindActive(computed(() => current.get() === mode))
    .onClick(() => engine.setMode(mode));
}

function atlasView(cx: ViewCx): AtlasViewHandle {
  const state = createAtlasState();

  const stage = new Box().grow().minH(0).relative().clip();
  const engine: AtlasEngine = mountAtlasEngine(stage, state);

  const toolbar = new Toolbar();
  toolbar.children([
    modeButton("pan", "globe", "Pan & zoom", state.mode, engine),
    modeButton("pin", "flag", "Drop pushpin", state.mode, engine),
    modeButton("route", "target", "Plan route", state.mode, engine),
    new ToolButton()
      .child(new Icon("plus"))
      .tooltip("Zoom in")
      .onClick(() => engine.zoomAt("in")),
    new ToolButton()
      .child(new Icon("minus"))
      .tooltip("Zoom out")
      .onClick(() => engine.zoomAt("out")),
    new ToolButton()
      .child(new Icon("trash"))
      .tooltip("Clear pins & route")
      .onClick(() => engine.clearAll()),
    new ToolButton()
      .child(new Icon("database"))
      .tooltip("Map layers")
      .bindActive(state.editionActive)
      .onClick((e) => engine.openEditionMenu(e.bounds.left, e.bounds.bottom)),
  ]);

  const suggestRow = (c: CitySuggestion) =>
    new Box()
      .padX(8)
      .padY(3)
      .nowrap()
      .cursor("pointer")
      .hover((s) => s.bg(accent(0.25)))
      .onClick(() => {
        state.query.set(c.name);
        engine.goToCity(c);
      })
      .child(new Span().text(c.state ? `${c.name}, ${c.state}` : c.name));

  const suggestList = retainedEach(state.suggestions, suggestRow)
    .absolute()
    .top(percent(100))
    .right(0)
    .z(20)
    .minW(170)
    .maxH(240)
    .scrollY()
    .bg(bgWindow())
    .border(accent(0.3))
    .shadow(accent(0.2), 2, 2, 0)
    .bindVisible(computed(() => state.suggestions.get().length > 0));

  const search = new SearchField(state.query, { placeholder: "Find a city…" })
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

  const coords = new Span().opacity(0.8);
  const msg = new Span().opacity(0.9).ellipsis();
  coords.bindText(state.coords);
  msg.bindText(state.message);
  const status = new StatusBar().flexRow().justify("between").gap(12);
  status.children([coords, msg]);

  const root = new Window(cx.chrome).fill().minH(0);
  root.children([toolbar, stage, status]);

  return { root, onQuit: () => engine.onQuit() };
}

export function buildAtlasView(chrome: WindowChrome): AtlasViewHandle {
  const view = mountView(chrome, atlasView);
  return {
    root: view.root,
    onQuit: () => {
      view.onQuit();
      view.dispose();
    },
  };
}
