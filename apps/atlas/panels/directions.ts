// Atlas's Directions panel: the stops (lettered rows the user drags into a
// new order, each a place field with a suggestion list under it), Add Stop /
// Reverse / Optimize, the route options, the edition's data-limits line, Get
// Directions, and the summary box — the one place route totals appear.
// Everything it shows and does is ctx.directions (directions-model.ts) and
// ctx.stops; this module only builds the widgets.

import { editionById } from "../catalog.ts";
import { compareLine } from "../compare.ts";
import { playNote } from "../play.ts";
import {
  Box,
  Button,
  Checkbox,
  Icon,
  Input,
  ListView,
  Menu,
  Segmented,
  Select,
  Text,
  applyReorder,
  each,
  foregroundColor,
  warningColor,
  dangerColor,
  windowColor,
  openPopover,
  type Widget,
} from "../../../sdk/gui/toolkit.ts";
import { mountedEnvironmentOf } from "../../../sdk/gui/environment.ts";
import {
  computed,
  effect,
  onCleanup,
  signal,
  untrack,
  type ReadSignal,
  type Signal,
} from "../../../sdk/std/signal.ts";
import type { AtlasContext } from "../context.ts";
import {
  dataLimitsLine,
  hasFerryData,
  hasTollData,
  approximateText,
  routingEdition,
  rowNote,
  rowState,
  stopColor,
  stopLetter,
  summaryLines,
} from "../directions-model.ts";
import type { Objective } from "../router.ts";
import { candidates } from "../search-index.ts";
import { addressCandidate, type Candidate, type Stop } from "../stops.ts";
import type { StreetSuggestion } from "../address-suggest.ts";
import { looksLikeAddress } from "../tiger/address.ts";
import { streetSuggestions } from "./street-suggestions.ts";
import { openTripSettings } from "./trip-settings.ts";

/** Suggestions shown under a field, at most. */
const SUGGESTIONS = 8;
const SUGGESTION_ROW_PX = 22;
/** Where a row's lists start: under the field, past the grip and letter. */
const INDENT_PX = 38;
const DROPDOWN_TOP_PX = 30;

/** The panel's ⋯ menu. */
export function directionsMenu(ctx: AtlasContext): Menu {
  return new Menu().replaceItems([
    // A read-only trip (a peer before its host) is planned as it is.
    new Menu("Trip Settings…")
      .bindEnabled(ctx.trip.editable)
      .onClick(() => void openTripSettings(ctx)),
    new Menu("Read Directions Aloud")
      .indicator("check")
      .bindChecked(ctx.reader.reading)
      .bindEnabled(computed(() => (ctx.plan.get()?.itinerary.steps.length ?? 0) > 0))
      .onClick(() => {
        ctx.reader.toggle();
      }),
    new Menu("Clear Route").bindEnabled(ctx.trip.editable).onClick(() => {
      ctx.directions.clearRoute();
    }),
  ]);
}

/** What a row's field shows when the user is not typing in it. */
function committedText(stop: Stop): string {
  if (stop.source.kind === "point") return stop.source.label;
  return stop.resolved?.label ?? stop.source.query;
}

export function buildDirectionsPanel(ctx: AtlasContext): Widget {
  const editionNote = computed((): string | null => {
    const playing = ctx.play.year.get();
    if (playing !== null) return playNote(playing, playing < 1980);
    return ctx.trip.editionNote.get();
  });
  const { stops, directions: d } = ctx;
  /** Whether the user may edit the trip (a peer waits for its host). */
  const editable = ctx.trip.editable;
  const can = (): boolean => untrack(() => editable.get());
  const ids = computed(() => stops.stops.get().map((s) => s.id));
  /** A row added by Add Stop takes the caret. */
  const focusRequest = signal<string | null>(null);
  /** Rows with typed text not yet settled. */
  const pending = signal<ReadonlySet<string>>(new Set());

  const stopList = each(ids, (id) => stopRow(ctx, id, focusRequest, pending))
    .flexCol()
    .gap(2)
    .reorderable({ axis: "y" })
    .onItemReorder(({ item, target, after }) => {
      if (!can()) return;
      const next = applyReorder(
        untrack(() => ids.get()),
        (x) => x,
        item,
        target,
        after,
      );
      stops.move(item, next.indexOf(item));
    });

  // Compact throughout: with three stops the summary must show at the
  // default window size without scrolling the panel.
  const actions = new Box()
    .flexRow()
    .gap(4)
    .children([
      // A new stop goes before the destination, which keeps its red letter.
      new Button("Add Stop")
        .look("tool")
        .bindEnabled(editable)
        .onClick(() => {
          if (can()) focusRequest.set(stops.add());
        }),
      new Button("Reverse")
        .look("tool")
        .bindEnabled(computed(() => editable.get() && stops.stops.get().length >= 2))
        .onClick(() => {
          if (can()) stops.reverse();
        }),
      new Button("Optimize")
        .look("tool")
        .tooltip("Reorder the stops between the start and the end for the quickest trip")
        .bindEnabled(computed(() => editable.get() && d.canOptimize.get()))
        .onClick(() => {
          if (can()) void d.optimize();
        }),
    ]);

  const route = new Box()
    .flexCol()
    .gap(4)
    .children([
      new Box()
        .flexRow()
        .items("center")
        .gap(8)
        .children([
          new Text("Route").style("section"),
          new Segmented<Objective>([
            { value: "quickest", label: "Quickest" },
            { value: "shortest", label: "Shortest" },
          ])
            .grow()
            .bindValue(d.objective)
            .bindEnabled(editable)
            .onChange((v) => {
              if (!can() || v === untrack(() => d.objective.get())) return;
              d.objective.set(v);
              ctx.trip.edited("Route Options", "options");
            }),
        ]),
      new Box()
        .flexRow()
        .wrap()
        .gap(2)
        .children([
          // Only where the routing roads mark toll roads (both Natural
          // Earth editions do; TIGER marks booths, not toll roads).
          check("Avoid tolls", routeOption(ctx, d.avoidTolls))
            .w(130)
            .bindEnabled(editable)
            .bindVisible(
              computed(() =>
                hasTollData(routingEdition(ctx.edition.get(), ctx.editionRouting.get())),
              ),
            ),
          check("Avoid ferries", routeOption(ctx, d.avoidFerries))
            .w(130)
            .bindEnabled(editable)
            .bindVisible(
              computed(() =>
                hasFerryData(routingEdition(ctx.edition.get(), ctx.editionRouting.get())),
              ),
            ),
          check("Round trip", {
            get: () => stops.roundTrip.get(),
            set: (on) => {
              if (can()) stops.setRoundTrip(on);
            },
          })
            .w(130)
            .bindEnabled(editable),
        ]),
      new Text().style("caption").bindText(
        computed(() => {
          ctx.discs.statuses.get(); // follows the catalog
          return dataLimitsLine(
            ctx.edition.get(),
            ctx.editionRouting.get(),
            ctx.mapChoice.get(),
            ctx.discs.published,
          );
        }),
      ),
      compareRow(ctx),
      // The trip was planned on a map this desktop does not have — or, while
      // Play steps through the years, which year is driven (the trip's note
      // describes the trip's map, not the stepped one; it is back after).
      new Text()
        .style("caption")
        .bindText(computed(() => editionNote.get() ?? ""))
        .bindVisible(computed(() => editionNote.get() !== null)),
    ]);

  const getDirections = new Button("Get Directions")
    .look("standard")
    // Back after a routing error, so there is a way to try again.
    .bindVisible(computed(() => !d.started.get() || d.error.get() !== null))
    .bindEnabled(
      computed(() => {
        const r = d.request.get();
        if (r.kind === "ready") return true;
        // The road-less map: nothing to plan on.
        if (r.kind === "noRoads") return false;
        // Rows being typed in may settle into a plan when the press ends the typing.
        const rows = stops.stops.get();
        const counted = rows.filter((s) => s.resolved || pending.get().has(s.id)).length;
        const typedOver = r.kind === "waiting" || r.rows.every((id) => pending.get().has(id));
        return typedOver && counted >= 2;
      }),
    )
    .onClick(() => {
      d.getDirections();
    });

  return new Box()
    .flexCol()
    .gap(6)
    .p(6)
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

/** A route option's switch: a change is one "Route Options" edit. */
function routeOption(ctx: AtlasContext, value: Signal<boolean>): Signal<boolean> {
  return {
    get: () => value.get(),
    set: (on) => {
      if (!untrack(() => ctx.trip.editable.get()) || on === untrack(() => value.get())) return;
      value.set(on);
      ctx.trip.edited("Route Options", "options");
    },
  };
}

function check(label: string, value: { get(): boolean; set(v: boolean): void }): Checkbox {
  return new Checkbox(label).bindChecked(value).onChange((on) => {
    value.set(on);
  });
}

/** One stop: grip, coloured letter, the place field, ×; under the field a
 *  note when the row needs the user, and the suggestion list. */
function stopRow(
  ctx: AtlasContext,
  id: string,
  focusRequest: Signal<string | null>,
  pending: Signal<ReadonlySet<string>>,
): Widget {
  const { stops } = ctx;
  const editable = ctx.trip.editable;
  const can = (): boolean => untrack(() => editable.get());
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

  // Two lists: what the typed text matches, a dropdown over the rows below
  // while the field has the caret (out of the flow, so a press elsewhere
  // that ends the typing moves nothing under the pointer); and the places an
  // ambiguous row could be, in the row itself until one is chosen.
  // Streets as an address is typed (address-suggest.ts): first for an
  // address-shaped text ("199 Cow"), after the places otherwise.
  const streets = streetSuggestions(ctx, text, `stop:${id}`, editing);
  const typing = computed((): Candidate[] => {
    if (!editing.get()) return [];
    const q = text.get().trim();
    const idx = ctx.index.get();
    const places = q && idx ? candidates(idx, q, SUGGESTIONS) : [];
    const offered = streets.get().map(streetCandidate);
    const list = looksLikeAddress(q) ? [...offered, ...places] : [...places, ...offered];
    return list.slice(0, SUGGESTIONS);
  });
  const choices = computed((): Candidate[] => {
    const s = stop.get();
    // A read-only trip's ambiguous row waits for someone who may choose.
    return s && editable.get() && !editing.get() && state.get() === "choose" ? s.candidates : [];
  });
  const typingOpen = computed(() => focused.get() && !dismissed.get() && typing.get().length > 0);
  const choicesOpen = computed(() => !dismissed.get() && choices.get().length > 0);
  /** The list the arrows and Enter act on. */
  const active = computed((): Candidate[] =>
    typingOpen.get() ? typing.get() : choicesOpen.get() ? choices.get() : [],
  );
  // Enter takes the first row, except a suggested street it would be a
  // surprise to stop at: a dimmed one (the address is not on it: Enter looks
  // the text up and says so), or any while the text is no address
  // ("Clinton, CT" is the town, not Clinton Ave).
  effect(() => {
    const list = active.get();
    const address = looksLikeAddress(text.get().trim());
    untrack(() => {
      const first = list.find((c) => !c.suggested || (address && !c.dim));
      selected.set(first?.id ?? null);
    });
  });
  effect(() => {
    if (editing.get() && text.get().trim() && !ctx.index.get())
      untrack(() => {
        ctx.ensureIndex();
      });
  });
  // Get Directions counts a row being typed in as a stop: pressing it ends
  // the typing (the field loses the caret first), which settles the row.
  effect(() => {
    const on = editing.get() && text.get().trim() !== "";
    untrack(() => {
      const set = new Set(pending.get());
      if (on === set.has(id)) return;
      if (on) set.add(id);
      else set.delete(id);
      pending.set(set);
    });
  });
  onCleanup(() => {
    const set = new Set(untrack(() => pending.get()));
    if (set.delete(id)) pending.set(set);
  });

  const pick = (c: Candidate): void => {
    dismissed.set(true);
    if (!can()) return;
    if (c.street) {
      editing.set(false);
      stops.setSource(id, { kind: "point", lon: c.lon, lat: c.lat, label: c.label });
    } else stops.choose(id, c);
  };
  const commit = (): void => {
    if (!untrack(() => editing.get())) return;
    const value = untrack(() => text.get());
    const s = untrack(() => stop.get());
    editing.set(false);
    dismissed.set(false);
    // Typed and put back (or the trip turned read only): the row stays as it was.
    if (!s || value === committedText(s)) return;
    if (!can()) {
      text.set(committedText(s));
      return;
    }
    stops.setSource(id, { kind: "place", query: value });
  };
  const choose = (): void => {
    const c = untrack(() => active.get()).find((x) => x.id === untrack(() => selected.get()));
    if (c) pick(c);
    else commit();
  };

  const field = new Input()
    .placeholder("City, address, pin or lat, lon")
    .grow()
    .minW(0)
    .bindEnabled(editable)
    .bindValue(text)
    .onInput((v) => {
      text.set(v);
      editing.set(true);
      dismissed.set(false);
    })
    .onEnter(() => {
      choose();
    })
    .onEscape(() => {
      dismissed.set(true);
    })
    .onKeys((k) => {
      if (k.kind !== "down") return;
      const dir = k.key === "ArrowDown" ? 1 : k.key === "ArrowUp" ? -1 : 0;
      const list = untrack(() => active.get());
      if (!dir || !list.length) return;
      k.preventDefault();
      const at = list.findIndex((c) => c.id === untrack(() => selected.get()));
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
    .bindEnabled(editable)
    .onClick(() => {
      if (can()) stops.remove(id);
    });

  const noteText = computed(() => {
    const s = stop.get();
    return s ? rowNote(s) : null;
  });
  const note = new Text("")
    .size(13)
    .bindText(computed(() => noteText.get() ?? ""))
    .bindVisible(computed(() => !editing.get() && noteText.get() !== null));
  // Waiting is dim; a row that needs the user is amber.
  note.own(
    effect(() => {
      const waiting = state.get() === "pending";
      untrack(() => note.foreground(waiting ? foregroundColor(0.6) : warningColor()));
    }),
  );

  const choiceList = placeList(choices, selected, pick).bindVisible(choicesOpen);

  const amber = computed(
    () => state.get() === "choose" || state.get() === "notFound" || state.get() === "missing",
  );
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
    .gap(1)
    .padY(1)
    .padX(2)
    .rounded(2)
    .relative()
    .reorderItem(id)
    .children([line, new Box().flexCol().gap(2).padL(INDENT_PX).children([note, choiceList])]);
  row.own(
    effect(() => {
      const on = amber.get();
      untrack(() => row.background(on ? warningColor(0.14) : null));
    }),
  );

  // The typing list floats on the desktop's menu layer, hung under the
  // field: drawn in the row it would sit under the rows and buttons that
  // follow it in some renderers, and be clipped by the panel. One popover
  // per opening; its rows follow the typed text.
  let popup: ReturnType<typeof openPopover> | null = null;
  const closePopup = (): void => {
    const open = popup;
    popup = null;
    open?.close();
  };
  row.own(
    effect(() => {
      const open = typingOpen.get();
      untrack(() => {
        if (!open) {
          closePopup();
          return;
        }
        if (popup) return;
        const environment = mountedEnvironmentOf(field);
        if (!environment) return;
        const at = row.measure();
        const left = at.left + INDENT_PX;
        const right = at.right - 2;
        const handle = openPopover(
          {
            anchor: { left, right, top: at.top, bottom: at.top + DROPDOWN_TOP_PX },
            // As wide as the field's column: a long name is cut short, not
            // spread over the map.
            content: new Box()
              .w(right - left)
              .background(windowColor())
              .child(placeList(typing, selected, pick)),
            placement: "bottom-start",
            band: "menu",
            keyboard: "opener",
            // A press in the field keeps typing; Escape is the field's.
            trigger: field,
            dismissOnEscape: false,
          },
          environment,
        );
        popup = handle;
        handle.onDismiss((reason) => {
          if (popup !== handle) return;
          popup = null;
          if (reason !== "close") dismissed.set(true);
        });
      });
    }),
  );
  row.own(closePopup);
  return row;
}

/**
 * A suggested street as a place to stop. With a number its ranges hold, it
 * is the address, labelled as an address lookup labels it ("199 Cow Hill
 * Rd, Clinton, CT"), so the row finds it again on another edition; else it
 * is a point on the street ("Cow Hill Rd, Clinton, CT"), as is a numbered
 * stretch in no town ("400 Westheimer Rd, TX 77077").
 */
function streetCandidate(s: StreetSuggestion): Candidate {
  const c: Candidate = {
    ...addressCandidate(s),
    listLabel: s.label,
    suggested: true,
    ...(s.dim ? { dim: true as const } : {}),
  };
  if (s.house !== null && s.town !== "") return c;
  // A stretch in no town has no "<label>, <town>" an address lookup finds
  // again: it stops at its point, named with its ZIP.
  if (s.house !== null) return { ...c, label: `${s.label}, ${s.detail}`, street: true };
  return { ...c, street: true };
}

/** A list of places to pick from, as tall as its rows (at most SUGGESTIONS). */
function placeList(
  places: ReadSignal<Candidate[]>,
  selected: Signal<string | null>,
  pick: (c: Candidate) => void,
): ListView<string> {
  const list = new ListView<string>()
    .bordered(true)
    // The field keeps the caret, and a press here is no row drag.
    .focusOnPress(false)
    .noDrag()
    .bindRows(
      computed(() =>
        places.get().map((c) => ({
          id: c.id,
          label: c.listLabel ?? c.label,
          detail: c.detail || undefined,
          muted: c.dim,
        })),
      ),
    )
    .bindValue(selected)
    .onChange((cid) => {
      const c = untrack(() => places.get()).find((x) => x.id === cid);
      if (c) pick(c);
    });
  list.own(
    effect(() => {
      const n = Math.min(places.get().length, SUGGESTIONS);
      untrack(() => list.h(n * SUGGESTION_ROW_PX + 4));
    }),
  );
  return list;
}

/**
 * Compare with (design 2026-11-22-atlas-time): another installed year the
 * trip is routed on beside the shown one. Shown only on a year's map with a
 * second year installed; a view, so a read-only peer may compare too.
 */
function compareRow(ctx: AtlasContext): Widget {
  const c = ctx.comparison;
  const entries = computed(() => [
    { value: "", label: "None" },
    ...ctx.compareOptions.get().map((id) => ({ value: id, label: editionById(id)?.label ?? id })),
  ]);
  const select = new Select([])
    .grow()
    .bindEntries(entries)
    .bindValue(
      computed(() => {
        const v = c.choice.get();
        return v && ctx.compareOptions.get().includes(v) ? v : "";
      }),
    )
    .onChange((v) => {
      c.choice.set(v === "" ? null : v);
    });
  return new Box()
    .flexRow()
    .items("center")
    .gap(8)
    .bindVisible(computed(() => ctx.compareOptions.get().length > 0))
    .children([new Text("Compare with").style("caption").flexNone(), select]);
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
    const error = d.error.get();
    if (error) return `Directions failed: ${error}`;
    const failure = d.failure.get();
    if (failure) return failure;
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
  const approx = new Text("")
    .style("caption")
    .bindText(computed(() => approximateText(ctx.plan.get(), d.objective.get()) ?? ""))
    .bindVisible(computed(() => approximateText(ctx.plan.get(), d.objective.get()) !== null));
  // Compare's second row and the difference (Atlas design § Comparing years).
  const compareText = compareLine(ctx.comparison, ctx.plan);
  const compared = new Text("")
    .bindText(compareText)
    .bindVisible(computed(() => compareText.get() !== ""));
  const box = new Box()
    .flexCol()
    .gap(2)
    .padX(8)
    .padY(5)
    .border(foregroundColor(0.25))
    .background(foregroundColor(0.04))
    .bindVisible(computed(() => lines.get() !== null))
    .children([
      line((l) => l.totals, true),
      line((l) => l.arrival),
      line((l) => l.fuel),
      approx,
      compared,
    ]);
  const message = new Text("")
    .size(13)
    .foreground(dangerColor())
    .bindText(status)
    .bindVisible(computed(() => status.get() !== ""));
  return new Box().flexCol().gap(6).children([box, message]);
}
