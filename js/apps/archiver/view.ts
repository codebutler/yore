// Archiver's chrome — toolbar, in-archive path bar, entry table, status bar,
// and the preview overlay — built on the retained sdk/gui toolkit. All state comes
// from store.ts; this file only builds widgets and wires clicks/signals.

import {
  RLabeledToolButton as LabeledToolButton,
  RWindow as Window,
  RBox as Box,
  RLabel as Label,
  RSpan as Span,
  RGhostButton as GhostButton,
  RToolbar as Toolbar,
  RDataTable as DataTable,
  RStatusBar as StatusBar,
  RIcon as Icon,
  RImage as Image,
  RAudioPlayer as AudioPlayer,
  RVideoPlayer as VideoPlayer,
  RWebView as WebView,
  RCodeBlock as CodeBlock,
  retainedEach as each,
  rForeground as fg,
  rButton as bgButton,
  rInput as bgInput,
  rWindow as bgWindow,
  percent,
  rTransparent as transparent,
} from "../../../sdk/gui/toolkit.ts";
import { computed, effect } from "../../../sdk/gui/reactive.ts";
import type { WindowChrome } from "../../../sdk/gui/window-chrome.ts";
import { mountView } from "../../../sdk/gui/view.ts";
import type { ArchiverStore, ArcRow } from "./store.ts";
import { formatSize, entryVisual, formatDate } from "./tree.ts";

export interface ArchiverViewHandle {
  root: Window;
  dispose(): void;
}

function toolButton(icon: string, label: string, onClick: () => void): LabeledToolButton {
  return new LabeledToolButton(icon, label).onClick(onClick);
}

function crumbButton(label: string, icon: string | null, onClick: () => void): GhostButton {
  const b = new GhostButton()
    .inlineFlex()
    .items("center")
    .gap(4)
    .padX(6)
    .padY(1)
    .lineHeight(18 / 14)
    .rounded(4)
    .border(transparent())
    .color(fg(0.9))
    .minW(0)
    .cursor("pointer")
    .hover((w) => w.bg(fg(0.08)))
    .onClick(onClick);
  if (icon) b.child(new Icon(icon).w(14).h(14));
  b.child(new Span(label));
  return b;
}

export function buildArchiverView(chrome: WindowChrome, store: ArchiverStore): ArchiverViewHandle {
  return mountView(chrome, () => archiverView(chrome, store));
}

function archiverView(chrome: WindowChrome, store: ArchiverStore): { root: Window } {
  // ── Toolbar ──────────────────────────────────────────────────────
  const openBtn = toolButton("folder", "Open", () => void store.openViaPicker());
  const extractBtn = toolButton("download", "Extract", () => void store.doExtract());
  const viewBtn = toolButton("eye", "View", () => {
    const sel = store.selected.get();
    if (sel && sel.kind === "file") void store.openView(sel.entry);
  });
  const sep = new Box().w(1).h(32).bg(fg(0.18)).flexNone();
  const upBtn = toolButton("arrow-up", "Up", () => store.goUp());
  extractBtn.bindDisabled(computed(() => !store.canExtract.get()));
  viewBtn.bindDisabled(computed(() => !store.canView.get()));
  upBtn.bindDisabled(computed(() => !store.canGoUp.get()));

  const toolbar = new Toolbar()
    .child(openBtn)
    .child(extractBtn)
    .child(viewBtn)
    .child(sep)
    .child(upBtn);

  // ── Path bar (in-archive breadcrumb) ────────────────────────────────
  // Rebuilt as a whole whenever the archive/folder changes — a handful of
  // crumb widgets, not a list worth `each()`-style identity retention.
  interface Crumb {
    key: string;
    label: string;
    icon: string | null;
    onClick: () => void;
  }
  const crumbItems = computed<Crumb[]>(() => {
    if (!store.archiveOpen.get()) return [];
    const out: Crumb[] = [
      {
        key: "root",
        label: store.archiveName.get(),
        icon: "archive",
        onClick: () => store.navigate([]),
      },
    ];
    const crumbs = store.crumbs.get();
    crumbs.forEach((seg, i) => {
      out.push({
        key: `c${i}`,
        label: seg,
        // A leading chevron folded into the crumb button itself (rather than
        // a separate non-interactive separator widget between crumbs) — a
        // small simplification from the classic markup's standalone
        // `.arc-crumb-sep` span; visually equivalent, slightly larger hit
        // target per crumb.
        icon: "chevron-right",
        onClick: () => store.navigate(crumbs.slice(0, i + 1)),
      });
    });
    return out;
  });
  const pathBar = each(
    crumbItems,
    (item) => crumbButton(item.label, item.icon, item.onClick),
    new Box()
      .flexRow()
      .items("center")
      .gap(2)
      .padX(8)
      .padY(4)
      .minH(26)
      .flexNone()
      .borderTop(fg(0.15))
      .borderBottom(fg(0.15))
      .bg(bgInput()),
  );

  // ── Entry table ──────────────────────────────────────────────────
  // The Name-column glyph. Files resolve through the store, which serves the
  // entry's real classic-Mac icon (a { fileImg } raster decoded from its
  // resource fork) once ready, else a type glyph; ".."/folders are fixed.
  function rowIcon(r: ArcRow): Icon | Image {
    if (r.kind === "up") return new Icon("arrow-up").w(16).h(16);
    if (r.kind === "folder") return new Icon("folder").w(16).h(16);
    const spec = store.iconSpecFor(r.entry);
    return typeof spec === "string"
      ? new Icon(spec).w(16).h(16)
      : new Image(spec.fileImg, "").w(16).h(16).inlineFlex();
  }

  const table = new DataTable<ArcRow>()
    .persist("archiver.list")
    .columns([
      {
        id: "name",
        header: "Name",
        accessor: (r) => r.name,
        sortable: true,
        width: 300,
        cell: (r) =>
          new Box().inlineFlex().items("center").gap(6).child(rowIcon(r)).child(new Span(r.name)),
      },
      {
        id: "size",
        header: "Size",
        accessor: (r) => (r.kind === "up" ? -1 : r.size || 0),
        sortable: true,
        width: 90,
        align: "right",
        cell: (r) => (r.kind === "up" ? "" : formatSize(r.size || 0)),
      },
      {
        id: "type",
        header: "Type",
        accessor: (r) =>
          r.kind === "folder" ? "Folder" : r.kind === "up" ? "" : entryVisual(r.entry).type,
        sortable: true,
        width: 110,
      },
      {
        id: "modified",
        header: "Modified",
        accessor: (r) => (r.kind === "file" ? r.mtime || 0 : 0),
        sortable: true,
        width: 140,
        cell: (r) => (r.kind === "file" ? formatDate(r.mtime) : ""),
      },
    ])
    .bindData(store.rows)
    .rowClass((r) => {
      const sel = store.selected.get();
      return sel && r.kind === sel.kind && r.name === sel.name ? "is-selected" : null;
    })
    .onRowClick((r) => {
      if (r.kind === "up") return;
      store.selectRow(r);
    })
    .onRowDblClick((r) => {
      if (r.kind === "up") store.goUp();
      else if (r.kind === "folder") store.navigate([...store.crumbs.get(), r.name]);
      else void store.openView(r.entry);
    });
  // The row-click handler above updates `selected`, but changing selection
  // alone doesn't re-run the table's internal render (only `.data`/`.refresh`
  // do) — re-assert the `.is-selected` class whenever it moves. `iconVersion`
  // bumps as real classic-Mac icons finish decoding; refresh re-runs the cells
  // so `rowIcon` swaps the placeholder glyph for the decoded { fileImg }.
  effect(() => {
    store.selected.get();
    store.iconVersion.get();
    table.refresh();
  });

  const emptyState = new Box()
    .flexCol()
    .items("center")
    .justify("center")
    .gap(6)
    .grow()
    .color(fg(0.6))
    .align("center")
    .p(24)
    .child(new Icon("archive").w(48).h(48).opacity(0.5))
    .child(new Label().text("No archive open"))
    .child(
      new Label().size(12).opacity(0.8).text("Use Open to choose a .zip, .rar, .7z, .tar.gz…"),
    );
  emptyState.bindVisible(computed(() => !store.archiveOpen.get()));
  table.bindVisible(store.archiveOpen);

  const listArea = new Box().grow().minH(0).relative().child(table).child(emptyState);

  // ── Status bar ───────────────────────────────────────────────────
  const status = new StatusBar().selectable();
  status.child(new Label().bindText(store.statusText));

  // ── Preview overlay ──────────────────────────────────────────────
  const previewName = new Label().weight(700).ellipsis().grow();
  previewName.bindText(computed(() => store.preview.get().name));
  const closeBtn = new GhostButton()
    .inlineFlex()
    .items("center")
    .gap(4)
    .flexNone()
    .padX(8)
    .padY(2)
    .rounded(4)
    .border(fg(0.25))
    .bg(bgButton())
    .color(fg(0.9))
    .hover((b) => b.bg(fg(0.08)))
    .child(new Icon("external-link").w(14).h(14))
    .child(new Span("Close"))
    .onClick(() => store.closePreview());
  const previewBar = new Box()
    .flexRow()
    .items("center")
    .justify("between")
    .gap(8)
    .padX(8)
    .padY(5)
    .flexNone()
    .borderBottom(fg(0.15))
    .bg(bgInput())
    .child(previewName)
    .child(closeBtn);

  const img = new Image();
  img.bindVisible(computed(() => store.preview.get().kind === "image"));
  img.bindSource(
    computed(() => {
      const p = store.preview.get();
      return p.kind === "image" ? p.url : null;
    }),
  );

  const audio = new AudioPlayer();
  audio.bindVisible(computed(() => store.preview.get().kind === "audio"));
  audio.bindSource(
    computed(() => {
      const p = store.preview.get();
      return p.kind === "audio" ? p.url : null;
    }),
  );

  const video = new VideoPlayer();
  video.bindVisible(computed(() => store.preview.get().kind === "video"));
  video.bindSource(
    computed(() => {
      const p = store.preview.get();
      return p.kind === "video" ? p.url : null;
    }),
  );

  const frame = new WebView().fill().noBorder();
  frame.bindVisible(computed(() => store.preview.get().kind === "pdf"));
  frame.bindSource(
    computed(() => {
      const p = store.preview.get();
      return p.kind === "pdf" ? p.url : null;
    }),
  );

  const textPre = new CodeBlock()
    .w(percent(100))
    .preWrap()
    .wordBreak("break-word")
    .size(15)
    .color(fg(0.92));
  textPre.bindVisible(computed(() => store.preview.get().kind === "text"));
  textPre.bindText(computed(() => store.preview.get().text));

  const unsupported = new Box().flexCol().items("center").color(fg(0.6)).align("center");
  unsupported.child(new Label().text("No preview for this file type.")).child(
    new Label()
      .size(12)
      .opacity(0.8)
      .bindText(
        computed(() => `${formatSize(store.preview.get().size)} — use Extract to save it.`),
      ),
  );
  unsupported.bindVisible(computed(() => store.preview.get().kind === "unsupported"));

  const previewBody = new Box()
    .grow()
    .minH(0)
    .scrollY()
    .flexCol()
    .items("center")
    .justify("center")
    .p(10)
    .child(img)
    .child(audio)
    .child(video)
    .child(frame)
    .child(textPre)
    .child(unsupported);

  const preview = new Box()
    .absolute()
    .inset(0)
    .z(5)
    .flexCol()
    .bg(bgWindow())
    .child(previewBar)
    .child(previewBody);
  preview.bindVisible(computed(() => store.preview.get().kind !== "none"));

  const root = new Window(chrome)
    .fill()
    .minH(0)
    .relative()
    .child(toolbar)
    .child(pathBar)
    .child(listArea)
    .child(status)
    .child(preview);

  return { root };
}
