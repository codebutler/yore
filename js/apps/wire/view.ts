// view.ts — Wire's toolkit UI. The window chrome (5-tab strip) and every pane
// (Search, Hot List, Library, Transfer, Lobby) are toolkit widgets driven by
// the reactive store (store.ts). Search results, the shared-folder roots table,
// and the two transfer tables are `DataTable`s (they're genuinely tabular —
// sort/resize/persist carry over for free); the hot list, wishlist, lobby
// scrollback and member list are `each()` lists keyed on stable ids. No DOM,
// no app CSS — fluent styles + token colors only. Peer context menus anchor
// through the toolkit's value-only right-click coordinates.

import { each } from "../../../sdk/gui/each.ts";
import { computed, effect, signal } from "../../../sdk/gui/reactive.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import { RBox as Box } from "../../../sdk/gui/widgets/box.ts";
import { RButton as Button } from "../../../sdk/gui/widgets/button.ts";
import { RDataTable as DataTable } from "../../../sdk/gui/widgets/data-table.ts";
import { REmptyState as EmptyState } from "../../../sdk/gui/widgets/empty-state.ts";
import { RGhostButton as GhostButton } from "../../../sdk/gui/widgets/ghost-button.ts";
import { RInput as Input } from "../../../sdk/gui/widgets/input.ts";
import { RLabel as Label } from "../../../sdk/gui/widgets/label.ts";
import { RProgress as Progress } from "../../../sdk/gui/widgets/progress.ts";
import { RSelect as Select } from "../../../sdk/gui/widgets/select.ts";
import { RSpan as Span } from "../../../sdk/gui/widgets/span.ts";
import { RTabs as Tabs } from "../../../sdk/gui/widgets/tabs.ts";
import { RTextArea as TextArea } from "../../../sdk/gui/widgets/text-area.ts";
import {
  rAccent,
  rForeground,
  rInput,
  rRgb,
  rTransparent,
  rWindow,
} from "../../../sdk/gui/widgets/widget.ts";
import { RWindow as Window } from "../../../sdk/gui/widgets/window.ts";
import type { WindowChrome } from "../../../sdk/gui/window-chrome.ts";
import { openMenu, type MenuItem } from "../../../sdk/gui/menu.ts";
import { alertDialog, confirmDialog } from "../../dialog.ts";
import { pickPath } from "../../file-picker.ts";
import { loadAppModule } from "../../app-registry.ts";
import { openBrowse } from "./browse-window.ts";
import { countLabel, fmtBytes, fmtSpeed, fmtTime, statusLabel } from "./wire-model.ts";
import type { ContactRow, LobbyLine, SearchRow, TransferRow, WireStore } from "./store.ts";

const TABS = [
  { value: "search", label: "Search" },
  { value: "hotlist", label: "Hot List" },
  { value: "library", label: "Library" },
  { value: "transfer", label: "Transfer" },
  { value: "lobby", label: "Lobby" },
];

const KIND_OPTIONS = [
  { value: "", label: "All Types" },
  { value: "audio", label: "Audio" },
  { value: "image", label: "Image" },
  { value: "video", label: "Video" },
  { value: "doc", label: "Document" },
];

export interface WireViewOpts {
  store: WireStore;
}

export interface WireViewHandle {
  root: Window;
  dispose(): void;
}

export function buildWireView(chrome: WindowChrome, opts: WireViewOpts): WireViewHandle {
  const h = mountView(chrome, (cx) => wireView(cx, opts));
  return { root: h.root, dispose: h.dispose };
}

function wireView(cx: ViewCx, opts: WireViewOpts): { root: Window } {
  const store = opts.store;

  // ---- Peer context menu (shared: results user cell + hot list rows) --------
  // loadAppModule's return is an untyped .js export — cast at the seam to the
  // slice of Buzz's app-instance surface this call site actually uses.
  interface BuzzModule {
    openIm?: (pubkey: string) => void;
    show?: () => Promise<void> | void;
  }
  async function openImInBuzz(pubkey: string): Promise<void> {
    try {
      const buzz = (await loadAppModule("buzz")) as BuzzModule;
      if (typeof buzz.openIm === "function") buzz.openIm(pubkey);
      else if (typeof buzz.show === "function") await buzz.show();
    } catch (e) {
      console.warn("[wire] could not open Buzz IM", e);
    }
  }

  function openPeerMenu(
    x: number,
    y: number,
    pubkey: string | null,
    screenName: string | undefined,
    filePath?: string | null,
  ): void {
    if (!pubkey) return;
    const items: MenuItem[] = [
      { label: "Browse Files", action: () => void openBrowse(pubkey) },
      { label: "Message in Buzz", action: () => void openImInBuzz(pubkey) },
      { separator: true },
      { label: "Add to Hot List", action: () => store.addToHotList(pubkey, screenName) },
    ];
    if (filePath) {
      items.push({ separator: true });
      items.push({ label: "Copy Wire Link", action: () => store.copyWireLink(pubkey, filePath) });
    }
    openMenu({ x, y, items });
  }

  // =========================================================================
  //  Search pane
  // =========================================================================
  const queryText = signal("");

  const searchInput = new Input()
    .placeholder("Search for file name, title, or artist…")
    .autocomplete("off")
    .spellcheck(false)
    .onInput((v) => queryText.set(v))
    .onEnter(() => void store.runSearch(queryText.get()));

  const kindSelect = new Select(KIND_OPTIONS).onChange((v) => {
    store.searchKind.set(v);
    if (store.searchActive()) void store.runSearch(queryText.get());
  });

  const searchBar = new Box()
    .flexRow()
    .gap(6)
    .items("center")
    .flexNone()
    .child(searchInput)
    .child(kindSelect.flexNone())
    .child(
      new Button("Search")
        .minW(0)
        .padX(10)
        .onClick(() => void store.runSearch(queryText.get())),
    )
    .child(
      new Button("Cancel")
        .minW(0)
        .padX(10)
        .bindDisabled(computed(() => !store.searchActive()))
        .onClick(() => store.cancelSearch()),
    );

  const resultsTable = new DataTable<SearchRow>()
    .rowClass((r) => (store.isSelected(r.key) ? "is-selected" : null))
    .bindData(computed(() => store.searchRows()))
    .onRowClick((r, _i, info) => store.toggleSelect(r.key, info.shift || info.ctrlOrMeta));

  function userCell(r: SearchRow): Span {
    const span = new Span(r.user).tooltip("Right-click for actions");
    span.onRightClick(({ x, y }) => {
      openPeerMenu(x, y, r.userPubkey, r.user, r.path);
    });
    return span;
  }

  // Columns depend on the type filter (audio gets the tag columns).
  effect(() => {
    const audio = store.searchKind.get() === "audio";
    if (audio) {
      resultsTable.columns([
        { id: "title", header: "Title", accessor: (r) => r.title, sortable: true, width: 200 },
        { id: "artist", header: "Artist", accessor: (r) => r.artist, sortable: true, width: 130 },
        { id: "album", header: "Album", accessor: (r) => r.album, sortable: true, width: 110 },
        {
          id: "time",
          header: "Time",
          accessor: (r) => r.durationSec ?? 0,
          sortable: true,
          width: 60,
          align: "right",
          cell: (r) => (r.durationSec ? fmtTime(r.durationSec) : ""),
        },
        {
          id: "bitrate",
          header: "Bitrate",
          accessor: (r) => r.bitrateKbps ?? 0,
          sortable: true,
          width: 70,
          align: "right",
          cell: (r) => (r.bitrateKbps ? r.bitrateKbps + "k" : ""),
        },
        {
          id: "size",
          header: "Size",
          accessor: (r) => r.size,
          sortable: true,
          width: 70,
          align: "right",
          cell: (r) => fmtBytes(r.size),
        },
        {
          id: "src",
          header: "Sources",
          accessor: (r) => r.sources,
          sortable: true,
          width: 70,
          align: "right",
          cell: (r) => String(r.sources),
        },
        {
          id: "user",
          header: "User",
          accessor: (r) => r.user,
          sortable: true,
          width: 110,
          cell: userCell,
        },
        {
          id: "ping",
          header: "Ping",
          accessor: (r) => r.ping ?? 99999,
          sortable: true,
          width: 70,
          align: "right",
          cell: (r) => (r.ping != null ? r.ping + " ms" : "—"),
        },
      ]);
    } else {
      resultsTable.columns([
        { id: "name", header: "File Name", accessor: (r) => r.name, sortable: true, width: 260 },
        {
          id: "size",
          header: "Size",
          accessor: (r) => r.size,
          sortable: true,
          width: 80,
          align: "right",
          cell: (r) => fmtBytes(r.size),
        },
        { id: "type", header: "Type", accessor: (r) => r.type, sortable: true, width: 90 },
        {
          id: "src",
          header: "Sources",
          accessor: (r) => r.sources,
          sortable: true,
          width: 80,
          align: "right",
          cell: (r) => String(r.sources),
        },
        {
          id: "user",
          header: "User",
          accessor: (r) => r.user,
          sortable: true,
          width: 170,
          cell: userCell,
        },
        {
          id: "ping",
          header: "Ping",
          accessor: (r) => r.ping ?? 99999,
          sortable: true,
          width: 80,
          align: "right",
          cell: (r) => (r.ping != null ? r.ping + " ms" : "—"),
        },
      ]);
    }
  });

  // Re-apply the selection highlight without re-fetching row data.
  effect(() => {
    store.selected.get();
    resultsTable.refresh();
  });

  const resultsArea = new Box()
    .relative()
    .grow()
    .minH(120)
    .border(rForeground(0.3))
    .bg(rInput())
    .flexCol()
    .child(resultsTable);
  resultsArea.child(
    new EmptyState("No results yet. Try a search.", { overlay: true }).bindVisible(
      computed(() => store.resultCount() === 0),
    ),
  );

  const searchFoot = new Box()
    .flexRow()
    .items("center")
    .justify("between")
    .gap(8)
    .flexNone()
    .child(
      new Span()
        .color(rForeground(0.7))
        .size(14)
        .bindText(computed(() => countLabel(store.resultCount(), "result"))),
    )
    .child(
      new Button("Get Selected File(s)")
        .bindDisabled(computed(() => !store.hasSelection()))
        .onClick(() => {
          if (store.downloadSelected()) store.activeTab.set("transfer");
        }),
    );

  // ---- Wishlist drawer ------------------------------------------------------
  const wishOpen = signal(false);
  const wishQuery = signal("");
  const wishKindSig = signal("");
  const wishKind = new Select(KIND_OPTIONS).onChange((v) => wishKindSig.set(v));

  function addWish(): void {
    store.addWishlist(wishQuery.get(), wishKindSig.get() || null);
    wishQuery.set(""); // clear the model
    wishInput.value("");
  }
  const wishInput = new Input()
    .placeholder("Save a search…")
    .onInput((v) => wishQuery.set(v))
    .onEnter(addWish);

  const wishList = new Box()
    .flexCol()
    .scrollY()
    .maxH(100)
    .child(
      each(
        computed(() => store.wishRows()),
        (w) => {
          const row = new Box().flexRow().items("center").gap(6).padX(4).padY(2);
          if (w.hits > 0) row.bg(rAccent(0.18));
          row.child(
            new Span(w.label)
              .grow()
              .cursor("pointer")
              .tooltip("Click to run this search")
              .onClick(() => {
                queryText.set(w.query);
                searchInput.value(w.query);
                store.searchKind.set(w.kind || "");
                kindSelect.value(w.kind || "");
                store.clearWishHits(w.id);
                void store.runSearch(w.query);
              }),
          );
          if (w.hits > 0) {
            row.child(
              new Span(String(w.hits)).bg(rAccent()).color(rWindow()).padX(6).rounded(8).size(12),
            );
          }
          row.child(
            new GhostButton("×")
              .color(rForeground(0.6))
              .tooltip("Remove")
              .onClick(() => store.removeWishlist(w.id)),
          );
          return row;
        },
        new Box().flexCol(),
      ),
    );

  const wishlistDrawer = new Box()
    .flexNone()
    .borderTop(rForeground(0.2))
    .padY(6)
    .flexCol()
    .gap(6)
    .child(
      new Box()
        .flexRow()
        .items("center")
        .gap(4)
        .cursor("pointer")
        .color(rForeground())
        .onClick(() => wishOpen.set(!wishOpen.get()))
        .child(new Span().bindText(computed(() => (wishOpen.get() ? "▾" : "▸"))))
        .child(
          new Span().bindText(
            computed(() => {
              const n = store.wishRows().length;
              return "Wishlist" + (n ? ` (${n})` : "");
            }),
          ),
        ),
    )
    .child(
      new Box()
        .flexCol()
        .gap(6)
        .bindVisible(computed(() => wishOpen.get()))
        .child(wishList)
        .child(
          new Box()
            .flexRow()
            .gap(4)
            .child(wishInput)
            .child(wishKind.flexNone())
            .child(new Button("Add").minW(0).padX(10).onClick(addWish)),
        ),
    );

  const searchPane = pane("search")
    .child(searchBar)
    .child(resultsArea)
    .child(searchFoot)
    .child(wishlistDrawer);

  // =========================================================================
  //  Hot List pane
  // =========================================================================
  const hotListRows = new Box()
    .grow()
    .minH(0)
    .scrollY()
    .border(rForeground(0.3))
    .bg(rInput())
    .flexCol()
    .child(
      each(
        computed(() => store.contacts()),
        (c: ContactRow) => {
          const row = new Box()
            .flexRow()
            .items("center")
            .gap(8)
            .padX(8)
            .padY(4)
            .borderBottom(rForeground(0.08))
            .hover((s) => s.bg(rAccent(0.1)));
          row.child(
            new Box()
              .flexNone()
              .w(8)
              .h(8)
              .rounded(999)
              .bg(c.online ? rRgb(51, 187, 51) : rForeground(0.3))
              .tooltip(c.online ? "Online" : "Offline"),
          );
          row.child(new Span(c.name).grow().color(rForeground()));
          row.child(
            new Span(c.online ? `${c.libCount} files` : "offline").color(rForeground(0.6)).size(13),
          );
          row.child(
            new GhostButton("×")
              .color(rForeground(0.6))
              .tooltip("Remove from Hot List")
              .onClick(() => store.removeFromHotList(c.pubkey)),
          );
          row.onRightClick(({ x, y }) => {
            openPeerMenu(x, y, c.pubkey, c.name);
          });
          row.onDoubleClick(() => void openBrowse(c.pubkey));
          return row;
        },
        new Box().flexCol(),
      ),
    );

  const hotListBody = new Box().relative().grow().minH(0).flexCol().child(hotListRows);
  hotListBody.child(
    new EmptyState(
      "No contacts yet. Right-click a peer in search results to add them.",
    ).bindVisible(computed(() => store.contacts().length === 0)),
  );

  const hotListPane = pane("hotlist")
    .child(
      new Box()
        .flexRow()
        .justify("between")
        .color(rForeground(0.7))
        .child(new Span().bindText(computed(() => countLabel(store.contacts().length, "contact")))),
    )
    .child(hotListBody);

  // =========================================================================
  //  Library pane
  // =========================================================================
  const libProgress = new Progress().w(140).h(8);
  effect(() => {
    const s = store.libraryStats();
    libProgress.value(s.taggedTotal ? (s.tagged / s.taggedTotal) * 100 : 0);
  });

  const rootsTable = new DataTable<{ path: string; count: number }>()
    .persist("wire.roots")
    .columns([
      { id: "path", header: "Folder", accessor: (r) => r.path, sortable: true, width: 300 },
      {
        id: "count",
        header: "Files",
        accessor: (r) => r.count,
        sortable: true,
        width: 80,
        align: "right",
        cell: (r) => String(r.count),
      },
      {
        id: "act",
        header: "",
        accessor: () => "",
        sortable: false,
        resizable: false,
        width: 90,
        align: "right",
        cell: (r) =>
          smallBtn("Remove", async () => {
            if (store.rootCount() <= 1) {
              await alertDialog("You must share at least one folder.", { title: "Wire" });
              return;
            }
            const ok = await confirmDialog(`Remove ${r.path} from your shared folders?`, {
              title: "Stop sharing?",
            });
            if (ok) store.removeShareRoot(r.path);
          }),
      },
    ])
    .bindData(computed(() => store.shareRoots()));

  async function addFolder(): Promise<void> {
    const path = await pickPath({
      title: "Add Folder to Share",
      mode: "directory",
      startPath: "/Home",
      okLabel: "Share",
    });
    if (!path) return;
    if (!path.startsWith("/Home/")) {
      await alertDialog("Shared folders must live under /Home.", { title: "Wire" });
      return;
    }
    store.addShareRoot(path);
  }

  const taggedRow = new Box()
    .flexRow()
    .items("center")
    .gap(6)
    .color(rForeground())
    .child(new Span("Tagged: "))
    .child(
      new Span()
        .weight(700)
        .bindText(
          computed(() => `${store.libraryStats().tagged}/${store.libraryStats().taggedTotal}`),
        ),
    );
  taggedRow.child(libProgress);

  const libStatsBox = new Box().grow().flexCol();
  libStatsBox
    .child(
      new Box()
        .color(rForeground())
        .child(new Span("Indexed: "))
        .child(new Span().weight(700).bindText(computed(() => String(store.libraryStats().count))))
        .child(
          new Span().bindText(computed(() => ` files (${fmtBytes(store.libraryStats().bytes)})`)),
        ),
    )
    .child(taggedRow)
    .child(
      new Span()
        .color(rForeground(0.7))
        .size(14)
        .bindText(computed(() => store.libraryStats().kinds)),
    )
    .child(
      new Span().color(rForeground()).bindText(
        computed(() => {
          const s = store.libraryStats();
          const when = s.lastScan ? new Date(s.lastScan).toLocaleTimeString() : "never";
          return `Last scan: ${when}${s.scanning ? " · scanning…" : ""}`;
        }),
      ),
    );

  const libraryPane = pane("library")
    .child(
      new Box()
        .flexRow()
        .gap(12)
        .items("start")
        .justify("between")
        .flexNone()
        .child(libStatsBox)
        .child(
          new Button("Rescan")
            .minW(0)
            .padX(10)
            .onClick(() => store.rescan()),
        ),
    )
    .child(rootsTable)
    .child(new Button("Add Folder…").onClick(() => void addFolder()));

  // =========================================================================
  //  Transfer pane
  // =========================================================================
  function transferColumns(peerHeader: string, direction: "download" | "upload") {
    return [
      {
        id: "name",
        header: "File",
        accessor: (r: TransferRow) => r.name,
        sortable: true,
        width: 200,
      },
      {
        id: "peer",
        header: peerHeader,
        accessor: (r: TransferRow) => r.peerScreenName,
        sortable: true,
        width: 110,
      },
      {
        id: "prog",
        header: "Progress",
        sortable: false,
        width: 100,
        accessor: (r: TransferRow) => r.fraction,
        cell: (r: TransferRow) =>
          new Progress()
            .wFull()
            .h(8)
            .value(r.fraction * 100),
      },
      {
        id: "speed",
        header: "Speed",
        accessor: (r: TransferRow) => fmtSpeed(r.speedBps),
        sortable: true,
        width: 80,
        align: "right" as const,
      },
      {
        id: "status",
        header: "Status",
        accessor: (r: TransferRow) => statusLabel(r.status, r.queuePos, r.errorCode),
        sortable: true,
        width: 90,
      },
      {
        id: "act",
        header: "",
        accessor: () => "",
        sortable: false,
        resizable: false,
        width: 96,
        align: "right" as const,
        cell: (r: TransferRow) => transferActions(r, direction),
      },
    ];
  }

  function transferActions(r: TransferRow, direction: "download" | "upload"): Box {
    const wrap = new Box().flexRow().justify("end").gap(4);
    if (r.status === "paused" && direction === "download") {
      wrap.child(smallBtn("Resume", () => store.resumeDownload(r.reqId)));
    }
    if (r.status === "transferring" || r.status === "queued") {
      wrap.child(
        smallBtn("Cancel", () =>
          direction === "upload" ? store.cancelUpload(r.reqId) : store.cancelDownload(r.reqId),
        ),
      );
    }
    if (r.status === "complete" && direction === "download" && r.savePath) {
      wrap.child(smallBtn("Open", () => store.openSavedFile(r.savePath!)));
    }
    return wrap;
  }

  // flexNone: these stack in a column (Downloads over Uploads), so each sizes
  // to its content (header + rows) and the pane scrolls — not the fill-parent
  // behavior the DataTable constructor defaults to (which collapses to 0 here).
  const downloadsTable = new DataTable<TransferRow>()
    .flexNone()
    .persist("wire.downloads")
    .columns(transferColumns("From", "download"))
    .bindData(computed(() => store.transfers().downloads));
  const uploadsTable = new DataTable<TransferRow>()
    .flexNone()
    .persist("wire.uploads")
    .columns(transferColumns("To", "upload"))
    .bindData(computed(() => store.transfers().uploads));

  function xfSection(
    title: string,
    table: DataTable<TransferRow>,
    empty: string,
    key: "downloads" | "uploads",
  ): Box {
    const tableWrap = new Box().relative().flexCol().child(table);
    tableWrap.child(
      new EmptyState(empty).bindVisible(computed(() => store.transfers()[key].length === 0)),
    );
    return new Box()
      .flexCol()
      .gap(4)
      .child(new Label().text(title).size(16).color(rForeground()))
      .child(tableWrap);
  }

  const transferPane = pane("transfer")
    .child(xfSection("Downloads", downloadsTable, "No downloads.", "downloads"))
    .child(xfSection("Uploads", uploadsTable, "No uploads.", "uploads"))
    .child(
      new Box()
        .flexRow()
        .justify("end")
        .child(
          new Button("Clear Completed")
            .minW(0)
            .padX(10)
            .onClick(() => store.clearCompleted()),
        ),
    );

  // =========================================================================
  //  Lobby pane
  // =========================================================================
  const composer = new TextArea()
    .rows(2)
    .placeholder("Say something to the room…")
    .bg(rInput())
    .color(rForeground())
    .border(rForeground(0.4))
    .padX(6)
    .padY(4)
    .grow()
    .resizable("vertical");
  composer.onKeyDown(({ key, shift, preventDefault }) => {
    if (key === "Enter" && !shift) {
      preventDefault();
      const text = composer.getValue();
      composer.value("");
      store.sendChat(text);
    }
  });

  const scrollback = new Box()
    .grow()
    .minH(0)
    .scrollY()
    .border(rForeground(0.3))
    .bg(rInput())
    .padX(6)
    .padY(4)
    .flexCol()
    .child(
      each(
        computed(() => store.lobbyLines()),
        (line: LobbyLine) => {
          const row = new Box().padY(1);
          row.child(new Span(line.screenName + ": ").color(rAccent()).weight(700));
          row.child(
            new Span(line.body).color(line.kind === "self" ? rForeground(0.7) : rForeground()),
          );
          return row;
        },
        new Box().flexCol(),
      ),
    );

  const members = new Box()
    .flexNone()
    .w(160)
    .scrollY()
    .border(rForeground(0.3))
    .bg(rInput())
    .padY(4)
    .flexCol()
    .child(
      each(
        computed(() => store.lobbyMembers()),
        (name) => new Span(name).padX(8).color(rForeground()),
        new Box().flexCol(),
      ),
    );

  // items("stretch") undoes flexRow()'s align-items:center so the scrollback
  // and member rail fill the row height instead of floating mid-pane as
  // content-sized chips. clip() keeps overflow on the scrollback (not the
  // pane), so the composer stays pinned while messages scroll.
  const lobbyPane = pane("lobby")
    .clip()
    .child(
      new Box()
        .flexNone()
        .bg(rAccent(0.15))
        .color(rForeground())
        .padX(8)
        .padY(4)
        .border(rAccent(0.3))
        .size(14)
        .child(new Span("Public room. Everyone running Wire can read what you type here.")),
    )
    .child(
      new Box().grow().minH(0).flexRow().items("stretch").gap(6).child(scrollback).child(members),
    )
    .child(
      new Box()
        .flexNone()
        .flexRow()
        .gap(6)
        .items("stretch")
        .child(composer)
        .child(
          new Button("Send")
            .minW(0)
            .padX(10)
            .onClick(() => {
              const text = composer.getValue();
              composer.value("");
              store.sendChat(text);
            }),
        ),
    );

  // =========================================================================
  //  Assembly
  // =========================================================================
  const body = new Box()
    .grow()
    .minH(0)
    .relative()
    .bg(rWindow())
    .child(searchPane)
    .child(hotListPane)
    .child(libraryPane)
    .child(transferPane)
    .child(lobbyPane);

  const root = new Window(cx.chrome)
    .flexCol()
    .fill()
    .bg(rForeground(0.04))
    .child(new Tabs(TABS, store.activeTab))
    .child(body);

  // ---- small builders -------------------------------------------------------
  function pane(key: string): Box {
    return new Box()
      .absolute()
      .inset(0)
      .flexCol()
      .gap(6)
      .p(8)
      .scrollY()
      .bg(rWindow())
      .bindVisible(computed(() => store.activeTab.get() === key));
  }

  return { root };
}

function smallBtn(label: string, onClick: () => void): Button {
  return new Button()
    .text(label)
    .bg(rTransparent())
    .border(rForeground(0.3))
    .color(rForeground())
    .size(14)
    .lineHeight(1.2)
    .minW(0)
    .padX(6)
    .padY(0)
    .hover((style) => style.bg(rAccent(0.2)))
    .onClick(() => onClick());
}
