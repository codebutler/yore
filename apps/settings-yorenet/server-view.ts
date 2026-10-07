import { desktopEnvironment } from "../../sdk/system/environment.ts";
// Settings → YoreNet — Web Site tab (folded in from the retired Server app).
// A service-header band (globe icon tile, name, one-line description, LED,
// labeled "Serving" checkbox — the ONE switch, collapsing Sharing's old Web
// Site toggle and Server's Turn on/off button) over a `Segmented` sub-nav —
// Overview / Live KV / Files / Request Log — mirroring Server's old sidebar
// views one-for-one. Inspection views (Live KV/Files/Request Log) stay fully
// usable while serving is off — you can inspect a stopped server; only the
// header LED/checkbox reflect the on/off state. Model ops live in
// ./server-store.ts; this file is widgets + signals only.

import { signal, computed, type ReadSignal } from "../../sdk/std/signal.ts";
import {
  Menu,
  Box,
  Button,
  Icon,
  Segmented,
  Tree,
  Notice,
  Widget,
  Table,
  TableHead,
  TableBody,
  TableRow,
  TableHeaderCell,
  TableCell,
  StatTile,
  EmptyState,
  accentColor as accent,
  foregroundColor as fg,
  windowColor as bgWindow,
  successColor as success,
  dangerColor as danger,
  treeBranchIds,
  type TreeNode,
  Style,
  Text,
} from "../../sdk/gui/toolkit.ts";
import { onCleanup, type ViewCx } from "../../sdk/gui/view.ts";
import { openApp } from "../../sdk/system/apps.ts";
import { confirmDialog, promptDialog } from "../../sdk/system/dialog.ts";
import { openMenu } from "../../sdk/gui/menu.ts";
import { stat as vfsStat } from "../../sdk/system/files.ts";
import { on as busOn } from "../../sdk/system/bus.ts";
import {
  PUBLIC_ROOT,
  getWebIdentity,
  getServingEnabledSync,
  setServingEnabled,
  servingEnabledProp,
} from "../../sdk/system/web/config.ts";
import {
  kvSet,
  kvDelete,
  kvClear,
  kvVersions,
  kvRestore,
  TOPIC_KV_CHANGED,
} from "../../sdk/system/web/storage.ts";
import {
  getLog,
  getStats,
  clearLog,
  subscribe as subLog,
} from "../../sdk/system/web/request-log.ts";
import { KIND_INFO, KIND_GET, KIND_POST } from "../../sdk/system/web/protocol.ts";
import { buildFileNodes, loadKvRows } from "./server-store.ts";
import { serviceHeader } from "./sharing-view.ts";
import { bindWidget } from "../../sdk/gui/reactive.ts";

export interface ServerTabHandle {
  widget: Box;
  webOn: ReadSignal<boolean>;
  /** Register the ONE listener for transient status messages — view.ts
   *  surfaces them in the shared StatusBar. */
  onNotice(fn: (text: string) => void): void;
  refresh(): Promise<void>;
}

const KIND_LABEL: Record<string, string> = {
  [KIND_INFO]: "INFO",
  [KIND_GET]: "GET",
  [KIND_POST]: "POST",
};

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

export interface ServerTabOpts {
  /** Whether the Web Site tab is the frontmost tab — the 5s ago-ticker only
   *  runs while this tab (and its Overview sub-view) are actually on screen. */
  isActive(): boolean;
}

export function buildServerTab(cx: ViewCx, opts: ServerTabOpts): ServerTabHandle {
  // Live-KV edits are about the server shown in THIS window.
  const sub = signal<"overview" | "kv" | "files" | "log">("overview");
  const serving = signal(getServingEnabledSync());
  const hostname = signal("—");
  const pubkey = signal("—");
  const stats = signal({ total: 0, peers: 0, last: "never" });
  // Bumping these re-renders the matching panel (fetches are async, so the
  // panels bind to fetched-rows signals rather than fetching in render).
  const kvRows = signal<{ k: string; val: string; deleted: boolean }[] | null>(null);
  const fileNodes = signal<TreeNode[] | null>(null);
  const logRows = signal<LogEntry[]>([]);

  let noticeListener: ((text: string) => void) | null = null;
  function notify(text: string): void {
    noticeListener?.(text);
  }

  function refreshStats(): void {
    const s = getStats();
    stats.set({ total: s.total, peers: s.peerCount, last: s.last ? fmtAgo(s.last.time) : "never" });
  }

  async function refreshKv(): Promise<void> {
    kvRows.set(await loadKvRows());
  }

  async function refreshFiles(): Promise<void> {
    const exists = await vfsStat(PUBLIC_ROOT).catch(() => null);
    fileNodes.set(exists ? await buildFileNodes(PUBLIC_ROOT) : null);
  }

  function refreshLog(): void {
    logRows.set([...getLog()] as LogEntry[]);
  }

  async function refresh(): Promise<void> {
    serving.set(getServingEnabledSync());
    refreshStats();
    const id = await getWebIdentity().catch((e: unknown) => {
      console.warn("[settings-yorenet] web identity:", e);
      return null;
    });
    if (id) {
      hostname.set(id.hostname || "—");
      pubkey.set(id.pubkey || "—");
    }
    const s = sub.get();
    if (s === "kv") await refreshKv();
    else if (s === "files") await refreshFiles();
    else if (s === "log") refreshLog();
  }

  function toggleServing(on: boolean): void {
    setServingEnabled(on);
    notify(on ? "Serving on — peers can reach your site." : "Serving off.");
  }

  function visitSite(): void {
    void getWebIdentity()
      .then((id: { pubkey: string }) => openApp("surf", { url: "yore://" + id.pubkey + "/" }))
      .catch((e: unknown) => console.warn("[settings-yorenet] visit failed:", e));
  }

  // User-invocable commands (a button click, a future key chord, and
  // scripting can all dispatch these — the cx contract).
  cx.action("toggle-serving", () => toggleServing(!serving.get()));
  cx.action("visit-site", () => visitSite());

  // ── Subscriptions (torn down with the view's ownership root) ──────────
  onCleanup(servingEnabledProp.on(() => serving.set(getServingEnabledSync())));
  onCleanup(
    busOn(TOPIC_KV_CHANGED, () => {
      if (sub.get() === "kv") void refreshKv();
    }),
  );
  onCleanup(
    subLog(() => {
      refreshStats();
      if (sub.get() === "log") refreshLog();
    }),
  );
  // "Last request: 30s ago" needs to keep ticking even with no new events —
  // but only while this tab is actually the one on screen (its Overview
  // sub-view showing the "Last request" stat), so a backgrounded Web Site
  // tab doesn't churn every 5s for nothing.
  const agoTimer = setInterval(() => {
    if (opts.isActive() && sub.get() === "overview") refreshStats();
  }, 5000);
  onCleanup(() => clearInterval(agoTimer));

  // ── Shared bits ─────────────────────────────────────────────────────
  const codeChip = (text: string) => new Text(text).style("code").chip();

  function banner(parts: (string | Widget)[], warnTone = false): Widget {
    const p = new Notice(warnTone ? "error" : "info")
      .padY(6)
      .padX(10)
      .foreground(fg(0.78))
      .size(13)
      .lineHeight(1.45);
    // The real error border is a softer 0.7 alpha, not Notice's opaque default.
    if (warnTone) p.borderLeft(danger(0.7), 3);
    for (const part of parts) {
      p.child(typeof part === "string" ? new Text().style("inline").text(part) : part);
    }
    return p;
  }

  const emptyNote = (text: string) => new EmptyState(text);

  // Status-panel stat cell: label-above-value (StatTile), plus the app's
  // monospace/break-all value styling every info row here shares.
  const statTile = (label: string, value: string | ReadSignal<string>): StatTile => {
    const t =
      typeof value === "string" ? new StatTile(label, value) : new StatTile(label).bindValue(value);
    t.valueWidget.codeFont().wordBreak("break-all");
    return t;
  };

  const panel = (...children: Widget[]) => {
    const b = new Box().grow().minH(0).padY(12).padX(16).flexCol().gap(12);
    for (const c of children) b.child(c);
    return b;
  };

  // ── Overview panel (Server's old Status panel, minus the on/off row —
  // that now lives in the header band above) ─────────────────────────
  function overviewPanel(): Widget {
    // Hostname/Pubkey/Docroot inherit the row's 13px context (only the
    // numeric stats row below opts into StatTile's own 16px headline size).
    const identityTile = (label: string, value: string | ReadSignal<string>): StatTile => {
      const t = statTile(label, value);
      t.valueWidget.size(13);
      return t;
    };

    const pubkeyTile = identityTile("Pubkey", pubkey);
    pubkeyTile.valueWidget
      .selectable()
      .tooltip("Click to copy")
      .cursor("pointer")
      .onClick(() => {
        pubkeyTile.valueWidget.writeClipboard(pubkey.get());
      });

    return panel(
      new Box()
        .gridCols(2)
        .gaps(4, 16)
        .size(13)
        .child(identityTile("Hostname", hostname))
        .child(pubkeyTile)
        .child(identityTile("Docroot", "/Home/Library/Web/Public")),
      new Box()
        .gridCols(2)
        .gaps(4, 16)
        .size(13)
        .child(
          statTile(
            "Total requests",
            computed(() => String(stats.get().total)),
          ),
        )
        .child(
          statTile(
            "Unique peers",
            computed(() => String(stats.get().peers)),
          ),
        )
        .child(
          statTile(
            "Last request",
            computed(() => stats.get().last),
          ),
        ),
      new Box()
        .flexRow()
        .gap(8)
        .child(
          new Button().icon("external-link", "Visit live site").onClick(() => {
            cx.dispatch("visit-site");
          }),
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
    const menu = new Menu().replaceItems(
      versions.length === 0
        ? [new Menu("No history").enabled(false)]
        : versions.map((v) =>
            new Menu(`${new Date(v.ts).toLocaleString()} — ${String(v.value)}`).onClick(
              () => void kvRestore(k, v.value),
            ),
          ),
    );
    openMenu({ menu, x: anchor.left, y: anchor.bottom }, desktopEnvironment());
  }

  const cellBtn = (icon: string) =>
    new Button().minW(0).inlineFlex().padY(1).padX(4).child(new Icon(icon));

  function kvTable(rows: { k: string; val: string; deleted: boolean }[]): Widget {
    const table = new Table().wFull().borderCollapse().size(13);
    for (const row of rows) {
      const td = () => new TableCell().borderBottom(fg(0.1)).padY(4).padX(6).lineAlign("top");
      const tdKey = td()
        .weight("bold")
        .nowrap()
        .foreground(row.deleted ? fg(0.45) : accent())
        .text(row.k);
      const tdVal = td().wFull().preWrap().wordBreak("break-word");
      if (row.deleted) {
        tdVal
          .foreground(fg(0.45))
          .italic()
          .cursor("default")
          .text("(deleted)")
          .tooltip("Restore from history");
      } else {
        tdVal
          .cursor("text")
          .hover(new Style().background(accent(0.08)))
          .text(row.val)
          .tooltip("Click to edit")
          .onClick(async () => {
            const next = await promptDialog(`Value for "${row.k}"`, {
              parent: cx.window,
              defaultValue: row.val,
            });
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
            .onClick((e) => void openKvHistory(e.bounds, row.k)),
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
        .child(new Button().icon("reload", "Refresh").onClick(() => void refreshKv()))
        .child(
          new Button().icon("trash", "Clear all").onClick(async () => {
            if (
              await confirmDialog("Clear the entire live store? Visitors lose all data.", {
                parent: cx.window,
              })
            ) {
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
  function filesPanel(): Widget {
    return panel(
      banner([
        "Files served at ",
        codeChip("/Home/Library/Web/Public"),
        ". Read-only here — publish from Spin.",
      ]),
      new Box()
        .flexRow()
        .gap(6)
        .child(new Button().icon("reload", "Refresh").onClick(() => void refreshFiles())),
      new Box()
        .grow()
        .scroll()
        .child(
          bindWidget(() => {
            const nodes = fileNodes.get();
            if (!nodes) return emptyNote("Nothing published yet.");
            return new Tree().wFull().nodes(nodes).expanded(treeBranchIds(nodes));
          }),
        ),
    );
  }

  // ── Request log panel ───────────────────────────────────────────────
  function logTable(rows: LogEntry[]): Widget {
    const th = (text: string) =>
      new TableHeaderCell()
        .sticky(0)
        .background(bgWindow())
        .weight("bold")
        .foreground(fg(0.7))
        .size(11)
        .uppercase()
        .letterSpacing(0.05)
        .padY(3)
        .padX(6)
        .align("left")
        .borderBottom(fg(0.08))
        .nowrap()
        .text(text);
    const td = (text: string) =>
      new TableCell().padY(3).padX(6).align("left").borderBottom(fg(0.08)).nowrap().text(text);
    const table = new Table().wFull().borderCollapse().size(12).codeFont();
    const thead = new TableHead().child(
      new TableRow().children(["Time", "Peer", "Kind", "Path", "Status", "ms"].map(th)),
    );
    const tbody = new TableBody();
    // Newest first — easier to scan after a flurry of activity.
    for (let i = rows.length - 1; i >= 0; i--) {
      const e = rows[i];
      const tr = new TableRow();
      if (!e.ok) tr.foreground(danger());
      tr.child(td(fmtTime(e.time)))
        .child(
          td(shortPeer(e.peer))
            .codeFont()
            .foreground(e.ok ? fg(0.7) : danger()),
        )
        .child(td(KIND_LABEL[e.kind] || String(e.kind)))
        .child(
          td(e.path || "—")
            .codeFont()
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
              new Text()
                .style("inline")
                .foreground(e.ok ? success() : danger())
                .text(e.ok ? "ok" : e.error || "err"),
            ),
        )
        .child(
          td(String(e.ms))
            .align("right")
            .tabularNums()
            .foreground(e.ok ? fg(0.55) : danger()),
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
        .child(new Button().icon("reload", "Refresh").onClick(() => refreshLog()))
        .child(
          new Button().icon("trash", "Clear log").onClick(() => {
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
  const header = serviceHeader({
    icon: "globe",
    name: "Web Site",
    desc: "Peers browse your site in Surf; edit its pages in Spin.",
    on: serving,
    tooltip: "Serving",
    checkboxLabel: "Serving",
    onToggle: () => cx.dispatch("toggle-serving"),
  });

  const segmented = new Segmented<"overview" | "kv" | "files" | "log">([
    { value: "overview" as const, label: "Overview" },
    { value: "kv" as const, label: "Live KV" },
    { value: "files" as const, label: "Files" },
    { value: "log" as const, label: "Request Log" },
  ])
    .bindValue(sub)
    .onChange((value) => sub.set(value))
    .onChange((value) => {
      if (value === "kv") void refreshKv();
      else if (value === "files") void refreshFiles();
      else if (value === "log") refreshLog();
      else refreshStats();
    })
    .flexNone();

  const subPanel = bindWidget(() => {
    switch (sub.get()) {
      case "kv":
        return storePanel();
      case "files":
        return filesPanel();
      case "log":
        return logPanel();
      default:
        return overviewPanel();
    }
  })
    .grow()
    .minW(0)
    .minH(0)
    .flexCol()
    .scroll();

  const widget = new Box().flexCol().grow().minH(0).child(header).child(segmented).child(subPanel);

  return {
    widget,
    webOn: serving,
    onNotice: (fn) => {
      noticeListener = fn;
    },
    refresh,
  };
}
