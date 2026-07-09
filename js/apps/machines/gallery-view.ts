// gallery-view.ts — the "New Virtual Machine" sheet: a searchable OS tile
// grid + Cancel/OK footer. Pure toolkit UI; dom-host.js mounts this as a
// sheet attached to the manager window (mountWindow's `sheet` option isn't
// modeled by gui-app.ts's toolkitApp/mountToolkitInstanceWindow, so
// dom-host.js drives `windowChrome` + `mountWindow` directly — see its
// `openGallery`).

import {
  Window,
  Box,
  Span,
  Icon,
  Button,
  Input,
  Label,
  signal,
  computed,
  accent,
  fg,
  bgButton,
  each,
  type Signal,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import type { Profile } from "./view.ts";

export interface GalleryEntry {
  backendId: string;
  profile: Profile;
}

export interface GalleryViewHandle {
  root: Window;
  selected: Signal<GalleryEntry | null>;
  query: Signal<string>;
}

export interface GalleryViewOpts {
  entries: GalleryEntry[];
  onCancel: () => void;
  onOk: () => void;
  onConfirm: (entry: GalleryEntry) => void;
}

function bareIcon(cls: string): string {
  return cls.replace(/^px-/, "");
}

export function buildGalleryView(chrome: WindowChrome, opts: GalleryViewOpts): GalleryViewHandle {
  const query = signal("");
  const selected = signal<GalleryEntry | null>(null);

  const filtered = computed(() => {
    const q = query.get().trim().toLowerCase();
    if (!q) return opts.entries;
    return opts.entries.filter((e) =>
      `${e.profile.name} ${e.profile.description}`.toLowerCase().includes(q),
    );
  });
  const count = computed(() => filtered.get().length);
  const countText = computed(() => `${count.get()} system${count.get() === 1 ? "" : "s"}`);

  const searchInput = new Input()
    .flex("1 1 auto")
    // The classic was a bare `<input type="search">` painting base.css's
    // generic control face (14px, 4px 6px padding) — Input()'s own default
    // (16px, 26px tall, 8px inline padding) is a different, taller face
    // for apps that want the bigger toolkit look; restate the base.css
    // values here for byte-identical sizing.
    .size(14)
    .padX(6)
    .padY(4)
    .h("auto")
    .placeholder("Search systems…")
    .attr("autocomplete", "off")
    .attr("spellcheck", "false")
    .attr("aria-label", "Search systems…")
    .onInput((v) => query.set(v));
  const countLabel = new Label()
    .opacity(0.6)
    .size("0.85em")
    .flexNone()
    .nowrap()
    .bindText(countText);
  const head = new Box().flexRow().gap(8).padX(10).padY(8).borderBottom(fg(0.15));
  head.children([searchInput, countLabel]);

  const grid = each<GalleryEntry>(filtered, (entry) => {
    const isSelected = computed(() => selected.get() === entry);
    const tile = new Box()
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
      .selected(isSelected, (s) => s.bg(accent(0.85)).border(accent(1)).color("#fff"))
      .onClick(() => selected.set(entry));
    tile.on("dblclick", () => {
      selected.set(entry);
      opts.onConfirm(entry);
    });
    tile.child(new Icon(bareIcon(entry.profile.icon)).w(28).h(28));
    // lineHeight("18px"): the classic tile was a real <button> (Chromium's
    // form-control UA line-height computes to a fixed 18px there,
    // independent of each descendant's own font-size — proven by the .78em
    // desc line still measuring 18px, not a shrunk "normal" ratio); a plain
    // div doesn't inherit that, so it's restated explicitly to match the
    // rendered tile height byte-for-byte.
    tile.child(new Span(entry.profile.name).weight(700).lineHeight("18px"));
    const desc = new Span(entry.profile.description)
      .size("0.78em")
      .opacity(0.6)
      .ellipsis()
      .lineHeight("18px");
    desc.bindStyle(
      "color",
      computed(() => (isSelected.get() ? "#fff" : "")),
    );
    desc.bindStyle(
      "opacity",
      computed(() => (isSelected.get() ? "0.8" : "0.6")),
    );
    tile.child(desc);
    return tile;
  });
  grid
    .flex("1 1 auto")
    .minH(0)
    .scroll()
    .gridCols("repeat(auto-fill, minmax(132px, 1fr))")
    .gap(8)
    .p(10)
    .alignContent("start");

  const cancelBtn = new Button("Cancel").minW(76).padX(14).padY(3).onClick(opts.onCancel);
  const okBtn = new Button("OK")
    .minW(76)
    .padX(14)
    .padY(3)
    .bindDisabled(computed(() => !selected.get()))
    .onClick(() => {
      const s = selected.get();
      if (s) opts.onOk();
    });
  const foot = new Box().flexRow().justify("end").gap(8).padX(10).padY(8).borderTop(fg(0.15));
  foot.children([cancelBtn, okBtn]);

  const root = new Window(chrome).fill().minH(0);
  root.children([head, grid, foot]);

  return { root, selected, query };
}
