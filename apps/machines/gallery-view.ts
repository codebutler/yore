// gallery-view.ts — the "New Virtual Machine" sheet: a searchable OS tile
// grid + Cancel/OK footer. Pure toolkit UI; dom-host.js mounts this as a
// sheet attached to the manager window (mountWindow's `sheet` option isn't
// modeled by gui-app.ts's toolkitApp/mountToolkitInstanceWindow, so
// dom-host.js drives `windowChrome` + `mountWindow` directly — see its
// `openGallery`).

import {
  Box,
  Icon,
  Button,
  Select,
  SearchField,
  Toolbar,
  accentColor as accent,
  foregroundColor as fg,
  buttonColor as bgButton,
  windowColor as bgWindow,
  each,
  Style,
  Text,
} from "../../sdk/gui/toolkit.ts";
import { signal, computed, effect, type Signal } from "../../sdk/std/signal.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { mountView, type MountedView } from "../../sdk/gui/view.ts";
import { machineHost } from "../../sdk/lib/emulator/machines.ts";
import type { Profile } from "./view.ts";

// One gallery tile = one operating system. `engines` are the backend ids that
// can run it (preference order; first is the default). Engine selection is a
// separate concern from OS choice — the footer dropdown picks it — so the tile
// shows only the OS, no per-engine subtitle.
export interface GalleryEntry {
  profile: Profile;
  engines: string[];
}

export type GalleryViewHandle = MountedView<GalleryViewControls>;

interface GalleryViewControls {
  root: Window;
  selected: Signal<GalleryEntry | null>;
  query: Signal<string>;
  /** "" = automatic (each OS on its default engine); else a backend id that
   *  filters the grid to OSes it can run and launches them on it. */
  engine: Signal<string>;
}

export interface GalleryViewOpts {
  entries: GalleryEntry[];
  /** Footer dropdown choices: `{ value: "" | backendId, label }`, "" first. */
  engineOptions: { value: string; label: string }[];
  onCancel: () => unknown;
  onOk: () => unknown;
  onConfirm: (entry: GalleryEntry) => unknown;
}

function bareIcon(cls: string): string {
  return cls.replace(/^px-/, "");
}

function galleryView(window: Window, opts: GalleryViewOpts): GalleryViewControls {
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
  const countText = computed(() => `${String(count.get())} system${count.get() === 1 ? "" : "s"}`);

  const searchField = new SearchField({ placeholder: "Search systems…" })
    .bindValue(query)
    .onInput((value) => {
      query.set(value);
    })
    .grow();
  const countLabel = new Text().opacity(0.6).size(13).flexNone().nowrap().bindText(countText);
  // Standard yore-toolbar band — gap/padding/border/tint come from the widget.
  const head = new Toolbar();
  head.children([searchField, countLabel]);

  const grid = each<GalleryEntry>(filtered, (entry) => {
    const isSelected = computed(() => selected.get() === entry);
    const tile = new Button()
      .look("ghost")
      .flexCol()
      .items("center")
      .gap(5)
      .padX(8)
      .padY(10)
      .border(fg(0.15))
      .rounded(3)
      .background(bgButton())
      .cursor("pointer")
      .align("center")
      .hover(new Style().background(accent(0.14)).border(accent(0.5)))
      .bindSelected(isSelected)
      .selectedStyle(new Style().background(accent(0.85)).foreground(bgWindow()).border(accent(1)))
      .onClick(() => {
        selected.set(entry);
      });
    tile.onDoubleClick(() => {
      selected.set(entry);
      return opts.onConfirm(entry);
    });
    tile.child(new Icon(bareIcon(entry.profile.icon)).w(28).h(28));
    // One line, the OS name — no engine subtitle (that's the footer dropdown's
    // job now). Use pixels here: a numeric lineHeight is a font-size multiplier.
    tile.child(new Text(entry.profile.name).style("inline").weight(700).lineHeight("18px"));
    return tile;
  });
  grid.grow().minH(0).scroll().gridAutoColumns(132).gap(8).p(10).alignContent("start");

  // Engine selector (bottom-left): picks which emulator runs the launched OS,
  // and filters the grid to what that engine can boot. Automatic = every OS on
  // its default engine.
  const engineSelect = new Select(opts.engineOptions).value("").onChange((v) => {
    engine.set(v);
  });
  const engineLabel = new Text().text("Engine").opacity(0.6).size(13).flexNone().nowrap();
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
    .bindEnabled(computed(() => selected.get() !== null))
    .onClick(() => {
      const s = selected.get();
      if (s) return opts.onOk();
      return;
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

  // A disk from somebody else is the user's own choice: what it gets is said
  // before the machine is made. (Where the computer runs the machines itself, they
  // reach no more than the folders shared with them.)
  const note = machineHost()
    ? []
    : [
        new Text(
          "A machine on the network can read and change the files in your home folder. So can the programs on a disk you put in it.",
        )
          .size(13)
          .lineHeight(1.3)
          .opacity(0.7)
          .flexNone()
          .padX(10)
          .padY(6)
          .borderTop(fg(0.15)),
      ];

  const root = window;
  root
    .fill()
    .minH(0)
    .children([head, grid, ...note, foot]);

  return { root, selected, query, engine };
}

export function buildGalleryView(window: Window, opts: GalleryViewOpts): GalleryViewHandle {
  return mountView(window, () => galleryView(window, opts));
}
