// Server view (sdk/gui toolkit, DOM-free) — net-web's control panel.
// Four views behind a sidebar:
//   Status  — on/off switch, hostname, pubkey, total/last/peers, "visit"
//   Live KV — kvSnapshot table; click value to edit, X to delete, Clear all
//   Files   — read-only Tree of the deployed copy (/Public)
//   Log     — live-updating list of every webReq the host answered
//
// The sidebar signal selects the view (bindWidget rebuilds the panel — the
// classic showView re-rendered on every switch too); per-view updaters
// subscribe to the relevant signals (busOn for the serving property,
// request-log subscribe for the log) and tear down on dispose. Live KV +
// Files read straight from VFS/storage (no cache) — refresh is the "trust
// nothing" button.

import {
  Window,
  Box,
  Label,
  Button,
  Icon,
  Sidebar,
  SplitView,
  StatusBar,
  Tree,
  Notice,
  Widget,
  Span,
  InlineCode,
  Table,
  TableHead,
  TableBody,
  TableRow,
  TableHeaderCell,
  TableCell,
  signal,
  computed,
  effect,
  bindWidget,
  accent,
  fg,
  bgInput,
  bgWindow,
  type TreeNode,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import { openApp } from "../../app-registry.js";
import { confirmDialog, promptDialog } from "../../dialog.js";
import { openMenu } from "../../menu.js";
import { stat as vfsStat, list as vfsList } from "../../vfs/index.js";
import { on as busOn } from "../../bus.js";
import {
  PUBLIC_ROOT,
  getWebIdentity,
  getServingEnabledSync,
  setServingEnabled,
  servingEnabledProp,
} from "../../net-web/config.js";
import {
  kvSnapshot,
  kvSet,
  kvDelete,
  kvClear,
  kvVersions,
  kvVersionedKeys,
  kvRestore,
  TOPIC_KV_CHANGED,
} from "../../net-web/storage.js";
import { getLog, getStats, clearLog, subscribe as subLog } from "../../net-web/request-log.js";
import { KIND_INFO, KIND_GET, KIND_POST } from "../../net-web/protocol.js";

const KIND_LABEL: Record<string, string> = {
  [KIND_INFO]: "INFO",
  [KIND_GET]: "GET",
  [KIND_POST]: "POST",
};
const MONO = '"Geist Mono", monospace';
const ERR_RED = "rgb(200 60 60)";

function fmtAgo(ms: number): string {
  if (!ms) return "never";
  const diff = Date.now() - ms;
  if (diff < 5_000) return "just now";
  if (diff < 60_000) return Math.round(diff / 1000) + "s ago";
  if (diff < 3_600_000) return Math.round(diff / 60_000) + "m ago";
  if (diff < 86_400_000) return Math.round(diff / 3_600_000) + "h ago";
  return Math.round(diff / 86_400_000) + "d ago";
}

function fmtTime(ms: number): string {
  return new Date(ms).toTimeString().slice(0, 8);
}

function shortPeer(p: string | undefined): string {
  if (!p) return "—";
  if (p === "self") return "self";
  return p.length > 10 ? p.slice(0, 8) + "…" : p;
}

interface LogEntry {
  time: number;
  peer?: string;
  kind: string;
  path?: string;
  ok?: boolean;
  error?: string;
  ms: number;
}

export interface ServerView {
  dispose(): void;
}

function serverView(cx: ViewCx): { root: Window; cleanup(): void } {
  const view = signal("status");
  const serving = signal(getServingEnabledSync());
  const hostname = signal("—");
  const pubkey = signal("—");
  const stats = signal({ total: 0, peers: 0, last: "never" });
  // Bumping these re-renders the matching panel (fetches are async, so the
  // panels bind to fetched-rows signals rather than fetching in render).
  const kvRows = signal<{ k: string; val: string; deleted: boolean }[] | null>(null);
  const fileNodes = signal<TreeNode[] | null>(null);
  const logRows = signal<LogEntry[]>([]);

  function refreshStats(): void {
    const s = getStats();
    stats.set({ total: s.total, peers: s.peerCount, last: s.last ? fmtAgo(s.last.time) : "never" });
  }

  async function refreshKv(): Promise<void> {
    let snap: Record<string, unknown> = {};
    try {
      snap = { ...(await kvSnapshot()) };
    } catch {}
    // Keys with history but no live value (deleted / cleared) render as
    // dimmed recovery rows — history is the whole point of keeping them
    // visible after a misclicked Delete.
    let versionedKeys: string[] = [];
    try {
      versionedKeys = await kvVersionedKeys();
    } catch {}
    const live = Object.keys(snap);
    const deleted = versionedKeys.filter((k) => !(k in snap));
    kvRows.set(
      [...live, ...deleted].sort().map((k) => ({
        k,
        val: k in snap ? String(snap[k]) : "(deleted)",
        deleted: !(k in snap),
      })),
    );
  }

  async function buildFileNodes(dir: string): Promise<TreeNode[]> {
    let entries: { type: string; path: string; name: string; icon?: string }[] = [];
    try {
      entries = await vfsList(dir);
    } catch {}
    const folders = entries
      .filter((e) => e.type === "folder")
      .sort((a, b) => a.name.localeCompare(b.name));
    const files = entries
      .filter((e) => e.type !== "folder")
      .sort((a, b) => a.name.localeCompare(b.name));
    const nodes: TreeNode[] = [];
    for (const f of folders) {
      nodes.push({
        id: f.path,
        label: f.name,
        icon: "px-folder",
        children: await buildFileNodes(f.path),
      });
    }
    for (const p of files) {
      nodes.push({ id: p.path, label: p.name, icon: p.icon || "px-file-text" });
    }
    return nodes;
  }

  async function refreshFiles(): Promise<void> {
    const exists = await vfsStat(PUBLIC_ROOT).catch(() => null);
    fileNodes.set(exists ? await buildFileNodes(PUBLIC_ROOT) : null);
  }

  function refreshLog(): void {
    logRows.set([...getLog()] as LogEntry[]);
  }

  // ── Subscriptions (torn down in cleanup) ────────────────────────────
  const unsubServing = servingEnabledProp.on(() => serving.set(getServingEnabledSync()));
  const unsubKv = busOn(TOPIC_KV_CHANGED, () => {
    if (view.get() === "store") void refreshKv();
  });
  const unsubLog = subLog(() => {
    refreshStats();
    if (view.get() === "log") refreshLog();
  });
  // "Last request: 30s ago" needs to keep ticking even with no new events.
  const agoTimer = setInterval(() => {
    if (view.get() === "status") refreshStats();
  }, 5000);
  refreshStats();

  void getWebIdentity()
    .then((id: { hostname?: string; pubkey?: string }) => {
      hostname.set(id.hostname || "—");
      pubkey.set(id.pubkey || "—");
    })
    .catch((e: unknown) => console.warn("[server] identity:", e));

  // View switch → (re)load that panel's data, classic showView behavior.
  effect(() => {
    const v = view.get();
    if (v === "store") void refreshKv();
    else if (v === "files") void refreshFiles();
    else if (v === "log") refreshLog();
    else if (v === "status") refreshStats();
  });

  cx.action("toggle-serving", () => void setServingEnabled(!getServingEnabledSync()));
  cx.action("visit-site", () => {
    void getWebIdentity()
      .then((id: { pubkey: string }) => openApp("surf", { url: "surf://" + id.pubkey + "/" }))
      .catch((e: unknown) => console.warn("[server] visit failed:", e));
  });

  // ── Shared bits ─────────────────────────────────────────────────────

  // Small icon+text action button (classic pads, no dialog minimum).
  const barBtn = (icon: string, text: string, pad: [number, number], size: number) =>
    new Button()
      .minW(0)
      .flexRow()
      .gap(size <= 12 ? 4 : 6)
      .padY(pad[0])
      .padX(pad[1])
      .size(size)
      .child(new Icon(icon))
      .child(new Span().text(text));

  const codeChip = (text: string) =>
    new InlineCode().bg(accent(0.1)).padY(0).padX(4).rounded(2).text(text);

  function banner(parts: (string | Widget)[], warn = false): Widget {
    const p = new Notice(warn ? "error" : "info")
      .padY(6)
      .padX(10)
      .color(fg(0.78))
      .size(13)
      .lineHeight(1.45);
    // The real error border is a softer 0.7 alpha, not Notice's opaque default.
    if (warn) p.borderLeft("rgb(220 60 60 / 0.7)", 3);
    for (const part of parts) {
      p.child(typeof part === "string" ? new Span().text(part) : part);
    }
    return p;
  }

  const emptyNote = (text: string) => new Label().color(fg(0.55)).italic().text(text);

  const panel = (...children: Widget[]) => {
    const b = new Box().grow().minH(0).padY(12).padX(16).flexCol().gap(12);
    for (const c of children) b.child(c);
    return b;
  };

  // ── Status panel ────────────────────────────────────────────────────
  function statusPanel(): Widget {
    const led = new Box().flexNone().w(12).h(12).rounded("50%");
    led.own(
      effect(() => {
        if (serving.get()) {
          led
            .bg("rgb(60 200 80)")
            .shadow("0 0 6px rgb(60 200 80 / 0.6), 0 0 0 2px rgb(60 200 80 / 0.2)");
        } else {
          led.bg("rgb(120 120 120 / 0.5)").shadow("0 0 0 2px rgb(var(--c-fg) / 0.1)");
        }
      }),
    );
    const infoRow = (label: string, value: Widget) =>
      new Box()
        .flexCol()
        .padY(6)
        .padX(8)
        .bg(fg(0.04))
        .child(new Label().color(fg(0.6)).size(11).upper().letterSpacing(0.06).text(label))
        .child(value.mT(2).font(MONO).wordBreak("break-all"));
    const statValue = (src: () => string) =>
      new Label().tabularNums().size(16).bindText(computed(src));

    const pubkeyEl = new Label()
      .cls("cb-selectable")
      .bindText(pubkey)
      .tooltip("Click to copy")
      .cursor("pointer")
      .onClick(() => {
        const nav = globalThis.navigator as { clipboard?: { writeText(s: string): Promise<void> } };
        nav.clipboard?.writeText(pubkey.get()).catch(() => {});
      });

    return panel(
      new Box()
        .flexRow()
        .items("center")
        .gap(10)
        .padY(10)
        .padX(12)
        .border(fg(0.18))
        .bg(bgInput())
        .child(led)
        .child(
          new Label()
            .grow()
            .size(15)
            .letterSpacing(0.02)
            .bindText(
              computed(() =>
                serving.get() ? "Serving — peers can reach this site" : "Off — peers see EDISABLED",
              ),
            ),
        )
        .child(
          new Button()
            .minW(0)
            .padY(4)
            .padX(12)
            .bindText(computed(() => (serving.get() ? "Turn off" : "Turn on")))
            .onClick(() => cx.dispatch("toggle-serving")),
        ),
      new Box()
        .cols(2)
        .gap("4px 16px")
        .size(13)
        .child(infoRow("Hostname", new Label().bindText(hostname)))
        .child(infoRow("Pubkey", pubkeyEl))
        .child(infoRow("Docroot", new Label().text("/Home/Library/Web/Public"))),
      new Box()
        .cols(2)
        .gap("4px 16px")
        .size(13)
        .child(
          infoRow(
            "Total requests",
            statValue(() => String(stats.get().total)),
          ),
        )
        .child(
          infoRow(
            "Unique peers",
            statValue(() => String(stats.get().peers)),
          ),
        )
        .child(
          infoRow(
            "Last request",
            statValue(() => stats.get().last),
          ),
        ),
      new Box()
        .flexRow()
        .gap(8)
        .child(
          barBtn("external-link", "Visit live site", [4, 10], 14).onClick(() =>
            cx.dispatch("visit-site"),
          ),
        ),
    );
  }

  // ── Live KV panel ───────────────────────────────────────────────────
  // Per-key history menu (kv-versions, see net-web/storage.js): prior values
  // newest-first; picking one writes it back via kvRestore (which captures
  // the current value first, so the restore is undoable).
  async function openKvHistory(anchor: { left: number; bottom: number }, k: string): Promise<void> {
    let versions: { ts: number; value: unknown }[] = [];
    try {
      versions = await kvVersions(k);
    } catch {}
    const items =
      versions.length === 0
        ? [{ label: "No history", disabled: true }]
        : versions.map((v) => ({
            label: `${new Date(v.ts).toLocaleString()} — ${String(v.value)}`,
            action: () => kvRestore(k, v.value),
          }));
    openMenu({ x: anchor.left, y: anchor.bottom, items });
  }

  const cellBtn = (icon: string) =>
    new Button().minW(0).inlineFlex().padY(1).padX(4).child(new Icon(icon));

  function kvTable(rows: { k: string; val: string; deleted: boolean }[]): Widget {
    const table = new Table().wFull().borderCollapse().size(13);
    for (const row of rows) {
      const td = () => new TableCell().borderBottom(fg(0.1)).padY(4).padX(6).vAlign("top");
      const tdKey = td()
        .weight(600)
        .nowrap()
        .color(row.deleted ? fg(0.45) : "rgb(var(--c-accent))")
        .text(row.k);
      const tdVal = td().wFull().preWrap().wordBreak("break-word");
      if (row.deleted) {
        tdVal
          .color(fg(0.45))
          .italic()
          .cursor("default")
          .text("(deleted)")
          .tooltip("Restore from history");
      } else {
        tdVal
          .cursor("text")
          .hover((s) => s.bg(accent(0.08)))
          .text(row.val)
          .tooltip("Click to edit")
          .onClick(async () => {
            const next = await promptDialog(`Value for "${row.k}"`, { defaultValue: row.val });
            if (next == null) return;
            const n = Number(next);
            const val = next !== "" && !Number.isNaN(n) && String(n) === next ? n : next;
            await kvSet(row.k, val);
            // TOPIC_KV_CHANGED fires from kvSet — re-render is wired via subscribe.
          });
      }
      const tdHist = td()
        .align("right")
        .child(
          cellBtn("clock")
            .tooltip("History")
            .onClick((e) => void openKvHistory(e, row.k)),
        );
      const tdDel = td().align("right");
      if (!row.deleted) {
        tdDel.child(
          cellBtn("close")
            .tooltip("Delete")
            .onClick(() => void kvDelete(row.k)),
        );
      }
      table.child(new TableRow().child(tdKey).child(tdVal).child(tdHist).child(tdDel));
    }
    return table;
  }

  function storePanel(): Widget {
    return panel(
      banner(
        ["Live data. Visitors interact with this — edits here are visible immediately."],
        true,
      ),
      new Box()
        .flexRow()
        .gap(6)
        .child(barBtn("reload", "Refresh", [2, 8], 12).onClick(() => void refreshKv()))
        .child(
          barBtn("trash", "Clear all", [2, 8], 12).onClick(async () => {
            if (await confirmDialog("Clear the entire live store? Visitors lose all data.")) {
              await kvClear();
            }
          }),
        ),
      new Box()
        .grow()
        .scroll()
        .child(
          bindWidget(() => {
            const rows = kvRows.get();
            if (!rows || rows.length === 0) return emptyNote("Store is empty.");
            return kvTable(rows);
          }),
        ),
    );
  }

  // ── Files panel ─────────────────────────────────────────────────────
  function collectAllFolderIds(nodes: TreeNode[]): string[] {
    const out: string[] = [];
    for (const n of nodes) {
      if (n.children) {
        out.push(n.id);
        out.push(...collectAllFolderIds(n.children));
      }
    }
    return out;
  }

  function filesPanel(): Widget {
    return panel(
      banner([
        "Files served at ",
        codeChip("/Home/Library/Web/Public"),
        ". Read-only here — publish from Weave.",
      ]),
      new Box()
        .flexRow()
        .gap(6)
        .child(barBtn("reload", "Refresh", [2, 8], 12).onClick(() => void refreshFiles())),
      new Box()
        .grow()
        .scroll()
        .child(
          bindWidget(() => {
            const nodes = fileNodes.get();
            if (!nodes) return emptyNote("Nothing published yet.");
            return new Tree().wFull().nodes(nodes).expanded(collectAllFolderIds(nodes));
          }),
        ),
    );
  }

  // ── Request log panel ───────────────────────────────────────────────
  function logTable(rows: LogEntry[]): Widget {
    const th = (text: string) =>
      new TableHeaderCell()
        .sticky(0)
        .bg(bgWindow())
        .weight(600)
        .color(fg(0.7))
        .size(11)
        .upper()
        .letterSpacing(0.05)
        .padY(3)
        .padX(6)
        .align("left")
        .borderBottom(fg(0.08))
        .nowrap()
        .text(text);
    const td = (text: string) =>
      new TableCell().padY(3).padX(6).align("left").borderBottom(fg(0.08)).nowrap().text(text);
    const table = new Table().wFull().borderCollapse().size(12).font(MONO);
    const thead = new TableHead().child(
      new TableRow().children(["Time", "Peer", "Kind", "Path", "Status", "ms"].map(th)),
    );
    const tbody = new TableBody();
    // Newest first — easier to scan after a flurry of activity.
    for (let i = rows.length - 1; i >= 0; i--) {
      const e = rows[i];
      const tr = new TableRow();
      if (!e.ok) tr.color(ERR_RED);
      tr.child(td(fmtTime(e.time)))
        .child(
          td(shortPeer(e.peer))
            .font(MONO)
            .color(e.ok ? fg(0.7) : ERR_RED),
        )
        .child(td(KIND_LABEL[e.kind] || String(e.kind)))
        .child(
          td(e.path || "—")
            .font(MONO)
            .clip()
            .ellipsis()
            .maxW(240),
        )
        .child(
          new TableCell()
            .padY(3)
            .padX(6)
            .borderBottom(fg(0.08))
            .nowrap()
            .child(
              new Span()
                .color(e.ok ? "rgb(60 160 80)" : ERR_RED)
                .text(e.ok ? "ok" : e.error || "err"),
            ),
        )
        .child(
          td(String(e.ms))
            .align("right")
            .tabularNums()
            .color(e.ok ? fg(0.55) : ERR_RED),
        );
      tbody.child(tr);
    }
    return table.child(thead).child(tbody);
  }

  function logPanel(): Widget {
    return panel(
      banner([
        "Every ",
        codeChip("webReq"),
        " the host answered — newest first. In-memory only, cleared on reload.",
      ]),
      new Box()
        .flexRow()
        .gap(6)
        .child(barBtn("reload", "Refresh", [2, 8], 12).onClick(() => refreshLog()))
        .child(
          barBtn("trash", "Clear log", [2, 8], 12).onClick(() => {
            clearLog();
            refreshLog();
            refreshStats();
          }),
        ),
      new Box()
        .grow()
        .scroll()
        .child(
          bindWidget(() => {
            const rows = logRows.get();
            if (rows.length === 0) return emptyNote("No requests served yet.");
            return logTable(rows);
          }),
        ),
    );
  }

  // ── Assembly ────────────────────────────────────────────────────────
  const sidebar = new Sidebar(
    [
      {
        header: "",
        items: [
          { id: "status", label: "Status" },
          { id: "store", label: "Live KV" },
          { id: "files", label: "Files" },
          { id: "log", label: "Request Log" },
        ],
      },
    ],
    view,
  )
    // 139, not 140: SplitView's divider is an extra 1px sibling next to this
    // pane, so pane A's own width drops by that 1px to keep the total
    // sidebar-column width — and therefore the views pane's width —
    // pixel-identical to the classic layout.
    .flexNone()
    .w(139)
    .minW(0);

  const views = bindWidget(() => {
    switch (view.get()) {
      case "store":
        return storePanel();
      case "files":
        return filesPanel();
      case "log":
        return logPanel();
      default:
        return statusPanel();
    }
  })
    .grow()
    .minW(0)
    .minH(0)
    .flexCol()
    .scroll();

  const statusBarText = new Label().bindText(computed(() => (serving.get() ? "Online" : "Off")));

  const split = new SplitView(sidebar, views, {
    persistKey: "server.sidebar.w",
    min: 110,
    max: 300,
  })
    .grow()
    .minH(0);

  const root = new Window(cx.chrome)
    .fill()
    .minW(360)
    .minH(240)
    .child(split)
    .child(new StatusBar().cls("cb-selectable").child(statusBarText));

  function cleanup(): void {
    clearInterval(agoTimer);
    unsubServing?.();
    unsubKv?.();
    unsubLog?.();
  }

  return { root, cleanup };
}

export function buildServerView(chrome: WindowChrome): ServerView {
  const { cleanup, dispose } = mountView(chrome, serverView);
  return {
    dispose: () => {
      cleanup();
      dispose();
    },
  };
}
