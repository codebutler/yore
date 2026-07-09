// view-bus.ts — the Bus tab: a live event log (dbus-monitor for pc's
// in-process bus) + a property browser, both fed by bus.js's onAny wildcard
// observer. One subscription at the tab level feeds both sub-tabs regardless
// of which is active — cheap (the bus's own message volume is tiny) and no
// events are lost while the user is on Properties.

import {
  Box,
  Label,
  StatusBar,
  EmptyState,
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
import { onAny, snapshotProperties, debug as busDebug } from "../../bus.js";
import {
  formatTs,
  previewPayload,
  formatPayload,
  busEventMatchesFilter,
  type BusLogEvent,
} from "./store.ts";
import { monToolbar, monToggleIconBtn, monIconBtn, monFilterInput, detailPanel } from "./chrome.ts";

// Both Bus sub-splits pair a scrollable log/list (pane A) with a fixed-width
// payload pane (pane B, clamped 220-320px — the classic `.cb-detail-split`
// grid's `minmax(220px, 320px)` column) that now resizes via a drag handle
// instead of being pinned. `defaultPx: 320` reproduces the classic grid's
// resolved width (the column always maxed out at 320px at the app's default
// window size) on a fresh/unpersisted profile.

const LOG_CAP = 500;

export function buildBusTab(): Box {
  const sub = signal("events");
  const subTabs = new TabbedPane(
    [
      { value: "events", label: "Events" },
      { value: "properties", label: "Properties" },
    ],
    sub,
    { variant: "subtle" },
  );

  const log = signal<BusLogEvent[]>([]);
  const paused = signal(false);
  const filterText = signal("");
  const propsVersion = signal(0);
  let evtSeq = 0;

  // .mon-bus-footer (cb-statusbar + tabular-nums)
  const footer = new StatusBar().tabularNums().bindText(
    computed(() => {
      const d = busDebug();
      const list = log.get();
      const ft = filterText.get();
      const visible = ft ? list.filter((e) => busEventMatchesFilter(e, ft)).length : list.length;
      return `${visible}/${list.length} events · ${d.signals.length} signals · ${d.properties.length} properties`;
    }),
  );

  const body = bindWidget(() =>
    sub.get() === "events"
      ? buildEventsSub(log, filterText, paused)
      : buildPropertiesSub(propsVersion),
  )
    .flexCol()
    .grow()
    .minH(0);

  const root = new Box().flexCol().fill().minH(0).child(subTabs).child(body).child(footer);

  const unsubAny = onAny((topic: string, payload: unknown, kind: "signal" | "property") => {
    if (paused.get()) return;
    const evt: BusLogEvent = { id: ++evtSeq, ts: performance.now(), topic, payload, kind };
    const next = log.get().concat(evt);
    if (next.length > LOG_CAP) next.shift();
    log.set(next);
    if (kind === "property") propsVersion.set(propsVersion.get() + 1);
  });
  root.own(unsubAny);

  return root;
}

function buildEventsSub(
  log: Signal<BusLogEvent[]>,
  filterText: Signal<string>,
  paused: Signal<boolean>,
): Box {
  const selectedId = signal<number | null>(null);
  const visible = computed(() => {
    const ft = filterText.get();
    return log.get().filter((e) => busEventMatchesFilter(e, ft));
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
        log.set([]);
        selectedId.set(null);
      }),
    )
    .child(monFilterInput("filter topic…", filterText).value(filterText.get()));

  // .mon-bus-log
  const list = each(
    visible,
    (evt) => buildLogRow(evt, selectedId),
    new Box().scroll().size(14).lineHeight(1.3).minH(0).cls("cb-selectable"),
  );

  const detail = detailPanel(
    computed(() => {
      const id = selectedId.get();
      const evt = id == null ? null : log.get().find((e) => e.id === id);
      return evt ? formatPayload(evt.payload) : "(select an event)";
    }),
    computed(() => {
      const id = selectedId.get();
      return id == null || !log.get().some((e) => e.id === id);
    }),
  );

  const split = new ListDetail(list, detail, {
    mode: "px",
    fixedPane: "b",
    min: 220,
    max: 320,
    defaultPx: 320,
    persistKey: "internals.bus.events.split",
    detailBg: "none",
  })
    .grow()
    .minH(0);

  // .mon-events-sub
  return new Box().flexCol().grow().minH(0).child(toolbar).child(split);
}

// .mon-bus-row — ts / kind / topic / preview on a 64|40|auto|1fr grid.
function buildLogRow(evt: BusLogEvent, selectedId: Signal<number | null>): Widget {
  return new Box()
    .gridCols("64px 40px auto 1fr")
    .gap(6)
    .padY(2)
    .padX(8)
    .cursor("pointer")
    .borderBottom(accent(0.12), 1, "dotted")
    .items("baseline")
    .whiteSpace("nowrap")
    .hover((s) => s.bg(accent(0.08)))
    .selected(
      computed(() => selectedId.get() === evt.id),
      (s) => s.bg(accent(0.18)),
    )
    .onClick(() => selectedId.set(evt.id))
    .child(new Label().color(fg(0.45)).tabularNums().align("right").text(formatTs(evt.ts)))
    .child(
      new Label()
        .size(12)
        .upper()
        .letterSpacing(0.06)
        .opacity(0.8)
        .color(evt.kind === "property" ? accent(0.85) : fg(0.55))
        .text(evt.kind === "property" ? "prop" : "sig"),
    )
    .child(new Label().color(fg(0.95)).weight(600).text(evt.topic))
    .child(new Label().color(fg(0.7)).clip().ellipsis().text(previewPayload(evt.payload)));
}

function buildPropertiesSub(propsVersion: ReadSignal<number>): Box {
  const selectedTopic = signal<string | null>(null);
  const snap = computed(() => {
    propsVersion.get();
    return snapshotProperties() as Record<string, unknown>;
  });
  const topics = computed(() => Object.keys(snap.get()).sort());

  // .mon-bus-props
  const list = each(
    topics,
    (topic) => buildPropRow(topic, snap, selectedTopic),
    new Box().scroll().size(14).minH(0),
  ).child(
    new EmptyState()
      .osStyle()
      .text("(no properties registered)")
      .bindVisible(computed(() => topics.get().length === 0)),
  );

  const detail = detailPanel(
    computed(() => {
      const topic = selectedTopic.get();
      if (!topic) return "(select a property)";
      const s = snap.get();
      if (!(topic in s)) return "(property no longer registered)";
      return formatPayload(s[topic]);
    }),
    computed(() => {
      const topic = selectedTopic.get();
      return !topic || !(topic in snap.get());
    }),
  );

  const split = new ListDetail(list, detail, {
    mode: "px",
    fixedPane: "b",
    min: 220,
    max: 320,
    defaultPx: 320,
    persistKey: "internals.bus.properties.split",
    detailBg: "none",
  })
    .grow()
    .minH(0);

  // .mon-props-sub
  return new Box().flexCol().grow().minH(0).child(split);
}

// .mon-bus-prop-row
function buildPropRow(
  topic: string,
  snap: ReadSignal<Record<string, unknown>>,
  selectedTopic: Signal<string | null>,
): Widget {
  return new Box()
    .padY(4)
    .padX(8)
    .borderBottom(accent(0.12), 1, "dotted")
    .cursor("pointer")
    .hover((s) => s.bg(accent(0.08)))
    .selected(
      computed(() => selectedTopic.get() === topic),
      (s) => s.bg(accent(0.18)),
    )
    .onClick(() => selectedTopic.set(topic))
    .child(new Label().color(fg(0.95)).weight(600).lineHeight(1.2).text(topic))
    .child(
      new Label()
        .color(fg(0.7))
        .size(13)
        .clip()
        .ellipsis()
        .bindText(computed(() => previewPayload(snap.get()[topic]))),
    );
}
