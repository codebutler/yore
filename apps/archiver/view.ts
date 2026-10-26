// Archiver's window — a one-row toolbar (the shared path bar over the
// archive's folders, plus Extract and View), the entry table, status bar,
// and the preview overlay — built on the retained sdk/gui toolkit. All state comes
// from store.ts; this file only builds widgets and wires clicks/signals.

import {
  Box,
  Toolbar,
  DataTable,
  StatusBar,
  Icon,
  Image,
  AudioPlayer,
  MediaControls,
  VideoPlayer,
  PdfPages,
  foregroundColor as fg,
  buttonColor as bgButton,
  inputColor as bgInput,
  windowColor as bgWindow,
  percent,
  Style,
  Text,
  Button,
} from "../../sdk/gui/toolkit.ts";
import { computed } from "../../sdk/std/signal.ts";
import { bindWidget } from "../../sdk/gui/reactive.ts";
import { saveMediaSource } from "../../sdk/system/media-save.ts";
import type { Widget, Window } from "../../sdk/gui/toolkit.ts";
import { mountView } from "../../sdk/gui/view.ts";
import { PathBar, type PathBarFolders } from "../../sdk/system/files/path-bar.ts";
import type { ArchiverStore, ArcRow } from "./store.ts";
import { formatSize, entryVisual, formatDate } from "./tree.ts";

export interface ArchiverViewHandle {
  root: Window;
  dispose(): void;
}

function toolButton(icon: string, label: string, onClick: () => void): Button {
  return new Button().look("tool").icon(icon).tooltip(label).ariaLabel(label).onClick(onClick);
}

// In-archive folders as the path bar's slash paths ("/docs/img").
function archivePath(crumbs: readonly string[]): string {
  return "/" + crumbs.join("/");
}
function archiveCrumbs(path: string): string[] {
  return path.split("/").filter(Boolean);
}

export function buildArchiverView(window: Window, store: ArchiverStore): ArchiverViewHandle {
  return mountView(window, () => archiverView(window, store));
}

function archiverView(window: Window, store: ArchiverStore): { root: Window } {
  // ── Toolbar ──────────────────────────────────────────────────────
  // One row, like Filer's: the shared path bar (Back/Forward/Up and the
  // in-archive breadcrumb) and the archive's own tools. Opening another
  // archive is the titlebar menu's Open….
  const folders: PathBarFolders = {
    isFolder: async (path) => store.isFolder(archiveCrumbs(path)),
    list: async (path) => {
      const at = archiveCrumbs(path);
      return store
        .folderNames(at)
        .map((name) => ({ path: archivePath([...at, name]), label: name }));
    },
  };
  // Rebuilt when the folder or the history changes (Filer does the same):
  // its nav buttons read their enabled state as it is built.
  const pathBar = bindWidget(
    () =>
      new PathBar({
        path: archivePath(store.crumbs.get()),
        variant: "toolbar",
        folders,
        rootLabel: store.archiveName.get() || "/",
        onNavigate: (path) => store.navigate(archiveCrumbs(path)),
        goBack: () => store.goBack(),
        goForward: () => store.goForward(),
        goUp: () => store.goUp(),
        canGoBack: () => store.canGoBack.get(),
        canGoForward: () => store.canGoForward.get(),
        canGoUp: () => store.canGoUp.get(),
      }),
  )
    .grow()
    .minW(0);

  const extractBtn = toolButton("download", "Extract", () => void store.doExtract());
  const viewBtn = toolButton("eye", "View", () => {
    const sel = store.selected.get();
    if (sel && sel.kind === "file") void store.openView(sel.entry);
  });
  extractBtn.bindEnabled(computed(() => store.canExtract.get()));
  viewBtn.bindEnabled(computed(() => store.canView.get()));

  const toolbar = new Toolbar().items("stretch").child(pathBar).child(extractBtn).child(viewBtn);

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

  const rowId = (r: ArcRow): string => `${r.kind}:${r.name}`;
  const rowsById = new Map<string, ArcRow>();
  // Rebuilt when the listing, the selection or a decoded icon changes (the
  // Name cell's glyph upgrades from a type glyph to the classic-Mac icon).
  const tableRows = computed(() => {
    const sel = store.selected.get();
    store.iconVersion.get();
    rowsById.clear();
    return store.rows.get().map((r) => {
      rowsById.set(rowId(r), r);
      const type =
        r.kind === "folder" ? "Folder" : r.kind === "up" ? "" : entryVisual(r.entry).type;
      return {
        id: rowId(r),
        cells: [
          new Box()
            .inlineFlex()
            .items("center")
            .gap(6)
            .child(rowIcon(r))
            .child(new Text(r.name).style("inline")),
          r.kind === "up" ? "" : formatSize(r.size || 0),
          type,
          r.kind === "file" ? formatDate(r.mtime) : "",
        ],
        sortKeys: [
          r.name,
          r.kind === "up" ? -1 : r.size || 0,
          type,
          r.kind === "file" ? r.mtime || 0 : 0,
        ],
        selected: !!sel && r.kind === sel.kind && r.name === sel.name,
      };
    });
  });

  const table = new DataTable()
    .persist("archiver.list")
    .columns([
      { id: "name", header: "Name", sortable: true, width: 300 },
      { id: "size", header: "Size", sortable: true, width: 90, align: "right" },
      { id: "type", header: "Type", sortable: true, width: 110 },
      { id: "modified", header: "Modified", sortable: true, width: 140 },
    ])
    .bindData(tableRows)
    .rowSelection()
    .onRowClick(({ id }) => {
      const r = rowsById.get(id);
      if (!r || r.kind === "up") return;
      store.selectRow(r);
    })
    .onRowDblClick((id) => {
      const r = rowsById.get(id);
      if (!r) return;
      if (r.kind === "up") store.goUp();
      else if (r.kind === "folder") store.navigate([...store.crumbs.get(), r.name]);
      else void store.openView(r.entry);
    });

  const emptyState = new Box()
    .flexCol()
    .items("center")
    .justify("center")
    .gap(6)
    .grow()
    .foreground(fg(0.6))
    .align("center")
    .p(24)
    .child(new Icon("archive").w(48).h(48).opacity(0.5))
    // A window always has an archive: this shows only while it opens.
    .child(new Text().text("Opening archive…"));
  emptyState.bindVisible(computed(() => !store.archiveOpen.get()));
  table.bindVisible(store.archiveOpen);

  const listArea = new Box().grow().minH(0).relative().child(table).child(emptyState);

  // ── Status bar ───────────────────────────────────────────────────
  const status = new StatusBar().selectable();
  status.child(new Text().bindText(store.statusText));

  // ── Preview overlay ──────────────────────────────────────────────
  const previewName = new Text().weight(700).ellipsis().grow();
  previewName.bindText(computed(() => store.preview.get().name));
  const closeBtn = new Button()
    .look("ghost")
    .inlineFlex()
    .items("center")
    .gap(4)
    .flexNone()
    .padX(8)
    .padY(2)
    .rounded(4)
    .border(fg(0.25))
    .background(bgButton())
    .foreground(fg(0.9))
    .hover(new Style().background(fg(0.08)))
    .child(new Icon("external-link").w(14).h(14))
    .child(new Text("Close").style("inline"))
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
    .background(bgInput())
    .child(previewName)
    .child(closeBtn);

  // Each kind of preview is built when it is first shown and dropped when
  // another kind takes over, so the window holds no player, PDF view or
  // image it is not showing. (A renderer without a video or web surface —
  // the native desktop today — then refuses only that preview, not Archiver.)
  const previewKind = computed(() => store.preview.get().kind);
  const urlFor = (kind: string) =>
    computed(() => {
      const p = store.preview.get();
      return p.kind === kind ? p.url : null;
    });
  function buildPreview(kind: string): Widget {
    if (kind === "image") return new Image().bindSource(urlFor("image"));
    if (kind === "audio") {
      const audio = new AudioPlayer().h(0).bindSource(urlFor("audio"));
      return new Box()
        .flexCol()
        .w(percent(100))
        .child(audio)
        .child(
          new MediaControls(audio).onDownload(() =>
            saveMediaSource(audio, store.preview.get().name || "audio"),
          ),
        );
    }
    if (kind === "video") {
      const video = new VideoPlayer().minH(120).bindSource(urlFor("video"));
      return new Box()
        .flexCol()
        .w(percent(100))
        .child(video)
        .child(
          new MediaControls(video).onDownload(() =>
            saveMediaSource(video, store.preview.get().name || "video"),
          ),
        );
    }
    if (kind === "pdf") {
      const pages = new PdfPages().fill().fit("width");
      const url = store.preview.get().url;
      if (url)
        void fetch(url)
          .then((response) => response.arrayBuffer())
          .then((bytes) => {
            if (pages.lifecycle !== "disposed") pages.open(new Uint8Array(bytes));
          })
          .catch((error: unknown) => console.error("[archiver] PDF preview failed:", error));
      return pages;
    }
    if (kind === "text")
      return new Text()
        .style("codeBlock")
        .w(percent(100))
        .preWrap()
        .wordBreak("break-word")
        .size(15)
        .foreground(fg(0.92))
        .bindText(computed(() => store.preview.get().text));
    if (kind === "unsupported")
      return new Box()
        .flexCol()
        .items("center")
        .foreground(fg(0.6))
        .align("center")
        .child(new Text().text("No preview for this file type."))
        .child(
          new Text()
            .size(12)
            .opacity(0.8)
            .bindText(
              computed(() => `${formatSize(store.preview.get().size)} — use Extract to save it.`),
            ),
        );
    return new Box();
  }

  const previewBody = new Box()
    .grow()
    .minH(0)
    .scrollY()
    .flexCol()
    .items("center")
    .justify("center")
    .p(10)
    .child(
      bindWidget(() => buildPreview(previewKind.get()))
        .flexCol()
        .items("center")
        .w(percent(100)),
    );

  const preview = new Box()
    .absolute()
    .inset(0)
    .z(5)
    .flexCol()
    .background(bgWindow())
    .child(previewBar)
    .child(previewBody);
  preview.bindVisible(computed(() => store.preview.get().kind !== "none"));

  const root = window;
  root.fill().minH(0).relative().child(toolbar).child(listArea).child(status).child(preview);

  return { root };
}
