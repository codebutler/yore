// Atlas's Directions panel: the stops (lettered rows the user drags into a
// new order, each a place field with a suggestion list under it), Add Stop /
// Reverse / Optimize, the route options, the edition's data-limits line, Get
// Directions, and the summary box — the one place route totals appear.
// Everything it shows and does is ctx.directions (directions-model.ts) and
// ctx.stops; this module only builds the widgets.

import {
  Box,
  Button,
  Checkbox,
  Icon,
  Input,
  ListView,
  Menu,
  Segmented,
  Text,
  applyReorder,
  each,
  foregroundColor,
  warningColor,
  dangerColor,
  type Widget,
} from "../../../sdk/gui/toolkit.ts";
import { computed, effect, signal, untrack } from "../../../sdk/std/signal.ts";
import type { AtlasContext } from "../context.ts";
import {
  DATA_LIMITS_NE,
  rowState,
  stopColor,
  stopLetter,
  summaryLines,
} from "../directions-model.ts";
import type { Objective } from "../router.ts";
import { candidates } from "../search-index.ts";
import type { Candidate, Stop } from "../stops.ts";
import { openTripSettings } from "./trip-settings.ts";

/** Suggestions shown under a field, at most. */
const SUGGESTIONS = 8;
const SUGGESTION_ROW_PX = 20;

/** The panel's ⋯ menu. */
export function directionsMenu(ctx: AtlasContext): Menu {
  return new Menu().replaceItems([
    new Menu("Trip Settings…").onClick(() => void openTripSettings(ctx)),
    new Menu("Clear Route").onClick(() => ctx.directions.clearRoute()),
  ]);
}

/** What a row's field shows when the user is not typing in it. */
function committedText(stop: Stop): string {
  if (stop.source.kind === "point") return stop.source.label;
  return stop.resolved?.label ?? stop.source.query;
}

export function buildDirectionsPanel(ctx: AtlasContext): Widget {
  const { stops, directions: d } = ctx;
  const ids = computed(() => stops.stops.get().map((s) => s.id));
  /** A row added by Add Stop takes the caret. */
  const focusRequest = signal<string | null>(null);

  const stopList = each(ids, (id) => stopRow(ctx, id, focusRequest))
    .flexCol()
    .gap(2)
    .reorderable({ axis: "y" })
    .onItemReorder(({ item, target, after }) => {
      const next = applyReorder(untrack(ids.get), (x) => x, item, target, after);
      stops.move(item, next.indexOf(item));
    });

  const actions = new Box()
    .flexRow()
    .gap(6)
    .children([
      new Button("Add Stop").onClick(() =>
        focusRequest.set(stops.add(untrack(stops.stops.get).length)),
      ),
      new Button("Reverse")
        .bindEnabled(computed(() => stops.stops.get().length >= 2))
        .onClick(() => stops.reverse()),
      new Button("Optimize")
        .tooltip("Reorder the stops between the start and the end for the quickest trip")
        .bindEnabled(d.canOptimize)
        .onClick(() => void d.optimize()),
    ]);

  const route = new Box()
    .flexCol()
    .gap(6)
    .children([
      new Text("Route").style("section"),
      new Segmented<Objective>([
        { value: "quickest", label: "Quickest" },
        { value: "shortest", label: "Shortest" },
      ])
        .bindValue(d.objective)
        .onChange((v) => d.objective.set(v)),
      check("Avoid tolls", d.avoidTolls),
      check("Avoid ferries", d.avoidFerries),
      check("Round trip", stops.roundTrip),
      new Text(DATA_LIMITS_NE).size(13).foreground(foregroundColor(0.65)),
    ]);

  const getDirections = new Button("Get Directions")
    .look("standard")
    .bindVisible(computed(() => !d.started.get()))
    .bindEnabled(computed(() => d.request.get().kind === "ready"))
    .onClick(() => d.getDirections());

  return new Box()
    .flexCol()
    .gap(10)
    .p(8)
    .grow()
    .minH(0)
    .scrollY()
    .children([
      stopList,
      actions,
      route,
      new Box().flexRow().justify("end").child(getDirections),
      summaryBox(ctx),
    ]);
}

function check(label: string, value: { get(): boolean; set(v: boolean): void }): Checkbox {
  return new Checkbox(label).bindChecked(value).onChange((on) => value.set(on));
}

/** One stop: grip, coloured letter, the place field, ×; under the field a
 *  note when the row needs the user, and the suggestion list. */
function stopRow(
  ctx: AtlasContext,
  id: string,
  focusRequest: { get(): string | null; set(v: string | null): void },
): Widget {
  const { stops } = ctx;
  const stop = computed(() => stops.stops.get().find((s) => s.id === id) ?? null);
  const index = computed(() => stops.stops.get().findIndex((s) => s.id === id));
  const count = computed(() => stops.stops.get().length);
  const state = computed(() => {
    const s = stop.get();
    return s ? rowState(s) : "empty";
  });

  const text = signal("");
  const focused = signal(false);
  /** The user typed since the row last settled. */
  const editing = signal(false);
  /** Escape (or a pick) closed the list until the next keystroke. */
  const dismissed = signal(false);
  const selected = signal<string | null>(null);

  // The field follows the row when something else changes it (a pick,
  // Reverse, Clear Route, the map).
  effect(() => {
    const s = stop.get();
    if (!s) return;
    untrack(() => {
      text.set(committedText(s));
      editing.set(false);
    });
  });

  const suggestions = computed((): Candidate[] => {
    const s = stop.get();
    if (!s) return [];
    if (!editing.get()) return state.get() === "choose" ? s.candidates : [];
    const q = text.get().trim();
    const idx = ctx.index.get();
    return q && idx ? candidates(idx, q, SUGGESTIONS) : [];
  });
  const open = computed(
    () =>
      !dismissed.get() &&
      suggestions.get().length > 0 &&
      (focused.get() || (!editing.get() && state.get() === "choose")),
  );
  effect(() => {
    const list = suggestions.get();
    untrack(() => selected.set(list[0]?.id ?? null));
  });
  effect(() => {
    if (editing.get() && text.get().trim() && !ctx.index.get()) untrack(() => ctx.ensureIndex());
  });

  const pick = (c: Candidate): void => {
    dismissed.set(true);
    stops.choose(id, c);
  };
  const commit = (): void => {
    if (!untrack(editing.get)) return;
    const value = untrack(text.get);
    editing.set(false);
    stops.setSource(id, { kind: "place", query: value });
  };
  const choose = (): void => {
    const list = untrack(suggestions.get);
    const c = untrack(open.get) ? list.find((x) => x.id === untrack(selected.get)) : undefined;
    if (c) pick(c);
    else commit();
  };

  const field = new Input()
    .placeholder("City, pin or lat, lon")
    .grow()
    .minW(0)
    .bindValue(text)
    .onInput((v) => {
      text.set(v);
      editing.set(true);
      dismissed.set(false);
    })
    .onEnter(() => choose())
    .onEscape(() => dismissed.set(true))
    .onKeys((k) => {
      if (k.kind !== "down") return;
      const dir = k.key === "ArrowDown" ? 1 : k.key === "ArrowUp" ? -1 : 0;
      if (!dir || !untrack(open.get)) return;
      k.preventDefault();
      const list = untrack(suggestions.get);
      const at = list.findIndex((c) => c.id === untrack(selected.get));
      const next = Math.max(0, Math.min(list.length - 1, at + dir));
      selected.set(list[next]?.id ?? null);
    });
  field.onFocusChange((on) => {
    focused.set(on);
    if (!on) commit();
  });
  field.own(
    effect(() => {
      if (focusRequest.get() !== id) return;
      untrack(() => {
        focusRequest.set(null);
        setTimeout(() => field.focus(), 0);
      });
    }),
  );

  const letter = new Text("")
    .weight("bold")
    .w(16)
    .flexNone()
    .textAlign("center")
    .bindText(computed(() => stopLetter(Math.max(0, index.get()))));
  letter.own(
    effect(() => {
      const c = stopColor(index.get(), count.get());
      untrack(() => letter.foreground(c));
    }),
  );

  const remove = new Button()
    .look("icon")
    .icon("close")
    .tooltip("Remove stop")
    .noDrag()
    .onClick(() => stops.remove(id));

  const note = new Text("")
    .size(13)
    .foreground(warningColor())
    .bindText(
      computed(() => (state.get() === "choose" ? "Choose a place" : "Not found on the map")),
    )
    .bindVisible(
      computed(() => !editing.get() && (state.get() === "choose" || state.get() === "notFound")),
    );

  const list = new ListView<string>()
    .bordered(true)
    .focusOnPress(false)
    .noDrag()
    .bindRows(
      computed(() =>
        suggestions.get().map((c) => ({ id: c.id, label: c.label, detail: c.detail || undefined })),
      ),
    )
    .bindValue(selected)
    .onChange((cid) => {
      const c = untrack(suggestions.get).find((x) => x.id === cid);
      if (c) pick(c);
    })
    .bindVisible(open);
  list.own(
    effect(() => {
      const n = Math.min(suggestions.get().length, SUGGESTIONS);
      untrack(() => list.h(n * SUGGESTION_ROW_PX + 4));
    }),
  );

  const amber = computed(() => state.get() === "choose" || state.get() === "notFound");
  const line = new Box()
    .flexRow()
    .items("center")
    .gap(4)
    .children([
      new Icon("grip")
        .flexNone()
        .foreground(foregroundColor(0.45))
        .tooltip("Drag to reorder")
        .ariaLabel("Drag to reorder"),
      letter,
      field,
      remove,
    ]);
  const row = new Box()
    .flexCol()
    .gap(2)
    .padY(2)
    .padX(2)
    .rounded(2)
    .reorderItem(id)
    .children([line, new Box().flexCol().gap(2).padL(38).children([note, list])]);
  row.own(
    effect(() => {
      const on = amber.get();
      untrack(() => row.background(on ? warningColor(0.14) : null));
    }),
  );
  return row;
}

/** The summary box: totals, arrival, fuel and states; a failed leg or a
 *  worker error under it. */
function summaryBox(ctx: AtlasContext): Widget {
  const d = ctx.directions;
  const lines = computed(() => {
    const it = ctx.plan.get()?.itinerary;
    return it && it.steps.length ? summaryLines(it) : null;
  });
  const status = computed(() => {
    if (d.error.get()) return "Directions failed: " + d.error.get();
    if (d.failure.get()) return d.failure.get()!;
    const r = d.request.get();
    if (d.started.get() && r.kind === "blocked") return "Choose a place for every stop.";
    if (d.busy.get() && !lines.get()) return "Finding the route…";
    return "";
  });
  const line = (pick: (l: NonNullable<ReturnType<typeof lines.get>>) => string, strong = false) =>
    new Text("").weight(strong ? "bold" : "normal").bindText(
      computed(() => {
        const l = lines.get();
        return l ? pick(l) : "";
      }),
    );
  const box = new Box()
    .flexCol()
    .gap(3)
    .p(8)
    .border(foregroundColor(0.25))
    .background(foregroundColor(0.04))
    .bindVisible(computed(() => lines.get() !== null))
    .children([line((l) => l.totals, true), line((l) => l.arrival), line((l) => l.fuel)]);
  const message = new Text("")
    .size(13)
    .foreground(dangerColor())
    .bindText(status)
    .bindVisible(computed(() => status.get() !== ""));
  return new Box().flexCol().gap(6).children([box, message]);
}
