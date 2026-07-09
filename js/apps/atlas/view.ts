// view.ts — Atlas's toolbar/search/statusbar CHROME (sdk/gui toolkit). The
// map itself — canvas drawing, pan/zoom pointer handling, tiled-data
// streaming, the highway routing search, pushpins, and the edition/layers
// menu — is DOM-owning engine machinery that stays in dom-host.js per
// CLAUDE.md ("Map-rendering machinery ... stays in a dom-host.js — port the
// CHROME (toolbars, sidebars, search, layers UI) to widgets"). This file
// owns only the toolbar/search/statusbar widgets, wires their clicks straight
// to the engine's plain methods (mirroring weave's dom-host wiring), and
// hands dom-host.js the map's mount element through the stage Box's
// `.hostEl()` escape hatch — an opaque handle this DOM-free file never reads.

import {
  Window,
  Box,
  Span,
  Toolbar,
  ToolButton,
  Icon,
  SearchField,
  StatusBar,
  each,
  effect,
  computed,
  accent,
  type WindowChrome,
  type ReadSignal,
} from "../../../sdk/gui/toolkit.ts";
import { createAtlasState, type AtlasMode, type CitySuggestion } from "./store.ts";
import { mountAtlasEngine } from "./dom-host.js";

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
    .bindAttr(
      "data-active",
      computed(() => (current.get() === mode ? "true" : null)),
    )
    .onClick(() => engine.setMode(mode));
}

export function buildAtlasView(chrome: WindowChrome): AtlasViewHandle {
  const state = createAtlasState();

  const stage = new Box().grow().minH(0).relative().clip();
  let engine!: AtlasEngine;
  stage.hostEl((el) => {
    engine = mountAtlasEngine(el, state);
  });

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
      .bindAttr(
        "data-active",
        computed(() => (state.editionActive.get() ? "true" : null)),
      )
      .onClick((e) => engine.openEditionMenu(e.left, e.bottom)),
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

  const suggestList = each(state.suggestions, suggestRow)
    .absolute()
    .top("100%")
    .right(0)
    .z(20)
    .minW(170)
    .maxH(240)
    .scrollY()
    .bg("var(--bg-window)")
    .border(accent(0.3))
    .shadow(`2px 2px 0 ${accent(0.2)}`)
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

  const root = new Window(chrome).fill().minH(0);
  root.children([toolbar, stage, status]);

  return { root, onQuit: () => engine.onQuit() };
}
