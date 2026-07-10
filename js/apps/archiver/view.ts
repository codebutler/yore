// Archiver's chrome — toolbar, in-archive path bar, entry table, status bar,
// and the preview overlay — built on the sdk/gui toolkit. All state comes
// from store.ts; this file only builds widgets and wires clicks/signals.

import {
  Window,
  Box,
  Label,
  Span,
  GhostButton,
  Toolbar,
  ToolbarSeparator,
  DataTable,
  StatusBar,
  Icon,
  Img,
  AudioPlayer,
  VideoPlayer,
  ContentFrame,
  CodeBlock,
  each,
  effect,
  computed,
  accent,
  fg,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import type { ArchiverStore, ArcRow } from "./store.ts";
import { formatSize, typeLabel, formatDate } from "./store.ts";

export interface ArchiverViewHandle {
  root: Window;
}

function toolButton(icon: string, label: string, onClick: () => void): GhostButton {
  return new GhostButton()
    .flexCol()
    .items("center")
    .justify("center")
    .gap(3)
    .minW(56)
    .padX(8)
    .padY(5)
    .rounded(4)
    .border("transparent")
    .color(fg(0.9))
    .cursor("pointer")
    .hover((b) => b.border(fg(0.2)).bg(fg(0.06)))
    .active((b) => b.bg(accent(0.18)).border(accent(0.4)))
    .tooltip(label)
    .attr("aria-label", label)
    .child(new Icon(icon).w(22).h(22))
    .child(new Label().text(label).size(12))
    .onClick(onClick);
}

function crumbButton(label: string, icon: string | null, onClick: () => void): GhostButton {
  const b = new GhostButton()
    .inlineFlex()
    .items("center")
    .gap(4)
    .padX(6)
    .padY(1)
    .rounded(4)
    .border("transparent")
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
  // ── Toolbar ──────────────────────────────────────────────────────
  const openBtn = toolButton("folder", "Open", () => void store.openViaPicker());
  const extractBtn = toolButton("download", "Extract", () => void store.doExtract());
  const viewBtn = toolButton("eye", "View", () => {
    const sel = store.selected.get();
    if (sel && sel.kind === "file") void store.openView(sel.entry);
  });
  const sep = new ToolbarSeparator();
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
      .bg("var(--bg-input)"),
  );

  // ── Entry table ──────────────────────────────────────────────────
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
          new Box()
            .inlineFlex()
            .items("center")
            .gap(6)
            .child(
              new Icon(r.kind === "up" ? "arrow-up" : r.kind === "folder" ? "folder" : "file")
                .w(16)
                .h(16),
            )
            .child(new Span(r.name)),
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
          r.kind === "folder" ? "Folder" : r.kind === "up" ? "" : typeLabel(r.name),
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
  // do) — re-assert the `.is-selected` class whenever it moves.
  effect(() => {
    store.selected.get();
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
  const status = new StatusBar().cls("cb-selectable");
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
    .bg("var(--bg-button)")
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
    .bg("var(--bg-input)")
    .child(previewName)
    .child(closeBtn);

  const img = new Img();
  img.bindVisible(computed(() => store.preview.get().kind === "image"));
  effect(() => {
    const p = store.preview.get();
    img.src(p.kind === "image" ? p.url : null);
  });

  const audio = new AudioPlayer();
  audio.bindVisible(computed(() => store.preview.get().kind === "audio"));
  effect(() => {
    const p = store.preview.get();
    audio.src(p.kind === "audio" ? p.url : null);
  });

  const video = new VideoPlayer();
  video.bindVisible(computed(() => store.preview.get().kind === "video"));
  effect(() => {
    const p = store.preview.get();
    video.src(p.kind === "video" ? p.url : null);
  });

  const frame = new ContentFrame().fill().noBorder();
  frame.bindVisible(computed(() => store.preview.get().kind === "pdf"));
  effect(() => {
    const p = store.preview.get();
    if (p.kind === "pdf" && p.url) frame.src(p.url);
  });

  const textPre = new CodeBlock()
    .w("100%")
    .preWrap()
    .wordBreak("break-word")
    // Load-bearing, not a re-declared inherited default: the UA styles <pre>
    // as `font-family: monospace`, which beats inheritance — VT323 must be
    // set explicitly (CodeBlock itself sets no font).
    .font('"VT323", monospace')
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
    .bg("var(--bg-window)")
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
