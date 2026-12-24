import { desktopEnvironment } from "../../sdk/system/environment.ts";
// view.ts — Wire's toolkit UI. The window window (5-tab strip) and every pane
// (Search, Hot List, Library, Transfer, Lobby) are toolkit widgets driven by
// the reactive store (store.ts). Search results, the shared-folder roots table,
// and the two transfer tables are `DataTable`s (they're genuinely tabular —
// sort/resize/persist carry over for free); the hot list, wishlist, lobby
// scrollback and member list are `each()` lists keyed on stable ids. No DOM,
// no app CSS — fluent styles + token colors only. Peer context menus anchor
// through the toolkit's value-only right-click coordinates.

import { each } from "../../sdk/gui/each.ts";
import { computed, effect, signal } from "../../sdk/std/signal.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import {
  Menu,
  Box,
  Button,
  Color,
  DataTable,
  type DataTableColumn,
  EmptyState,
  Input,
  Progress,
  Select,
  TextArea,
  accentColor as accent,
  foregroundColor as fg,
  inputColor as input,
  rgbColor as rgb,
  run,
  transparentColor as transparent,
  windowColor as bgWindow,
  Style,
  Text,
  Segmented,
} from "../../sdk/gui/toolkit.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { openMenu } from "../../sdk/gui/menu.ts";
import { alertDialog, confirmDialog, openFolderDialog } from "../../sdk/system/dialog.ts";
import { Buzz } from "../../sdk/system/scripting/clients.ts";
import { openBrowse } from "./browse-window.ts";
import { countLabel, fmtBytes, fmtSpeed, fmtTime, statusLabel } from "./wire-model.ts";
import type { ContactRow, LobbyLine, SearchRow, TransferRow, WireStore } from "./store.ts";
import { folder } from "../../sdk/system/files.ts";
import { timeText } from "../../sdk/system/time-format.ts";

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

/** A user's name, and what to say of one who has not proven to be theirs. */
function userName(name: string, unproven: string): Text {
  if (!unproven) return new Text(name).style("inline");
  return new Text(name, run(` (${unproven})`).color(Color.warning))
    .style("inline")
    .tooltip("The computer that goes by this name has not proven that it is theirs.");
}

export interface WireViewOpts {
  store: WireStore;
}

export interface WireViewHandle {
  root: Window;
  dispose(): void;
}

export function buildWireView(window: Window, opts: WireViewOpts): WireViewHandle {
  const { handle: h, dispose } = mountView(window, (cx) => wireView(cx, opts));
  return { root: h.root, dispose };
}

function wireView(cx: ViewCx, opts: WireViewOpts): { root: Window } {
  // Shared-folder warnings belong to Wire's own window.
  const store = opts.store;

  // ---- Peer context menu (shared: results user cell + hot list rows) --------
  async function openImInBuzz(pubkey: string): Promise<void> {
    try {
      await Buzz.openIm({ pubkey });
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
    const items: Menu[] = [
      new Menu("Browse Files").onClick(() => openBrowse(pubkey)),
      new Menu("Message in Buzz").onClick(() => openImInBuzz(pubkey)),
      new Menu().separator(),
      new Menu("Add to Hot List").onClick(() => {
        store.addToHotList(pubkey, screenName);
      }),
    ];
    if (filePath) {
      items.push(new Menu().separator());
      items.push(
        new Menu("Copy Wire Link").onClick(() => {
          store.copyWireLink(pubkey, filePath);
        }),
      );
    }
    openMenu({ x, y, menu: new Menu().replaceItems(items) }, desktopEnvironment());
  }

  // =========================================================================
  //  Search pane
  // =========================================================================
  const queryText = signal("");
  // Input/Select notifications are synchronous; the view action owns search completion.
  cx.action("search", () => store.runSearch(queryText.get()));

  const searchInput = new Input()
    .placeholder("Search for file name, title, or artist…")
    .autocomplete("off")
    .spellcheck(false)
    .onInput((v) => {
      queryText.set(v);
    })
    .onEnter(() => {
      cx.dispatch("search");
    });

  const kindSelect = new Select(KIND_OPTIONS).onChange((v) => {
    store.searchKind.set(v);
    if (store.searchActive()) cx.dispatch("search");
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
        .onClick(() => store.runSearch(queryText.get())),
    )
    .child(
      new Button("Cancel")
        .minW(0)
        .padX(10)
        .bindEnabled(computed(() => store.searchActive()))
        .onClick(() => {
          store.cancelSearch();
        }),
    );

  function userCell(r: SearchRow): Text {
    const span = userName(r.user, r.unproven).tooltip("Right-click for actions");
    span.onRightClick(({ x, y }) => {
      openPeerMenu(x, y, r.userPubkey, r.user, r.path);
    });
    return span;
  }

  const ping = (r: SearchRow) => (r.ping != null ? String(r.ping) + " ms" : "—");
  const resultsTable = new DataTable()
    .bindData(
      computed(() => {
        const audio = store.searchKind.get() === "audio";
        store.selected.get();
        return store.searchRows().map((r) => ({
          id: r.key,
          cells: audio
            ? [
                r.title,
                r.artist,
                r.album,
                r.durationSec ? fmtTime(r.durationSec) : "",
                r.bitrateKbps ? String(r.bitrateKbps) + "k" : "",
                fmtBytes(r.size),
                String(r.sources),
                userCell(r),
                ping(r),
              ]
            : [r.name, fmtBytes(r.size), r.type, String(r.sources), userCell(r), ping(r)],
          sortKeys: audio
            ? [
                r.title,
                r.artist,
                r.album,
                r.durationSec ?? 0,
                r.bitrateKbps ?? 0,
                r.size,
                r.sources,
                r.user,
                r.ping ?? 99999,
              ]
            : [r.name, r.size, r.type, r.sources, r.user, r.ping ?? 99999],
          selected: store.isSelected(r.key),
        }));
      }),
    )
    .rowSelection()
    .onRowClick(({ id, shift, ctrlOrMeta }) => {
      store.toggleSelect(id, shift || ctrlOrMeta);
    });

  // Columns depend on the type filter (audio gets the tag columns).
  effect(() => {
    const audio = store.searchKind.get() === "audio";
    if (audio) {
      resultsTable.columns([
        { id: "title", header: "Title", sortable: true, width: 200 },
        { id: "artist", header: "Artist", sortable: true, width: 130 },
        { id: "album", header: "Album", sortable: true, width: 110 },
        { id: "time", header: "Time", sortable: true, width: 60, align: "right" },
        { id: "bitrate", header: "Bitrate", sortable: true, width: 70, align: "right" },
        { id: "size", header: "Size", sortable: true, width: 70, align: "right" },
        { id: "src", header: "Sources", sortable: true, width: 70, align: "right" },
        { id: "user", header: "User", sortable: true, width: 110 },
        { id: "ping", header: "Ping", sortable: true, width: 70, align: "right" },
      ]);
    } else {
      resultsTable.columns([
        { id: "name", header: "File Name", sortable: true, width: 260 },
        { id: "size", header: "Size", sortable: true, width: 80, align: "right" },
        { id: "type", header: "Type", sortable: true, width: 90 },
        { id: "src", header: "Sources", sortable: true, width: 80, align: "right" },
        { id: "user", header: "User", sortable: true, width: 170 },
        { id: "ping", header: "Ping", sortable: true, width: 80, align: "right" },
      ]);
    }
  });

  const resultsArea = new Box()
    .relative()
    .grow()
    .minH(120)
    .border(fg(0.3))
    .background(input())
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
      new Text()
        .style("inline")
        .foreground(fg(0.7))
        .size(14)
        .bindText(computed(() => countLabel(store.resultCount(), "result"))),
    )
    .child(
      new Button("Get Selected File(s)")
        .bindEnabled(computed(() => store.hasSelection()))
        .onClick(() => {
          if (store.downloadSelected()) store.activeTab.set("transfer");
        }),
    );

  // ---- Wishlist drawer ------------------------------------------------------
  const wishOpen = signal(false);
  const wishQuery = signal("");
  const wishKindSig = signal("");
  const wishKind = new Select(KIND_OPTIONS).onChange((v) => {
    wishKindSig.set(v);
  });

  function addWish(): void {
    store.addWishlist(wishQuery.get(), wishKindSig.get() || null);
    wishQuery.set(""); // clear the model
    wishInput.value("");
  }
  const wishInput = new Input()
    .placeholder("Save a search…")
    .onInput((v) => {
      wishQuery.set(v);
    })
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
          if (w.hits > 0) row.background(accent(0.18));
          row.child(
            new Text(w.label)
              .style("inline")
              .grow()
              .cursor("pointer")
              .tooltip("Click to run this search")
              .onClick(() => {
                queryText.set(w.query);
                searchInput.value(w.query);
                store.searchKind.set(w.kind || "");
                kindSelect.value(w.kind || "");
                store.clearWishHits(w.id);
                return store.runSearch(w.query);
              }),
          );
          if (w.hits > 0) {
            row.child(
              new Text(String(w.hits))
                .style("inline")
                .background(accent())
                .foreground(bgWindow())
                .padX(6)
                .rounded(8)
                .size(12),
            );
          }
          row.child(
            new Button("×")
              .look("ghost")
              .foreground(fg(0.6))
              .tooltip("Remove")
              .onClick(() => {
                store.removeWishlist(w.id);
              }),
          );
          return row;
        },
        new Box().flexCol(),
      ),
    );

  const wishlistDrawer = new Box()
    .flexNone()
    .borderTop(fg(0.2))
    .padY(6)
    .flexCol()
    .gap(6)
    .child(
      new Box()
        .flexRow()
        .items("center")
        .gap(4)
        .cursor("pointer")
        .foreground(fg())
        .onClick(() => {
          wishOpen.set(!wishOpen.get());
        })
        .child(new Text().style("inline").bindText(computed(() => (wishOpen.get() ? "▾" : "▸"))))
        .child(
          new Text().style("inline").bindText(
            computed(() => {
              const n = store.wishRows().length;
              return "Wishlist" + (n ? ` (${String(n)})` : "");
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
    .border(fg(0.3))
    .background(input())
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
            .borderBottom(fg(0.08))
            .hover(new Style().background(accent(0.1)));
          row.child(
            new Box()
              .flexNone()
              .w(8)
              .h(8)
              .rounded(999)
              .background(c.online ? rgb(51, 187, 51) : fg(0.3))
              .tooltip(c.online ? "Online" : "Offline"),
          );
          row.child(userName(c.name, c.unproven).grow().foreground(fg()));
          row.child(
            new Text(c.online ? `${String(c.libCount)} files` : "offline")
              .style("inline")
              .foreground(fg(0.6))
              .size(13),
          );
          row.child(
            new Button("×")
              .look("ghost")
              .foreground(fg(0.6))
              .tooltip("Remove from Hot List")
              .onClick(() => {
                store.removeFromHotList(c.pubkey);
              }),
          );
          row.onRightClick(({ x, y }) => {
            openPeerMenu(x, y, c.pubkey, c.name);
          });
          row.onDoubleClick(() => openBrowse(c.pubkey));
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
        .foreground(fg(0.7))
        .child(
          new Text()
            .style("inline")
            .bindText(computed(() => countLabel(store.contacts().length, "contact"))),
        ),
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

  const removeRootButton = (path: string) =>
    smallBtn("Remove", async () => {
      if (store.rootCount() <= 1) {
        await alertDialog("You must share at least one folder.", {
          parent: cx.window,
          title: "Wire",
        });
        return;
      }
      const ok = await confirmDialog(`Remove ${path} from your shared folders?`, {
        parent: cx.window,
        title: "Stop sharing?",
      });
      if (ok) store.removeShareRoot(path);
    });
  const rootsTable = new DataTable()
    .persist("wire.roots")
    .columns([
      { id: "path", header: "Folder", sortable: true, width: 300 },
      { id: "count", header: "Files", sortable: true, width: 80, align: "right" },
      { id: "act", header: "", sortable: false, resizable: false, width: 90, align: "right" },
    ])
    .bindData(
      computed(() =>
        store.shareRoots().map((r) => ({
          id: r.path,
          cells: [r.path, String(r.count), removeRootButton(r.path)],
          sortKeys: [r.path, r.count, ""],
        })),
      ),
    );

  async function addFolder(): Promise<void> {
    const path = await openFolderDialog({
      title: "Add Folder to Share",
      folder: folder("home"),
      okLabel: "Share",
    });
    if (!path) return;
    if (!path.startsWith(folder("home") + "/")) {
      await alertDialog("Shared folders must live in your home folder.", {
        parent: cx.window,
        title: "Wire",
      });
      return;
    }
    store.addShareRoot(path);
  }

  const taggedRow = new Box()
    .flexRow()
    .items("center")
    .gap(6)
    .foreground(fg())
    .child(new Text("Tagged: ").style("inline"))
    .child(
      new Text()
        .style("inline")
        .weight(700)
        .bindText(
          computed(
            () =>
              `${String(store.libraryStats().tagged)}/${String(store.libraryStats().taggedTotal)}`,
          ),
        ),
    );
  taggedRow.child(libProgress);

  const libStatsBox = new Box().grow().flexCol();
  libStatsBox
    .child(
      new Box()
        .foreground(fg())
        .child(new Text("Indexed: ").style("inline"))
        .child(
          new Text()
            .style("inline")
            .weight(700)
            .bindText(computed(() => String(store.libraryStats().count))),
        )
        .child(
          new Text()
            .style("inline")
            .bindText(computed(() => ` files (${fmtBytes(store.libraryStats().bytes)})`)),
        ),
    )
    .child(taggedRow)
    .child(
      new Text()
        .style("inline")
        .foreground(fg(0.7))
        .size(14)
        .bindText(computed(() => store.libraryStats().kinds)),
    )
    .child(
      new Text()
        .style("inline")
        .foreground(fg())
        .bindText(
          computed(() => {
            const s = store.libraryStats();
            const when = s.lastScan ? timeText(s.lastScan, { seconds: true }) : "never";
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
            .onClick(() => {
              store.rescan();
            }),
        ),
    )
    .child(rootsTable)
    .child(new Button("Add Folder…").onClick(() => addFolder()));

  // =========================================================================
  //  Transfer pane
  // =========================================================================
  function transferColumns(peerHeader: string): DataTableColumn[] {
    return [
      { id: "name", header: "File", sortable: true, width: 190 },
      { id: "peer", header: peerHeader, sortable: true, width: 170 },
      { id: "prog", header: "Progress", sortable: false, width: 100 },
      { id: "speed", header: "Speed", sortable: true, width: 80, align: "right" },
      { id: "status", header: "Status", sortable: true, width: 90 },
      { id: "act", header: "", sortable: false, resizable: false, width: 96, align: "right" },
    ];
  }

  function transferRows(rows: readonly TransferRow[], direction: "download" | "upload") {
    return rows.map((r) => ({
      id: r.reqId,
      cells: [
        r.name,
        userName(r.peerScreenName, r.unproven),
        new Progress()
          .wFull()
          .h(8)
          .value(r.fraction * 100),
        fmtSpeed(r.speedBps),
        statusLabel(r.status, r.queuePos, r.errorCode, r.checkedBy),
        transferActions(r, direction),
      ],
      sortKeys: [r.name, r.peerScreenName, r.fraction],
    }));
  }

  function transferActions(r: TransferRow, direction: "download" | "upload"): Box {
    const wrap = new Box().flexRow().justify("end").gap(4);
    if (r.status === "paused" && direction === "download") {
      wrap.child(
        smallBtn("Resume", () => {
          store.resumeDownload(r.reqId);
        }),
      );
    }
    if (r.status === "proving" || r.status === "transferring" || r.status === "queued") {
      wrap.child(
        smallBtn("Cancel", () => {
          if (direction === "upload") store.cancelUpload(r.reqId);
          else store.cancelDownload(r.reqId);
        }),
      );
    }
    if (r.status === "complete" && direction === "download" && r.savePath) {
      wrap.child(
        smallBtn("Open", () => {
          // The row can change between rendering the action and clicking it.
          const path = r.savePath;
          if (path !== null) store.openSavedFile(path);
        }),
      );
    }
    return wrap;
  }

  // flexNone: these stack in a column (Downloads over Uploads), so each sizes
  // to its content (header + rows) and the pane scrolls — not the fill-parent
  // behavior the DataTable constructor defaults to (which collapses to 0 here).
  const downloadsTable = new DataTable()
    .flexNone()
    .persist("wire.downloads")
    .columns(transferColumns("From"))
    .bindData(computed(() => transferRows(store.transfers().downloads, "download")));
  const uploadsTable = new DataTable()
    .flexNone()
    .persist("wire.uploads")
    .columns(transferColumns("To"))
    .bindData(computed(() => transferRows(store.transfers().uploads, "upload")));

  function xfSection(
    title: string,
    table: DataTable,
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
      .child(new Text().text(title).size(16).foreground(fg()))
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
            .onClick(() => {
              store.clearCompleted();
            }),
        ),
    );

  // =========================================================================
  //  Lobby pane
  // =========================================================================
  const composer = new TextArea()
    .rows(2)
    .placeholder("Say something to the room…")
    .background(input())
    .foreground(fg())
    .border(fg(0.4))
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
    .border(fg(0.3))
    .background(input())
    .padX(6)
    .padY(4)
    .flexCol()
    .child(
      each(
        computed(() => store.lobbyLines()),
        (line: LobbyLine) => {
          const row = new Box().padY(1);
          row.child(
            new Text(line.screenName + ": ").style("inline").foreground(accent()).weight(700),
          );
          row.child(
            new Text(line.body).style("inline").foreground(line.kind === "self" ? fg(0.7) : fg()),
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
    .border(fg(0.3))
    .background(input())
    .padY(4)
    .flexCol()
    .child(
      each(
        computed(() => store.lobbyMembers()),
        (name) => new Text(name).style("inline").padX(8).foreground(fg()),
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
        .background(accent(0.15))
        .foreground(fg())
        .padX(8)
        .padY(4)
        .border(accent(0.3))
        .size(14)
        .child(
          new Text("Public room. Everyone running Wire can read what you type here.").style(
            "inline",
          ),
        ),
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
    .background(bgWindow())
    .child(searchPane)
    .child(hotListPane)
    .child(libraryPane)
    .child(transferPane)
    .child(lobbyPane);

  const root = cx.window;
  root
    .flexCol()
    .fill()
    .background(fg(0.04))
    .child(
      new Segmented(TABS, { variant: "strip" }).bindValue(store.activeTab).onChange((value) => {
        store.activeTab.set(value);
      }),
    )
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
      .background(bgWindow())
      .bindVisible(computed(() => store.activeTab.get() === key));
  }

  return { root };
}

function smallBtn(label: string, onClick: () => void | Promise<void>): Button {
  return new Button()
    .text(label)
    .background(transparent())
    .border(fg(0.3))
    .foreground(fg())
    .size(14)
    .lineHeight(1.2)
    .minW(0)
    .padX(6)
    .padY(0)
    .hover(new Style().background(accent(0.2)))
    .onClick(() => onClick());
}
