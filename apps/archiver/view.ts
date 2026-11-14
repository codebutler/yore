import { promiseFrom } from "../../sdk/std/promise.ts";
// Archiver's window — the window's toolbar slot (the shared path bar over the
// archive's folders, Filer's view switch, Extract and View), the entries in
// Filer's icon, list or column view, status bar,
// and the preview overlay — built on the retained sdk/gui toolkit. All state comes
// from store.ts; this file only builds widgets and wires clicks/signals.

import {
  Box,
  Command,
  ToolbarItem,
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
  ColumnBrowser,
  IconGrid,
  Segmented,
  type ColumnBrowserItem,
  type IconSpec,
} from "../../sdk/gui/toolkit.ts";
import { computed, effect, untrack } from "../../sdk/std/signal.ts";
import { bindWidget } from "../../sdk/gui/reactive.ts";
import { saveMediaSource } from "../../sdk/system/media-save.ts";
import type { Widget, Window } from "../../sdk/gui/toolkit.ts";
import { mountView } from "../../sdk/gui/view.ts";
import { mountedEnvironmentOf } from "../../sdk/gui/environment.ts";
import { PathBar, type PathBarFolders } from "../../sdk/system/files/path-bar.ts";
import {
  rowKey,
  rowPath,
  type IconSpec as StoreIconSpec,
  type ArchiverStore,
  type ArchiverViewMode,
  type ArcRow,
} from "./store.ts";
import { formatSize, entryVisual, formatDate } from "./tree.ts";

// Promise rejection handlers forward the logger's opaque completion; keep
// runtime console member lookup, receiver and promise adoption unchanged.
declare const console: Omit<typeof globalThis.console, "error"> & {
  error(...args: unknown[]): unknown;
};

export interface ArchiverViewHandle {
  root: Window;
  dispose(): void;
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
  // ── Commands and the toolbar slot ────────────────────────────────
  // One row, like Filer's: the shared path bar (Back/Forward/Up and the
  // in-archive breadcrumb), the view switch, and the archive's own tools.
  // Opening another archive is the document command Open… (doc.open).
  const folders: PathBarFolders = {
    isFolder: (path) => promiseFrom(() => store.isFolder(archiveCrumbs(path))),
    list: (path) => {
      return promiseFrom(() => {
        const at = archiveCrumbs(path);
        return store
          .folderNames(at)
          .map((name) => ({ path: archivePath([...at, name]), label: name }));
      });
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
        onNavigate: (path) => {
          store.navigate(archiveCrumbs(path));
        },
        goBack: () => {
          store.goBack();
        },
        goForward: () => {
          store.goForward();
        },
        goUp: () => {
          store.goUp();
        },
        canGoBack: () => store.canGoBack.get(),
        canGoForward: () => store.canGoForward.get(),
        canGoUp: () => store.canGoUp.get(),
      }),
  )
    .grow()
    .minW(0);

  const commands = [
    new Command("archiver.extract", "Extract")
      .icon("download")
      .group("Archive")
      .bindEnabled(store.canExtract)
      .onRun(() => ownOperation(() => store.doExtract())),
    new Command("archiver.view", "View")
      .icon("eye")
      .group("Archive")
      .bindEnabled(store.canView)
      .onRun(() => {
        const sel = store.selected.get();
        if (sel && sel.kind === "file") return ownOperation(() => store.openView(sel.entry));
      }),
    new Command("archiver.back", "Back")
      .icon("arrow-left")
      .group("Navigate")
      .bindEnabled(store.canGoBack)
      .onRun(() => {
        store.goBack();
      }),
    new Command("archiver.forward", "Forward")
      .icon("arrow-right")
      .group("Navigate")
      .bindEnabled(store.canGoForward)
      .onRun(() => {
        store.goForward();
      }),
    new Command("archiver.up", "Up")
      .icon("arrow-up")
      .group("Navigate")
      .bindEnabled(store.canGoUp)
      .onRun(() => {
        store.goUp();
      }),
  ];
  for (const command of commands) window.addCommand(command);
  // No title list: Archiver has no commands beyond its toolbar's and the
  // document's.
  window.titleCommands([]);

  // ── Entries: Filer's three views ─────────────────────────────────
  // The glyph for a row. Files resolve through the store, which serves the
  // entry's real classic-Mac icon (a { fileImg } raster decoded from its
  // resource fork) once ready, else a type glyph.
  function rowSpec(r: ArcRow): StoreIconSpec {
    return r.kind === "folder" ? "folder" : store.iconSpecFor(r.entry);
  }
  // The same glyph as a file tile's picture.
  function tileSpec(r: ArcRow): IconSpec {
    const spec = rowSpec(r);
    return typeof spec === "string" ? `px-${spec}` : spec;
  }
  function rowIcon(r: ArcRow, px = 16): Icon | Image {
    const spec = rowSpec(r);
    return typeof spec === "string"
      ? new Icon(spec).w(px).h(px)
      : new Image(spec.fileImg, "").w(px).h(px).inlineFlex();
  }

  // Every row any view has shown, by id (`rowKey`: its path in the archive).
  const known = new Map<string, ArcRow>();
  function remember(rows: readonly ArcRow[]): void {
    for (const r of rows) known.set(rowKey(r), r);
  }
  const selectedKey = computed(() => {
    const sel = store.selected.get();
    return sel ? rowKey(sel) : null;
  });
  // Double-click or Enter: into a folder, or a quick look at a file.
  function ownOperation<T>(run: () => Promise<T>): Promise<T> {
    // Capture the window before store callbacks can replace or dispose the
    // view; several notification ports discard their returned completion.
    const owner = mountedEnvironmentOf(window);
    const completion = run();
    if (owner) owner.retirement.own(completion);
    else
      void completion.then(undefined, (error: unknown) => {
        try {
          console.error("[archiver] operation failed:", error);
        } catch {
          /* diagnostic sink */
        }
      });
    return completion;
  }
  function activate(r: ArcRow): void {
    if (r.kind === "folder") store.navigate(r.path);
    else void ownOperation(() => store.openView(r.entry));
  }

  const viewToggle = new Segmented<ArchiverViewMode>(
    [
      { value: "list", icon: "bulletlist", label: "List view" },
      { value: "icons", icon: "grid-2x2", label: "Icon view" },
      { value: "columns", icon: "view-columns", label: "Column view" },
    ],
    { variant: "icons" },
  )
    .bindValue(store.viewMode)
    .onChange((value) => {
      store.setViewMode(value);
    });

  // The path bar and the view switch are toolbar items; the path bar fills
  // the row, as the old toolbar's did.
  window.addToolbarItem(new ToolbarItem("archiver.path", "Path").icon("folder").content(pathBar));
  window.addToolbarItem(
    new ToolbarItem("archiver.mode", "View As").icon("grid-2x2").content(viewToggle),
  );
  window.toolbar(["archiver.path", "archiver.mode", "archiver.extract", "archiver.view"], {
    id: "main",
  });

  function listBody(): Widget {
    // Rebuilt when the listing, the selection or a decoded icon changes (the
    // Name cell's glyph upgrades from a type glyph to the classic-Mac icon).
    const tableRows = computed(() => {
      const sel = selectedKey.get();
      store.iconVersion.get();
      const rows = store.rows.get();
      remember(rows);
      return rows.map((r) => {
        const type = r.kind === "folder" ? "Folder" : entryVisual(r.entry).type;
        return {
          id: rowKey(r),
          cells: [
            new Box()
              .inlineFlex()
              .items("center")
              .gap(6)
              .child(rowIcon(r))
              .child(new Text(r.name).style("inline")),
            formatSize(r.size || 0),
            type,
            r.kind === "file" ? formatDate(r.mtime) : "",
          ],
          sortKeys: [r.name, r.size || 0, type, r.kind === "file" ? r.mtime || 0 : 0],
          selected: rowKey(r) === sel,
        };
      });
    });
    return new DataTable()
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
        const r = known.get(id);
        if (r) store.selectRow(r);
      })
      .onRowDblClick((id) => {
        const r = known.get(id);
        if (r) activate(r);
      });
  }

  // The icon and column views hand their arrow keys to the window (below).
  let keyTarget: IconGrid | ColumnBrowser | null = null;

  function iconBody(): Widget {
    // A fresh grid per listing (Filer's icon view does the same); a decoded
    // icon swaps into its tile in place.
    return bindWidget(() => {
      const rows = store.rows.get();
      return untrack(() => {
        remember(rows);
        const grid = new IconGrid();
        keyTarget = grid;
        const tiles = rows.map((r) => {
          const tile = grid.fileTile({ id: rowKey(r), title: r.name }, tileSpec(r));
          return { r, tile };
        });
        grid
          .onOpen((id) => {
            const r = known.get(id);
            if (r) activate(r);
          })
          .onSelectionChange((ids) => {
            store.selectRow(known.get(ids[0] ?? "") ?? null);
          });
        grid.own(
          effect(() => {
            const key = selectedKey.get();
            grid.value(key ? [key] : []);
          }),
        );
        grid.own(
          effect(() => {
            store.iconVersion.get();
            untrack(() => {
              for (const { r, tile } of tiles) if (r.kind === "file") tile.spec(tileSpec(r));
            });
          }),
        );
        return grid;
      });
    })
      .flexCol()
      .grow()
      .minH(0);
  }

  function columnBody(): Widget {
    const browser = new ColumnBrowser();
    keyTarget = browser;
    const itemsFor = new WeakMap<ArcRow[], ColumnBrowserItem[]>();
    function items(rows: ArcRow[]): ColumnBrowserItem[] {
      let list = itemsFor.get(rows);
      if (!list) {
        remember(rows);
        list = rows.map((r) => ({
          id: rowKey(r),
          label: r.name,
          branch: r.kind === "folder",
        }));
        itemsFor.set(rows, list);
      }
      return list;
    }
    const folderKey = (at: readonly string[]) => `folder:${at.join("/")}`;
    // The stack: the current folder, every folder between it and the
    // selection, and a selected folder's own contents.
    browser.own(
      effect(() => {
        const cwd = store.crumbs.get();
        const sel = store.selected.get();
        store.rows.get();
        untrack(() => {
          const chain = [cwd];
          const path = sel ? rowPath(sel) : [];
          const below = path.length > cwd.length && cwd.every((segment, i) => path[i] === segment);
          if (below && sel) {
            const end = sel.kind === "folder" ? path.length : path.length - 1;
            for (let n = cwd.length + 1; n <= end; n++) chain.push(path.slice(0, n));
          }
          browser
            .columns(
              chain.map((at) => ({
                id: folderKey(at),
                label: at.length ? at[at.length - 1] : store.archiveName.get(),
                items: items(store.rowsAt(at)),
              })),
            )
            .selectedItems(sel ? [rowKey(sel)] : [])
            .focusedItem(sel ? rowKey(sel) : null);
        });
      }),
    );
    browser
      .onRowNeeded(({ item, row }) => {
        const r = known.get(item.id);
        if (!r) return;
        row
          .leading(rowIcon(r, 18).flexNone())
          .child(new Text(r.name).style("inline").grow().minW(0).nowrap().ellipsis());
      })
      .onItemPress(({ id, clickCount }) => {
        const r = known.get(id);
        if (!r) return;
        if (clickCount > 1) activate(r);
        else store.selectRow(r);
      })
      // A column's empty space backs the selection out to that column's folder.
      .onColumnPress((id) => {
        const r = known.get(id);
        store.selectRow(r && id !== folderKey(store.crumbs.get()) ? r : null);
      })
      .onFocusRequest((id) => {
        store.selectRow(known.get(id) ?? null);
      });
    return browser;
  }

  const entriesBody = bindWidget(() => {
    const mode = store.viewMode.get();
    return untrack(() => {
      keyTarget = null;
      if (mode === "list") return listBody();
      if (mode === "columns") return columnBody();
      return iconBody();
    });
  })
    .flexCol()
    .grow()
    .minH(0);

  // Keys the window hears with nothing else taking them: Enter opens the
  // selection; arrows move through the icon or column view (the list view's
  // table takes its own).
  window.onKey((key) => {
    if (key.inText) return;
    const sel = store.selected.get();
    if (key.key === "Enter" && !key.meta && !key.ctrl && !key.alt && !key.shift && sel) {
      activate(sel);
      key.consume();
      return;
    }
    const used = keyTarget?.handleKey({
      key: key.key,
      metaKey: key.meta,
      ctrlKey: key.ctrl,
      altKey: key.alt,
      shiftKey: key.shift,
    });
    if (used) key.consume();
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
  entriesBody.bindVisible(store.archiveOpen);

  const listArea = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .relative()
    .child(entriesBody)
    .child(emptyState);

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
    .onClick(() => {
      store.closePreview();
    });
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
        void ownOperation(() =>
          fetch(url)
            .then((response) => response.arrayBuffer())
            .then((bytes) => {
              if (pages.lifecycle !== "disposed") pages.open(new Uint8Array(bytes));
            })
            .catch((error: unknown) => console.error("[archiver] PDF preview failed:", error)),
        );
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
  root.fill().minH(0).relative().child(listArea).child(status).child(preview);

  return { root };
}
