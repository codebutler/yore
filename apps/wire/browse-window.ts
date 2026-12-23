// browse-window.ts — "Browse a peer's shared files" as a toolkit secondary
// window (the classic app's browse.js, ported off template.html/style.css).
// One instance-keyed yore-window per peer pubkey (framework-cached — a second
// "Browse Files" on the same peer raises the existing window), the shared
// path field over the peer's folders (crumbs, type-a-path with completion)
// beside an Enclosing Folder command in the toolbar slot, and a DataTable of
// the remote listing.
// Clicking a folder navigates; clicking a file queues a download. DOM-free:
// the window mount goes through gui-app's mountToolkitInstanceWindow seam.

import { computed, effect, onCleanup, signal } from "../../sdk/std/signal.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import {
  Box,
  Button,
  Command,
  DataTable,
  EmptyState,
  Icon as TableCellIcon,
  Notice,
  ToolbarItem,
  windowColor as bgWindow,
  Text,
} from "../../sdk/gui/toolkit.ts";
import { PathField, type PathFieldFolders } from "../../sdk/system/files/path-field.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { mountToolkitInstanceWindow } from "../../sdk/system/windows/toolkit-app.ts";
import { showWindowGroup } from "../../sdk/system/windows.ts";
import * as net from "./net.ts";
import * as peerState from "./peer-state.ts";
import * as transfer from "./transfer.ts";
import { fmtBytes } from "./wire-model.ts";

interface BrowseEntry {
  name: string;
  kind: string;
  size?: number;
  ext?: string;
  hash?: string | null;
}

// net.lsReq's Promise executor stores its `resolve` in an untyped Map, so
// its inferred result is `unknown` — cast this shape at the seam.
interface LsResponse {
  ok: boolean;
  error?: string;
  entries?: BrowseEntry[];
}

/** Open (or raise) the browse window for a peer. */
export async function openBrowse(pubkey: string): Promise<void> {
  if (!pubkey) return;
  const peer = peerState.entryForPubkey(pubkey);
  const name = peer?.screenName || "anon";
  const { win } = await mountToolkitInstanceWindow(
    {
      app: "wire",
      instanceKey: "browse:" + pubkey,
      title: "Files of " + name,
      label: "Files of " + name,
      width: 460,
      height: 360,
      minWidth: 360,
      minHeight: 260,
      isolated: true,
    },
    (window) => buildBrowseView(window, pubkey),
  );
  showWindowGroup(win);
}

/** The window's content, for openBrowse and tests. */
export function buildBrowseView(window: Window, pubkey: string) {
  return mountView(window, (cx) => browseView(cx, pubkey));
}

function browseView(cx: ViewCx, pubkey: string) {
  const pathSig = signal("/");
  const rowsSig = signal<BrowseEntry[]>([]);
  const statusSig = signal("Loading…");
  const unprovenSig = signal("");
  /** The connection the rows are from, or were last asked over. */
  let source: number | null = null;
  let turn = 0;
  let checking = false;

  /** Asks for `path`: the computer that has proven to be the person's, or one
   *  the user agrees to (who is asked only when they asked for the folder). */
  async function navigate(path: string, mayPrompt = true): Promise<void> {
    const asked = ++turn;
    pathSig.set(path);
    rowsSig.set([]);
    source = null;
    statusSig.set("Checking…");
    checking = true;
    const peerId = await peerState.whereTo(pubkey, mayPrompt);
    if (asked !== turn) return;
    checking = false;
    if (!peerId) {
      const there = peerState.peerIdFor(pubkey);
      statusSig.set(
        there ? `${peerState.unproven(there, pubkey) || "Unverified"}.` : "Peer is offline.",
      );
      return;
    }
    source = peerState.linkOf(peerId);
    statusSig.set("Loading…");
    const resp = (await net.lsReq(peerId, path)) as LsResponse;
    if (asked !== turn) return;
    if (!resp.ok) {
      statusSig.set("Error: " + (resp.error || "unknown"));
      return;
    }
    const entries: BrowseEntry[] = resp.entries || [];
    statusSig.set(entries.length === 0 ? "Empty folder." : "");
    rowsSig.set(entries);
  }

  /** Another computer behind the same key has files of its own. */
  function peersChanged(): void {
    const peerId = peerState.peerIdFor(pubkey);
    unprovenSig.set(peerId ? peerState.unproven(peerId, pubkey) : "");
    if (!peerId || checking || peerState.linkOf(peerId) === source) return;
    // Nobody is asked about a computer because it has just come.
    if (source !== null || peerState.mayAsk(peerId, pubkey)) void navigate(pathSig.get(), false);
  }
  onCleanup(peerState.subscribe(peersChanged));
  onCleanup(() => {
    turn++;
  });
  peersChanged();

  function onOpen(r: BrowseEntry): void {
    const path = pathSig.get();
    if (r.kind === "folder") {
      const next = path === "/" ? r.name : path.endsWith("/") ? path + r.name : path + "/" + r.name;
      void navigate(next);
    } else {
      const fullPath = path === "/" ? r.name : (path + "/" + r.name).replace(/\/+/g, "/");
      const peer = peerState.entryForPubkey(pubkey);
      transfer.download({
        peerPubkey: pubkey,
        peerScreenName: peer?.screenName || "anon",
        path: fullPath,
        name: r.name,
        size: r.size || 0,
        hash: r.hash || undefined,
      });
    }
  }

  // ---- Path field + Enclosing Folder ---------------------------------
  // The peer's folders, asked over the wire: a typed path must be one, and
  // typing completes from the folder being typed into.
  async function listing(path: string): Promise<BrowseEntry[] | null> {
    const peerId = await peerState.whereTo(pubkey, false);
    if (!peerId) return null;
    const resp = (await net.lsReq(peerId, path)) as LsResponse;
    return resp.ok ? resp.entries || [] : null;
  }
  const folders: PathFieldFolders = {
    isFolder: async (path) => (await listing(path)) !== null,
    list: async (path) =>
      ((await listing(path)) || [])
        .filter((entry) => entry.kind === "folder")
        .map((entry) => ({
          path: (path === "/" ? "" : path.replace(/\/+$/, "")) + "/" + entry.name,
          label: entry.name,
        })),
  };
  const pathField = new PathField({
    path: "/",
    folders,
    onNavigate: (path) => void navigate(path),
  });
  pathField.own(
    effect(() => {
      pathField.setPath(pathSig.get());
    }),
  );

  const window = cx.window;
  window.addCommand(
    new Command("wire.up", "Enclosing Folder")
      .icon("arrow-up")
      .group("Navigate")
      .shortcut("mod+arrowup")
      .bindEnabled(computed(() => pathSig.get() !== "/"))
      .onRun(() => {
        const path = pathSig.get().replace(/\/+$/, "");
        void navigate(path.slice(0, path.lastIndexOf("/")) || "/");
      }),
  );
  window.addToolbarItem(
    new ToolbarItem("wire.path", "Path")
      .icon("folder")
      .content(new Box().grow().minW(0).flexRow().items("stretch").child(pathField)),
  );
  window.toolbar(["wire.up", "wire.path"], { id: "browse" });

  const byName = new Map<string, BrowseEntry>();
  const table = new DataTable()
    .persist("wire.browse")
    .columns([
      { id: "name", header: "Name", sortable: true, width: 260 },
      { id: "size", header: "Size", sortable: true, width: 90, align: "right" },
      { id: "type", header: "Type", sortable: true, width: 90 },
    ])
    .bindData(
      computed(() => {
        byName.clear();
        return rowsSig.get().map((r) => {
          byName.set(r.name, r);
          const wrap = new Text().style("inline").inlineFlex().items("center").gap(6);
          if (r.kind === "folder") {
            wrap.child(new TableCellIcon("folder").w(14).h(14).opacity(0.7));
          }
          const type = r.kind === "folder" ? "Folder" : r.ext || "file";
          return {
            id: r.name,
            cells: [
              wrap.child(new Text(r.name).style("inline")),
              r.kind === "folder" ? "" : fmtBytes(r.size || 0),
              type,
            ],
            sortKeys: [r.name, r.kind === "folder" ? -1 : r.size || 0, type],
          };
        });
      }),
    )
    .onRowClick(({ id }) => {
      const entry = byName.get(id);
      if (entry) onOpen(entry);
    });

  const area = new Box().relative().grow().minH(0).flexCol().child(table);
  area.child(
    new EmptyState(undefined, { overlay: true })
      .bindText(statusSig)
      .bindVisible(computed(() => rowsSig.get().length === 0)),
  );

  const root = cx.window;
  root
    .flexCol()
    .fill()
    .background(bgWindow())
    .child(
      new Notice("error")
        .flexNone()
        .flexRow()
        .gap(8)
        .padX(8)
        .padY(4)
        .child(
          new Text()
            .grow()
            .minW(0)
            .bindText(
              computed(
                () =>
                  `${unprovenSig.get()}. The computer that goes by this name has not proven that it is theirs.`,
              ),
            ),
        )
        .child(
          new Button("Try Again")
            .flexNone()
            .bindVisible(computed(() => rowsSig.get().length === 0))
            .onClick(() => void navigate(pathSig.get())),
        )
        .bindVisible(computed(() => unprovenSig.get() !== "")),
    )
    .child(area);

  void navigate("/");

  return { root };
}
