// browse-window.ts — "Browse a peer's shared files" as a toolkit secondary
// window (the classic app's browse.js, ported off template.html/style.css).
// One instance-keyed yore-window per peer pubkey (framework-cached — a second
// "Browse Files" on the same peer raises the existing window), a breadcrumb
// path bar built from toolkit widgets, and a DataTable of the remote listing.
// Clicking a folder navigates; clicking a file queues a download. DOM-free:
// the window mount goes through gui-app's mountToolkitInstanceWindow seam.

import { each } from "../../../sdk/gui/each.ts";
import { computed, signal } from "../../../sdk/gui/reactive.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import { RBox as Box } from "../../../sdk/gui/widgets/box.ts";
import { RDataTable as DataTable } from "../../../sdk/gui/widgets/data-table.ts";
import { REmptyState as EmptyState } from "../../../sdk/gui/widgets/empty-state.ts";
import { RIcon as TableCellIcon } from "../../../sdk/gui/widgets/icon.ts";
import { RSpan as Span, RSpan as TableCellSpan } from "../../../sdk/gui/widgets/span.ts";
import { rAccent, rForeground, rWindow } from "../../../sdk/gui/widgets/widget.ts";
import { RWindow as Window } from "../../../sdk/gui/widgets/window.ts";
import type { WindowChrome } from "../../../sdk/gui/window-chrome.ts";
import { mountToolkitInstanceWindow } from "../../gui-app.ts";
import { showWindowGroup } from "../../window-actions.ts";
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
    (chrome) => buildBrowseView(chrome, pubkey),
  );
  showWindowGroup(win);
}

function buildBrowseView(chrome: WindowChrome, pubkey: string) {
  return mountView(chrome, (cx) => browseView(cx, pubkey));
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
    .borderBottom(rForeground(0.3))
    .bg(rForeground(0.06))
    .color(rForeground())
    .child(
      each(
        crumbs,
        (c) =>
          new Box()
            .flexRow()
            .items("center")
            .child(
              new Span(c.label)
                .color(rAccent())
                .cursor("pointer")
                .hover((s) => s.underline())
                .onClick(() => void navigate(c.target)),
            ),
        new Box().flexRow().items("center").gap(0),
      ),
    );

  const table = new DataTable<BrowseEntry>()
    .persist("wire.browse")
    .columns([
      {
        id: "name",
        header: "Name",
        accessor: (r) => r.name,
        sortable: true,
        width: 260,
        cell: (r) => {
          const wrap = new TableCellSpan().inlineFlex().items("center").gap(6);
          if (r.kind === "folder") {
            wrap.child(new TableCellIcon("folder").w(14).h(14).opacity(0.7));
          }
          return wrap.child(new TableCellSpan(r.name));
        },
      },
      {
        id: "size",
        header: "Size",
        sortable: true,
        width: 90,
        align: "right",
        accessor: (r) => (r.kind === "folder" ? -1 : r.size || 0),
        cell: (r) => (r.kind === "folder" ? "" : fmtBytes(r.size || 0)),
      },
      {
        id: "type",
        header: "Type",
        sortable: true,
        width: 90,
        accessor: (r) => (r.kind === "folder" ? "Folder" : r.ext || "file"),
      },
    ])
    .bindData(rowsSig)
    .onRowClick((r) => onOpen(r));

  const area = new Box().relative().grow().minH(0).flexCol().child(table);
  area.child(
    new EmptyState(undefined, { overlay: true })
      .bindText(statusSig)
      .bindVisible(computed(() => rowsSig.get().length === 0)),
  );

  const root = new Window(cx.chrome).flexCol().fill().bg(rWindow()).child(crumbBar).child(area);

  void navigate("/");

  return { root };
}
