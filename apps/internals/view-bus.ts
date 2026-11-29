// view-bus.ts — the Bus tab: a live event log (dbus-monitor for pc's
// in-process bus) + a property browser, both fed by bus.js's onAny wildcard
// observer. One subscription at the tab level feeds both sub-tabs regardless
// of which is active — cheap (the bus's own message volume is tiny) and no
// events are lost while the user is on Properties.

import {
  Box,
  StatusBar,
  EmptyState,
  ListDetail,
  signal,
  computed,
  each,
  accentColor as accent,
  foregroundColor as fg,
  autoLength,
  fr,
  px,
  type ReadSignal,
  type Signal,
  type Widget,
  Text,
  Segmented,
} from "../../sdk/gui/toolkit.ts";
import { onAny, snapshotProperties, debug as busDebug } from "../../sdk/system/bus.ts";
import {
  formatTs,
  previewPayload,
  formatPayload,
  busEventMatchesFilter,
  type BusLogEvent,
} from "./store.ts";
import {
  monToolbar,
  monToggleIconBtn,
  monIconBtn,
  monFilterInput,
  monSelectableRow,
  detailPanel,
} from "./chrome.ts";
import { bindWidget } from "../../sdk/gui/reactive.ts";

// Both Bus sub-splits pair a scrollable log/list (pane A) with a fixed-width
// payload pane (pane B, clamped 220-320px — the classic `.yore-detail-split`
// grid's `minmax(220px, 320px)` column) that now resizes via a drag handle
// instead of being pinned. `defaultPx: 320` reproduces the classic grid's
// resolved width (the column always maxed out at 320px at the app's default
// window size) on a fresh/unpersisted profile.

const LOG_CAP = 500;

export function buildBusTab(): Box {
  const sub = signal("events");
  const subTabs = new Segmented(
    [
      { value: "events", label: "Events" },
      { value: "properties", label: "Properties" },
    ],
    { variant: "subtle" },
  )
    .bindValue(sub)
    .onChange((value) => {
      sub.set(value);
    });

  const log = signal<BusLogEvent[]>([]);
  const paused = signal(false);
  const filterText = signal("");
  const propsVersion = signal(0);
  let evtSeq = 0;

  // .mon-bus-footer (yore-statusbar + tabular-nums)
  const footer = new StatusBar().tabularNums().bindText(
    computed(() => {
      const d = busDebug();
      const list = log.get();
      const ft = filterText.get();
      const visible = ft ? list.filter((e) => busEventMatchesFilter(e, ft)).length : list.length;
      return `${String(visible)}/${String(list.length)} events · ${String(d.signals.length)} signals · ${String(d.properties.length)} properties`;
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
        () => {
          paused.set(!paused.get());
        },
        paused,
      ),
    )
    .child(
      monIconBtn("trash", "Clear", () => {
        log.set([]);
        selectedId.set(null);
      }),
    )
    .child(monFilterInput("filter topic…", filterText));

  // .mon-bus-log
  const list = each(
    visible,
    (evt) => buildLogRow(evt, selectedId),
    new Box().scroll().size(14).lineHeight(1.3).minH(0).selectable(),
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
    fixedPane: "b",
    min: 220,
    max: 320,
    defaultPx: 320,
    persistKey: "internals.bus.events.split",
  });

  // .mon-events-sub
  return new Box().flexCol().grow().minH(0).child(toolbar).child(split);
}

// .mon-bus-row — ts / kind / topic / preview on a 64|40|auto|1fr grid.
function buildLogRow(evt: BusLogEvent, selectedId: Signal<number | null>): Widget {
  return monSelectableRow(
    computed(() => selectedId.get() === evt.id),
    () => {
      selectedId.set(evt.id);
    },
  )
    .gridTracks([px(64), px(40), autoLength(), fr(1)])
    .gap(6)
    .padY(2)
    .items("baseline")
    .nowrap()
    .child(new Text().foreground(fg(0.45)).tabularNums().align("right").text(formatTs(evt.ts)))
    .child(
      new Text()
        .size(12)
        .uppercase()
        .letterSpacing(0.06)
        .opacity(0.8)
        .foreground(evt.kind === "property" ? accent(0.85) : fg(0.55))
        .text(evt.kind === "property" ? "prop" : "sig"),
    )
    .child(new Text().foreground(fg(0.95)).weight(600).text(evt.topic))
    .child(new Text().foreground(fg(0.7)).clip().ellipsis().text(previewPayload(evt.payload)));
}

function buildPropertiesSub(propsVersion: ReadSignal<number>): Box {
  const selectedTopic = signal<string | null>(null);
  const snap = computed(() => {
    propsVersion.get();
    return snapshotProperties();
  });
  const topics = computed(() => Object.keys(snap.get()).sort());

  // .mon-bus-props
  const list = each(
    topics,
    (topic) => buildPropRow(topic, snap, selectedTopic),
    new Box().scroll().size(14).minH(0),
  );
  list.child(
    new EmptyState("(no properties registered)").bindVisible(
      computed(() => topics.get().length === 0),
    ),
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
    fixedPane: "b",
    min: 220,
    max: 320,
    defaultPx: 320,
    persistKey: "internals.bus.properties.split",
  });

  // .mon-props-sub
  return new Box().flexCol().grow().minH(0).child(split);
}

// .mon-bus-prop-row
function buildPropRow(
  topic: string,
  snap: ReadSignal<Record<string, unknown>>,
  selectedTopic: Signal<string | null>,
): Widget {
  return monSelectableRow(
    computed(() => selectedTopic.get() === topic),
    () => {
      selectedTopic.set(topic);
    },
  )
    .padY(4)
    .child(new Text().foreground(fg(0.95)).weight(600).lineHeight(1.2).text(topic))
    .child(
      new Text()
        .foreground(fg(0.7))
        .size(13)
        .clip()
        .ellipsis()
        .bindText(computed(() => previewPayload(snap.get()[topic]))),
    );
}
