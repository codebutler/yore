// view-network.ts — the Network tab: Status (peer/room summary stat cells,
// connection cards, per-action traffic breakdown) + Messages (a live tx/rx
// envelope log with a payload pane, same master/detail shape as Bus).

import {
  Box,
  StatusBar,
  EmptyState,
  DataTable,
  ListDetail,
  each,
  accentColor as accent,
  foregroundColor as fg,
  Text,
  Segmented,
} from "../../sdk/gui/toolkit.ts";
import { StatTile } from "../../sdk/gui/toolkit.ts";
import { signal, computed, type ReadSignal, type Signal } from "../../sdk/std/signal.ts";
import {
  peerStats,
  getConnections,
  getMessageLog,
  clearMessageLog,
  TOPIC_NETWORK_MESSAGE,
} from "../../sdk/system/yorenet.ts";
import { on } from "../../sdk/system/bus.ts";
import {
  formatBytes,
  formatAgo,
  formatPayload,
  netEventMatchesFilter,
  netBreakdownRows,
  type NetLogEvent,
} from "./store.ts";
import { monToolbar, monToggleIconBtn, monIconBtn, monFilterInput, detailPanel } from "./chrome.ts";
import { networkStatus, onNetworkChange } from "./sys-driver.ts";
import { buildNetworkLogList } from "./network-log-view.ts";
import { bindWidget } from "../../sdk/gui/reactive.ts";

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
  const subTabs = new Segmented(
    [
      { value: "status", label: "Status" },
      { value: "messages", label: "Messages" },
    ],
    { variant: "subtle" },
  )
    .bindValue(sub)
    .onChange((value) => {
      sub.set(value);
    });

  const log = signal<NetLogEvent[]>(getMessageLog() as NetLogEvent[]);
  const paused = signal(false);
  const filterText = signal("");
  const stats = signal<PeerStats>(peerStats.get() as PeerStats);

  const footer = new StatusBar().tabularNums().bindText(
    computed(() => {
      const s = stats.get();
      const list = log.get();
      const ft = filterText.get();
      const visible = ft ? list.filter((e) => netEventMatchesFilter(e, ft)).length : list.length;
      return (
        `${String(s.peerCount)} peer${s.peerCount === 1 ? "" : "s"} · ` +
        `${String(s.roomCount)} room${s.roomCount === 1 ? "" : "s"} · ` +
        `${String(visible)}/${String(list.length)} messages · tx ${String(s.txMsgs)} · rx ${String(s.rxMsgs)}`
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
  const unsubStats = peerStats.on((next: PeerStats) => {
    stats.set(next);
  });
  root.own(unsubMsg);
  root.own(unsubStats);

  return root;
}

function buildStatusSub(stats: ReadSignal<PeerStats>, log: ReadSignal<NetLogEvent[]>): Box {
  const netStatus = signal<NetStatus>(networkStatus());
  const connections = signal<Conn[]>(getConnections() as Conn[]);
  const now = signal(Date.now());

  // .mon-net-stats-summary — yore-stat cells on an auto-fit grid.
  const summaryCells = computed<Array<[string, string]>>(() => {
    const s = stats.get();
    const ns = netStatus.get();
    return [
      ["Status", ns.online ? "online" : "offline"],
      ["Type", ns.effectiveType || "—"],
      ["Downlink", ns.downlink ? `${String(ns.downlink)} Mbps` : "—"],
      ["RTT", ns.rtt ? `${String(ns.rtt)} ms` : "—"],
      ["Peers", String(s.peerCount)],
      ["Rooms", String(s.roomCount)],
      ["TX msgs", String(s.txMsgs)],
      ["RX msgs", String(s.rxMsgs)],
      ["TX bytes", formatBytes(s.txBytes)],
      ["RX bytes", formatBytes(s.rxBytes)],
    ];
  });
  const summaryTiles = each(
    summaryCells,
    ([label, value]) => new StatTile(label, value),
    new Box().gridAutoColumns(120).gap(6),
  );
  const summary = new Box();
  summary.child(summaryTiles);

  // .mon-net-conns — one bordered panel; cards divided by dotted rules.
  const connList = each(
    connections,
    (c) => connCard(c, now),
    new Box().flexCol().border(accent(0.3)).background(accent(0.02)),
  );
  connList.child(
    new EmptyState("No rooms joined.").bindVisible(computed(() => connections.get().length === 0)),
  );

  const breakdownRows = computed(() => netBreakdownRows(log.get()));
  const breakdown = new DataTable()
    .flexNone()
    .persist("internals.network.breakdown")
    .columns([
      { id: "action", header: "Action", sortable: true, width: 200 },
      { id: "tx", header: "TX", sortable: true, width: 70, align: "right" },
      { id: "rx", header: "RX", sortable: true, width: 70, align: "right" },
      { id: "txBytes", header: "TX bytes", sortable: true, width: 90, align: "right" },
      { id: "rxBytes", header: "RX bytes", sortable: true, width: 90, align: "right" },
    ])
    .bindData(
      computed(() =>
        breakdownRows.get().map((r) => ({
          id: r.action,
          cells: [r.action, r.tx, r.rx, formatBytes(r.txBytes), formatBytes(r.rxBytes)],
          sortKeys: [r.action, r.tx, r.rx, r.txBytes, r.rxBytes],
        })),
      ),
    );

  // .mon-net-stats-title
  const title = (text: string): Text =>
    new Text().mT(4).size(13).weight(600).foreground(fg(0.85)).text(text);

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
  root.own(() => {
    clearInterval(tick);
  });
  root.own(
    onNetworkChange(() => {
      netStatus.set(networkStatus());
    }),
  );

  return root;
}

// .mon-net-conn card.
function connCard(c: Conn, now: ReadSignal<number>): Box {
  const head = new Box()
    .flexRow()
    .items("baseline")
    .justify("between")
    .gap(8)
    .size(14)
    .child(new Text().weight(600).foreground(fg(0.95)).wordBreak("break-all").text(c.roomId))
    .child(
      new Text()
        .size(12)
        .foreground(fg(0.6))
        .nowrap()
        .bindText(
          computed(
            () =>
              `${String(c.peers.length)} peer${c.peers.length === 1 ? "" : "s"} · joined ${formatAgo(c.joinedAt, now.get())}`,
          ),
        ),
    );
  const card = new Box().padY(6).padX(8).borderBottom(accent(0.2), 1, "dotted").child(head);
  if (c.peers.length > 0) {
    // .mon-net-peers / .mon-net-peer chips.
    const peerList = new Box().mT(4).flexRow().items("center").gap(4).flexWrap("wrap");
    for (const p of c.peers) {
      peerList.child(
        new Text()
          .selectable()
          .size(12)
          .padY(1)
          .padX(6)
          .border(accent(0.25))
          .background(accent(0.06))
          .foreground(fg(0.85))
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
        () => {
          paused.set(!paused.get());
        },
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
    .child(monFilterInput("filter action / room / peer / tx|rx…", filterText));

  // .mon-net-log — a shared-track grid; rows are subgrid slices so the
  // auto-sized action/who columns align across the whole log.
  const list = buildNetworkLogList(visible, selectedId);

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
  // `defaultPx: 320` reproduces the classic `.yore-detail-split` grid's
  // resolved `minmax(220px, 320px)` column on a fresh/unpersisted profile.
  const split = new ListDetail(list, detail, {
    fixedPane: "b",
    min: 220,
    max: 320,
    defaultPx: 320,
    persistKey: "internals.network.messages.split",
  });

  return new Box().flexCol().grow().minH(0).child(toolbar).child(split);
}
