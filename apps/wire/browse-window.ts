// browse-window.ts — "Browse a peer's shared files" as a toolkit secondary
// window (the classic app's browse.js, ported off template.html/style.css).
// One instance-keyed yore-window per peer pubkey (framework-cached — a second
// "Browse Files" on the same peer raises the existing window), a breadcrumb
// path bar built from toolkit widgets, and a DataTable of the remote listing.
// Clicking a folder navigates; clicking a file queues a download. DOM-free:
// the window mount goes through gui-app's mountToolkitInstanceWindow seam.

import { each } from "../../sdk/gui/each.ts";
import { computed, signal } from "../../sdk/std/signal.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import {
  Box,
  DataTable,
  EmptyState,
  Icon as TableCellIcon,
  accentColor as accent,
  foregroundColor as fg,
  windowColor as bgWindow,
  Style,
  Text,
} from "../../sdk/gui/toolkit.ts";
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

function buildBrowseView(window: Window, pubkey: string) {
  return mountView(window, (cx) => browseView(cx, pubkey));
}

function browseView(cx: ViewCx, pubkey: string) {
  const pathSig = signal("/");
  const rowsSig = signal<BrowseEntry[]>([]);
  const statusSig = signal("Loading…");

  async function navigate(path: string): Promise<void> {
    pathSig.set(path);
    rowsSig.set([]);
    statusSig.set("Loading…");
    const peerId = peerState.peerIdFor(pubkey);
    if (!peerId) {
      statusSig.set("Peer is offline.");
      return;
    }
    const resp = (await net.lsReq(peerId, path)) as LsResponse;
    if (!resp.ok) {
      statusSig.set("Error: " + (resp.error || "unknown"));
      return;
    }
    const entries: BrowseEntry[] = resp.entries || [];
    statusSig.set(entries.length === 0 ? "Empty folder." : "");
    rowsSig.set(entries);
  }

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

  // ---- Breadcrumb -----------------------------------------------------
  const crumbs = computed(() => {
    const path = pathSig.get();
    const segs = path === "/" ? [] : path.split("/").filter(Boolean);
    const out: Array<{ label: string; target: string }> = [{ label: "⌂", target: "/" }];
    let acc = "";
    for (const s of segs) {
      acc = acc.endsWith("/") ? acc + s : acc + "/" + s;
      out.push({ label: s, target: acc });
    }
    return out;
  });

  const crumbBar = new Box()
    .flexRow()
    .items("center")
    .flexWrap("wrap")
    .padX(8)
    .padY(4)
    .borderBottom(fg(0.3))
    .background(fg(0.06))
    .foreground(fg())
    .child(
      each(
        crumbs,
        (c) =>
          new Box()
            .flexRow()
            .items("center")
            .child(
              new Text(c.label)
                .style("inline")
                .foreground(accent())
                .cursor("pointer")
                .hover(new Style().underline())
                .onClick(() => void navigate(c.target)),
            ),
        new Box().flexRow().items("center").gap(0),
      ),
    );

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
  root.flexCol().fill().background(bgWindow()).child(crumbBar).child(area);

  void navigate("/");

  return { root };
}
