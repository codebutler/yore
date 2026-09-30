import {
  Box,
  Label,
  each,
  accentColor as accent,
  foregroundColor as fg,
  autoLength,
  fr,
  px,
  type Widget,
} from "../../sdk/gui/toolkit.ts";
import { computed, type ReadSignal, type Signal } from "../../sdk/std/signal.ts";
import { monSelectableRow } from "./chrome.ts";
import { formatBytes, formatTs, shortPeer, type NetLogEvent } from "./store.ts";

export function buildNetworkLogList(
  visible: ReadSignal<NetLogEvent[]>,
  selectedId: Signal<number | null>,
): Widget {
  return each(
    visible,
    (evt) => buildNetLogRow(evt, selectedId),
    new Box()
      .gridTracks([px(64), px(16), autoLength(), autoLength(), px(64), fr(1)])
      .gridAutoRows("min-content")
      .alignContent("start")
      .gaps(0, 6)
      .scroll()
      .size(13)
      .lineHeight(1.3)
      .minH(0)
      .selectable(),
  );
}

// .mon-net-row — subgrid row spanning all six tracks.
function buildNetLogRow(evt: NetLogEvent, selectedId: Signal<number | null>): Widget {
  const who =
    evt.direction === "tx"
      ? evt.target
        ? "to " + shortPeer(evt.target)
        : "(broadcast)"
      : "from " + shortPeer(evt.peerId);
  return monSelectableRow(
    computed(() => evt.id != null && selectedId.get() === evt.id),
    () => {
      if (evt.id != null) selectedId.set(evt.id);
    },
  )
    .subgridColumns()
    .colSpan(6)
    .padY(2)
    .items("baseline")
    .nowrap()
    .child(new Label().foreground(fg(0.45)).tabularNums().align("right").text(formatTs(evt.ts)))
    .child(
      new Label()
        .align("center")
        .weight(600)
        .foreground(evt.direction === "tx" ? accent(0.95) : fg(0.6))
        .text(evt.direction === "tx" ? "→" : "←"),
    )
    .child(new Label().foreground(fg(0.95)).weight(600).text(evt.action))
    .child(new Label().foreground(fg(0.7)).size(12).text(who))
    .child(
      new Label()
        .foreground(fg(0.55))
        .tabularNums()
        .align("right")
        .size(12)
        .text(formatBytes(evt.size)),
    )
    .child(
      new Label()
        .foreground(fg(0.55))
        .size(12)
        .clip()
        .ellipsis()
        .text(evt.roomId || ""),
    );
}
