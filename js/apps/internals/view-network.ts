// view-network.ts — the Network tab: Status (peer/room summary stat cells,
// connection cards, per-action traffic breakdown) + Messages (a live tx/rx
// envelope log with a payload pane, same master/detail shape as Bus).

import {
  Box,
  Label,
  StatusBar,
  EmptyState,
  DataTable,
  TabbedPane,
  ListDetail,
  signal,
  computed,
  bindWidget,
  each,
  accent,
  fg,
  type ReadSignal,
  type Signal,
  type Widget,
} from "../../../sdk/gui/toolkit.ts";
import {
  peerStatsProp,
  getConnections,
  getMessageLog,
  clearMessageLog,
  TOPIC_NETWORK_MESSAGE,
} from "../../network/index.js";
import { on } from "../../bus.js";
import {
  formatBytes,
  formatAgo,
  formatTs,
  formatPayload,
  shortPeer,
  netEventMatchesFilter,
  netBreakdownRows,
  type NetLogEvent,
  type NetBreakdownRow,
} from "./store.ts";
import { monToolbar, monToggleIconBtn, monIconBtn, monFilterInput, detailPanel } from "./chrome.ts";
import { networkStatus, onNetworkChange } from "./sys-host.js";

const NET_LOG_CAP = 500;

interface PeerStats {
  peerCount: number;
  roomCount: number;
  txMsgs: number;
  rxMsgs: number;
  txBytes: number;
  rxBytes: number;
}
interface NetStatus {
  online: boolean;
  effectiveType: string | null;
  downlink: number | null;
  rtt: number | null;
}
interface Conn {
  roomId: string;
  peers: string[];
  joinedAt: number;
}

export function buildNetworkTab(): Box {
  const sub = signal("status");
  const subTabs = new TabbedPane(
    [
      { value: "status", label: "Status" },
      { value: "messages", label: "Messages" },
    ],
    sub,
    { variant: "subtle" },
  );

  const log = signal<NetLogEvent[]>(getMessageLog() as NetLogEvent[]);
  const paused = signal(false);
  const filterText = signal("");
  const stats = signal<PeerStats>(peerStatsProp.get() as PeerStats);

  const footer = new StatusBar().tabularNums().bindText(
    computed(() => {
      const s = stats.get();
      const list = log.get();
      const ft = filterText.get();
      const visible = ft ? list.filter((e) => netEventMatchesFilter(e, ft)).length : list.length;
      return (
        `${s.peerCount} peer${s.peerCount === 1 ? "" : "s"} · ` +
        `${s.roomCount} room${s.roomCount === 1 ? "" : "s"} · ` +
        `${visible}/${list.length} messages · tx ${s.txMsgs} · rx ${s.rxMsgs}`
      );
    }),
  );

  const body = bindWidget(() =>
    sub.get() === "status" ? buildStatusSub(stats, log) : buildMessagesSub(log, filterText, paused),
  )
    .flexCol()
    .grow()
    .minH(0);

  const root = new Box().flexCol().fill().minH(0).child(subTabs).child(body).child(footer);

  const unsubMsg = on(TOPIC_NETWORK_MESSAGE, (envelope: NetLogEvent) => {
    if (paused.get()) return;
    const next = log.get().concat(envelope);
    if (next.length > NET_LOG_CAP) next.shift();
    log.set(next);
  });
  const unsubStats = peerStatsProp.on((next: PeerStats) => stats.set(next));
  root.own(unsubMsg);
  root.own(unsubStats);

  return root;
}

function buildStatusSub(stats: ReadSignal<PeerStats>, log: ReadSignal<NetLogEvent[]>): Box {
  const netStatus = signal<NetStatus>(networkStatus() as NetStatus);
  const connections = signal<Conn[]>(getConnections() as Conn[]);
  const now = signal(Date.now());

  // .mon-net-stats-summary — cb-stat cells on an auto-fit grid.
  const summaryCells = computed<Array<[string, string]>>(() => {
    const s = stats.get();
    const ns = netStatus.get();
    return [
      ["Status", ns.online ? "online" : "offline"],
      ["Type", ns.effectiveType || "—"],
      ["Downlink", ns.downlink ? `${ns.downlink} Mbps` : "—"],
      ["RTT", ns.rtt ? `${ns.rtt} ms` : "—"],
      ["Peers", String(s.peerCount)],
      ["Rooms", String(s.roomCount)],
      ["TX msgs", String(s.txMsgs)],
      ["RX msgs", String(s.rxMsgs)],
      ["TX bytes", formatBytes(s.txBytes)],
      ["RX bytes", formatBytes(s.rxBytes)],
    ];
  });
  const summary = each(
    summaryCells,
    ([label, value]) => statCell(label, value),
    new Box().gridCols("repeat(auto-fit, minmax(120px, 1fr))").gap(6),
  );

  // .mon-net-conns — one bordered panel; cards divided by dotted rules.
  const connList = each(
    connections,
    (c) => connCard(c, now),
    new Box().flexCol().border(accent(0.3)).bg(accent(0.02)),
  ).child(
    new EmptyState()
      .osStyle()
      .text("No rooms joined.")
      .bindVisible(computed(() => connections.get().length === 0)),
  );

  const breakdownRows = computed(() => netBreakdownRows(log.get()));
  const breakdown = new DataTable<NetBreakdownRow>()
    .flexNone()
    .persist("internals.network.breakdown")
    .columns([
      { id: "action", header: "Action", accessor: (r) => r.action, sortable: true, width: 200 },
      { id: "tx", header: "TX", accessor: (r) => r.tx, sortable: true, width: 70, align: "right" },
      { id: "rx", header: "RX", accessor: (r) => r.rx, sortable: true, width: 70, align: "right" },
      {
        id: "txBytes",
        header: "TX bytes",
        accessor: (r) => r.txBytes,
        sortable: true,
        width: 90,
        align: "right",
        cell: (r) => formatBytes(r.txBytes),
      },
      {
        id: "rxBytes",
        header: "RX bytes",
        accessor: (r) => r.rxBytes,
        sortable: true,
        width: 90,
        align: "right",
        cell: (r) => formatBytes(r.rxBytes),
      },
    ])
    .bindData(breakdownRows);

  // .mon-net-stats-title
  const title = (text: string): Label =>
    new Label().mT(4).size(13).weight(600).color(fg(0.85)).text(text);

  // .mon-net-status-sub
  const root = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .scroll()
    .padY(8)
    .padX(10)
    .gap(8)
    .child(summary)
    .child(title("Connections"))
    .child(connList)
    .child(title("Per-action breakdown"))
    .child(breakdown);

  const tick = setInterval(() => {
    connections.set(getConnections() as Conn[]);
    now.set(Date.now());
  }, 1000);
  root.own(() => clearInterval(tick));
  root.own(onNetworkChange(() => netStatus.set(networkStatus() as NetStatus)));

  return root;
}

// .cb-stat / .cb-stat-label / .cb-stat-value — base.css chrome.
function statCell(label: string, value: string): Box {
  return new Box()
    .cls("cb-stat")
    .child(new Label().cls("cb-stat-label").text(label))
    .child(new Label().cls("cb-stat-value").text(value));
}

// .mon-net-conn card.
function connCard(c: Conn, now: ReadSignal<number>): Box {
  const head = new Box()
    .flexRow()
    .items("baseline")
    .justify("between")
    .gap(8)
    .size(14)
    .child(new Label().weight(600).color(fg(0.95)).wordBreak("break-all").text(c.roomId))
    .child(
      new Label()
        .size(12)
        .color(fg(0.6))
        .whiteSpace("nowrap")
        .bindText(
          computed(
            () =>
              `${c.peers.length} peer${c.peers.length === 1 ? "" : "s"} · joined ${formatAgo(c.joinedAt, now.get())}`,
          ),
        ),
    );
  const card = new Box().padY(6).padX(8).borderBottom(accent(0.2), 1, "dotted").child(head);
  if (c.peers.length > 0) {
    // .mon-net-peers / .mon-net-peer chips.
    const peerList = new Box().mT(4).flexRow().items("center").gap(4).flexWrap("wrap");
    for (const p of c.peers) {
      peerList.child(
        new Label()
          .cls("cb-selectable")
          .size(12)
          .padY(1)
          .padX(6)
          .border(accent(0.25))
          .bg(accent(0.06))
          .color(fg(0.85))
          .wordBreak("break-all")
          .text(p),
      );
    }
    card.child(peerList);
  }
  return card;
}

function buildMessagesSub(
  log: Signal<NetLogEvent[]>,
  filterText: Signal<string>,
  paused: Signal<boolean>,
): Box {
  const selectedId = signal<number | null>(null);
  const visible = computed(() => {
    const ft = filterText.get();
    return log.get().filter((e) => netEventMatchesFilter(e, ft));
  });

  const toolbar = monToolbar()
    .child(
      monToggleIconBtn(
        computed(() => (paused.get() ? "play" : "pause")),
        computed(() => (paused.get() ? "Resume" : "Pause")),
        () => paused.set(!paused.get()),
        paused,
      ),
    )
    .child(
      monIconBtn("trash", "Clear", () => {
        clearMessageLog();
        log.set([]);
        selectedId.set(null);
      }),
    )
    .child(
      monFilterInput("filter action / room / peer / tx|rx…", filterText).value(filterText.get()),
    );

  // .mon-net-log — a shared-track grid; rows are subgrid slices so the
  // auto-sized action/who columns align across the whole log.
  const list = each(
    visible,
    (evt) => buildNetLogRow(evt, selectedId),
    new Box()
      .gridCols("64px 16px auto auto 64px 1fr")
      .gridAutoRows("min-content")
      .alignContent("start")
      .columnGap(6)
      .scroll()
      .size(13)
      .lineHeight(1.3)
      .minH(0)
      .cls("cb-selectable"),
  );

  const detail = detailPanel(
    computed(() => {
      const id = selectedId.get();
      const evt = id == null ? null : log.get().find((e) => e.id === id);
      return evt ? formatPayload(evt.payload) : "(select a message)";
    }),
    computed(() => {
      const id = selectedId.get();
      return id == null || !log.get().some((e) => e.id === id);
    }),
  );

  // Same fixed-width payload pane as Bus (see view-bus.ts comment):
  // `defaultPx: 320` reproduces the classic `.cb-detail-split` grid's
  // resolved `minmax(220px, 320px)` column on a fresh/unpersisted profile.
  const split = new ListDetail(list, detail, {
    mode: "px",
    fixedPane: "b",
    min: 220,
    max: 320,
    defaultPx: 320,
    persistKey: "internals.network.messages.split",
    detailBg: "none",
  })
    .grow()
    .minH(0);

  return new Box().flexCol().grow().minH(0).child(toolbar).child(split);
}

// .mon-net-row — subgrid row spanning all six tracks.
function buildNetLogRow(evt: NetLogEvent, selectedId: Signal<number | null>): Widget {
  const who =
    evt.direction === "tx"
      ? evt.target
        ? "to " + shortPeer(evt.target)
        : "(broadcast)"
      : "from " + shortPeer(evt.peerId);
  return new Box()
    .gridCols("subgrid")
    .colSpan(6)
    .padY(2)
    .padX(8)
    .cursor("pointer")
    .borderBottom(accent(0.12), 1, "dotted")
    .items("baseline")
    .whiteSpace("nowrap")
    .hover((s) => s.bg(accent(0.08)))
    .selected(
      computed(() => evt.id != null && selectedId.get() === evt.id),
      (s) => s.bg(accent(0.18)),
    )
    .onClick(() => {
      if (evt.id != null) selectedId.set(evt.id);
    })
    .child(new Label().color(fg(0.45)).tabularNums().align("right").text(formatTs(evt.ts)))
    .child(
      new Label()
        .align("center")
        .weight(600)
        .color(evt.direction === "tx" ? accent(0.95) : fg(0.6))
        .text(evt.direction === "tx" ? "→" : "←"),
    )
    .child(new Label().color(fg(0.95)).weight(600).text(evt.action))
    .child(new Label().color(fg(0.7)).size(12).text(who))
    .child(
      new Label().color(fg(0.55)).tabularNums().align("right").size(12).text(formatBytes(evt.size)),
    )
    .child(
      new Label()
        .color(fg(0.55))
        .size(12)
        .clip()
        .ellipsis()
        .text(evt.roomId || ""),
    );
}
