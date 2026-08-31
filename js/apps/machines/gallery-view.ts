// gallery-view.ts — the "New Virtual Machine" sheet: a searchable OS tile
// grid + Cancel/OK footer. Pure toolkit UI; dom-host.js mounts this as a
// sheet attached to the manager window (mountWindow's `sheet` option isn't
// modeled by gui-app.ts's toolkitApp/mountToolkitInstanceWindow, so
// dom-host.js drives `windowChrome` + `mountWindow` directly — see its
// `openGallery`).

import {
  RWindow as Window,
  RBox as Box,
  RSpan as Span,
  RIcon as Icon,
  RButton as Button,
  RGhostButton as GhostButton,
  RLabel as Label,
  RSelect as Select,
  RSearchField as SearchField,
  RToolbar as Toolbar,
  rAccent as accent,
  rForeground as fg,
  rButton as bgButton,
  rWindow as bgWindow,
  retainedEach as each,
} from "../../../sdk/gui/toolkit.ts";
import { signal, computed, effect, type Signal } from "../../../sdk/gui/reactive.ts";
import type { WindowChrome } from "../../../sdk/gui/window-chrome.ts";
import { mountView } from "../../../sdk/gui/view.ts";
import type { Profile } from "./view.ts";

// One gallery tile = one operating system. `engines` are the backend ids that
// can run it (preference order; first is the default). Engine selection is a
// separate concern from OS choice — the footer dropdown picks it — so the tile
// shows only the OS, no per-engine subtitle.
export interface GalleryEntry {
  profile: Profile;
  engines: string[];
}

export interface GalleryViewHandle {
  root: Window;
  selected: Signal<GalleryEntry | null>;
  query: Signal<string>;
  /** "" = automatic (each OS on its default engine); else a backend id that
   *  filters the grid to OSes it can run and launches them on it. */
  engine: Signal<string>;
  dispose(): void;
}

export interface GalleryViewOpts {
  entries: GalleryEntry[];
  /** Footer dropdown choices: `{ value: "" | backendId, label }`, "" first. */
  engineOptions: { value: string; label: string }[];
  onCancel: () => void;
  onOk: () => void;
  onConfirm: (entry: GalleryEntry) => void;
}

function bareIcon(cls: string): string {
  return cls.replace(/^px-/, "");
}

function galleryView(
  chrome: WindowChrome,
  opts: GalleryViewOpts,
): Omit<GalleryViewHandle, "dispose"> {
  const query = signal("");
  const selected = signal<GalleryEntry | null>(null);
  const engine = signal("");

  const filtered = computed(() => {
    const q = query.get().trim().toLowerCase();
    const eng = engine.get();
    return opts.entries.filter((e) => {
      // Engine filter: Automatic ("") shows every OS; a specific engine shows
      // only the OSes it can run.
      if (eng && !e.engines.includes(eng)) return false;
      if (!q) return true;
      return `${e.profile.name} ${e.profile.description}`.toLowerCase().includes(q);
    });
  });
  // A selected OS the engine filter hides can't be launched — drop it.
  effect(() => {
    const sel = selected.get();
    if (sel && !filtered.get().includes(sel)) selected.set(null);
  });
  const count = computed(() => filtered.get().length);
  const countText = computed(() => `${count.get()} system${count.get() === 1 ? "" : "s"}`);

  const searchField = new SearchField(query, { placeholder: "Search systems…" }).grow();
  const countLabel = new Label().opacity(0.6).size(13).flexNone().nowrap().bindText(countText);
  // Standard yore-toolbar band — gap/padding/border/tint come from the widget.
  const head = new Toolbar();
  head.children([searchField, countLabel]);

  const grid = each<GalleryEntry>(filtered, (entry) => {
    const isSelected = computed(() => selected.get() === entry);
    const tile = new GhostButton()
      .flexCol()
      .items("center")
      .gap(5)
      .padX(8)
      .padY(10)
      .border(fg(0.15))
      .rounded(3)
      .bg(bgButton())
      .cursor("pointer")
      .align("center")
      .hover((s) => s.bg(accent(0.14)).border(accent(0.5)))
      .selected(isSelected, (s) => s.bg(accent(0.85)).color(bgWindow()).border(accent(1)))
      .onClick(() => selected.set(entry));
    tile.onDoubleClick(() => {
      selected.set(entry);
      opts.onConfirm(entry);
    });
    tile.child(new Icon(bareIcon(entry.profile.icon)).w(28).h(28));
    // One line, the OS name — no engine subtitle (that's the footer dropdown's
    // job now). lineHeight(18) keeps the name row a fixed height.
    tile.child(new Span(entry.profile.name).weight(700).lineHeight(18));
    return tile;
  });
  grid.grow().minH(0).scroll().gridAutoColumns(132).gap(8).p(10).alignContent("start");

  // Engine selector (bottom-left): picks which emulator runs the launched OS,
  // and filters the grid to what that engine can boot. Automatic = every OS on
  // its default engine.
  const engineSelect = new Select(opts.engineOptions).value("").onChange((v) => engine.set(v));
  const engineLabel = new Label().text("Engine").opacity(0.6).size(13).flexNone().nowrap();
  const engineGroup = new Box()
    .flexRow()
    .items("center")
    .gap(6)
    .children([engineLabel, engineSelect]);

  const cancelBtn = new Button().text("Cancel").minW(76).padX(14).padY(3).onClick(opts.onCancel);
  const okBtn = new Button()
    .text("OK")
    .minW(76)
    .padX(14)
    .padY(3)
    .bindDisabled(computed(() => !selected.get()))
    .onClick(() => {
      const s = selected.get();
      if (s) opts.onOk();
    });
  const actions = new Box().flexRow().gap(8).children([cancelBtn, okBtn]);
  const foot = new Box()
    .flexRow()
    .items("center")
    .justify("between")
    .gap(8)
    .padX(10)
    .padY(8)
    .borderTop(fg(0.15));
  foot.children([engineGroup, actions]);

  const root = new Window(chrome).fill().minH(0);
  root.children([head, grid, foot]);

  return { root, selected, query, engine };
}

export function buildGalleryView(chrome: WindowChrome, opts: GalleryViewOpts): GalleryViewHandle {
  return mountView(chrome, () => galleryView(chrome, opts));
}
