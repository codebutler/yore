// Atlas's Layers panel: which map the roads come from (Built-in highways,
// Detailed or a year on the timeline, with the edition card under it — the
// one place Atlas installs an edition), the streamed overlays, the Show
// switches (each with a line sample, so the list is also the map's legend)
// and the overlays' opacity. The switches are layers.ts's signals; the engine
// follows them. Sizes and install states come from the Atlas instance's disc
// statuses (disc-status.ts); a state not known yet reads "…".

import {
  Box,
  Button,
  Canvas,
  Checkbox,
  Frame,
  Segmented,
  Select,
  Sizing,
  Slider,
  Text,
  foregroundColor,
  type Color,
  type SegmentedOption,
  type Widget,
} from "../../../sdk/gui/toolkit.ts";
import {
  computed,
  effect,
  onCleanup,
  signal,
  untrack,
  type ReadSignal,
  type Signal,
} from "../../../sdk/std/signal.ts";
import { storage } from "../../../sdk/system/prefs/app-state.ts";
import { canvasPicture, recordPicture } from "../../../sdk/gui/canvas-surface.ts";
import { MODERN_YEAR, POI_KINDS, type PoiKind } from "../places/format.ts";
import { POI_MARKS, drawPoiMark } from "../places/marks.ts";
import { drawBizMark } from "../businesses/marks.ts";
import { BUSINESS_YEARS, SHOWN_YEARS_AFTER } from "../businesses/format.ts";
import { BORDER, HISTORY_STROKES, INKS, PIN_FLAG, SAMPLE_WIDTH } from "../map-inks.ts";
import { install } from "../../../sdk/system/packages.ts";
import type { AtlasContext } from "../context.ts";
import { EDITIONS, MISSING_EDITIONS } from "../catalog.ts";
import { OVERLAY_SOURCES, disableOverlay, overlayEnabled, setMapChoice } from "../data-source.ts";
import {
  YEAR_MAX,
  YEAR_MIN,
  choiceLabel,
  editionInEffect,
  shownEdition,
  type MapChoice,
  type MapKind,
} from "../map-choice.ts";
import {
  LAYERS_TRACK_PX,
  createYearCursor,
  editionCard,
  historyDrawYear,
  RAIL_AS_OF,
  RAIL_LAST_YEAR,
  timelineMarks,
  timelineScale,
  timelineSlots,
} from "../timeline.ts";
import { editionLine, type CityLabels, type DiscStatus } from "../layers.ts";
import { createCursorGuard } from "../play.ts";

interface SourceRow {
  id: string;
  label: string;
  sub?: string;
  builtin?: boolean;
}

export function buildLayersPanel(ctx: AtlasContext): Widget {
  // The Atlas instance's disc statuses (disc-status.ts): the catalog's
  // state and size of every row, and each current disc's routing marker.
  const discs = ctx.discs;
  const settled = (): void => {
    void discs.refresh();
    ctx.recheckEditionRouting();
    // A disc installed or updated: plans made on what was there are stale.
    ctx.directions.clearPlanCache();
  };

  const statusOf = (id: string) => computed(() => discs.status(id));
  const isInstalled = (st: DiscStatus | null) =>
    st !== null && (st.state === "current" || st.state === "stale");

  // ── Edition ──────────────────────────────────────────────────────
  // One place to pick the map: Built-in, Detailed or a year. The timeline's
  // cursor and the card follow the thumb live; the map, the trip (one "Year"
  // or "Map" edit) and the user's default change when it settles. Nothing
  // installs except the card's Install/Update (plan: Global Constraints).
  const edition = buildEditionSection(ctx, settled);

  // ── Overlays ─────────────────────────────────────────────────────
  // Whether each overlay is on and installed (the history rows read History's).
  const overlayOn = new Map<string, ReadSignal<boolean>>();
  const overlayRows = (OVERLAY_SOURCES as SourceRow[]).map((s) => {
    const status = statusOf(s.id);
    const on = signal(overlayEnabled(s.id));
    overlayOn.set(
      s.id,
      computed(() => on.get() && isInstalled(status.get())),
    );
    const check = new Checkbox(s.label)
      .grow()
      .minW(0)
      .bindChecked(computed(() => on.get() && isInstalled(status.get())))
      .bindEnabled(computed(() => isInstalled(status.get())))
      .onChange(() => {
        void ctx.engine.toggleOverlay(s.id).finally(() => {
          on.set(overlayEnabled(s.id));
          check.checked(overlayEnabled(s.id) && isInstalled(untrack(() => status.get())));
        });
      });
    const missing = computed(() => status.get()?.state === "missing");
    const button = new Button("Install")
      .look("ghost")
      .bindVisible(missing)
      .onClick(() => {
        // Installs (Setup wizard) and turns the overlay on. A flag left on
        // from a disc since removed would make the toggle turn it off.
        if (overlayEnabled(s.id)) disableOverlay(s.id);
        void ctx.engine.toggleOverlay(s.id).finally(() => {
          on.set(overlayEnabled(s.id));
          settled();
        });
      });
    return sourceRow(
      check,
      button,
      computed(() => editionLine(s, status.get())),
    );
  });

  // ── Show ─────────────────────────────────────────────────────────
  const L = ctx.layers;
  // Samples in the map's own inks (map-inks.ts). A switch the edition on
  // the map has nothing for is dimmed, with why on its tooltip.
  const W = SAMPLE_WIDTH;
  const show = [
    switchRow("Interstates", L.interstates, swatch(INKS.road, W.interstate), {
      on: computed(() => ctx.layerSupport.get().interstates),
      why: "This edition's roads don't mark Interstates; they all draw as Highways.",
    }),
    switchRow("Highways", L.highways, swatch(INKS.road, W.highway)),
    switchRow("Ferries", L.ferries, swatch(INKS.ferry, W.ferry, "dashed"), {
      on: computed(() => ctx.layerSupport.get().ferries),
      why: "This edition carries no ferry routes.",
    }),
    switchRow("State lines", L.stateLines, swatch(BORDER, W.border)),
    switchRow("Lakes & rivers", L.water, swatch(INKS.water, W.river)),
    cityLabelsRow(L.cityLabels),
    switchRow(
      computed(() => `Pushpins (${String(ctx.pins.get().length)})`),
      L.pins,
      swatch(PIN_FLAG, W.route),
    ),
    switchRow("Route", L.route, swatch(INKS.route, W.route)),
    switchRow("Scale bar", L.scaleBar, swatch(INKS.ink, W.border)),
    ...historyRows(ctx, overlayOn.get("atlas-history") ?? computed(() => false)),
  ];

  // ── Opacity ──────────────────────────────────────────────────────
  const percent = computed(() => Math.round(L.terrainOpacity.get() * 100));
  const opacity = new Box()
    .flexRow()
    .items("center")
    .gap(8)
    .children([
      new Text("Terrain").nowrap(),
      new Slider(
        untrack(() => percent.get()),
        0,
        100,
        5,
      )
        .ariaLabel("Terrain opacity")
        .grow()
        .minW(0)
        .bindValue(percent)
        .onInput((v) => {
          L.terrainOpacity.set(v / 100);
        }),
      new Text()
        .tabularNums()
        .nowrap()
        .w(36)
        .bindText(computed(() => `${String(percent.get())}%`)),
    ]);

  return new Box()
    .flexCol()
    .gap(10)
    .p(8)
    .grow()
    .minH(0)
    .scrollY()
    .children([
      section("Edition", edition),
      section("Overlays", overlayRows),
      section("Show", show),
      section(
        "Points of interest",
        poiRows(ctx, overlayOn.get("atlas-places") ?? computed(() => false)),
      ),
      section("Businesses", [
        businessRow(ctx, overlayOn.get("atlas-businesses") ?? computed(() => false)),
      ]),
      section("Opacity", [opacity]),
    ]);
}

/**
 * The Places disc's five POI switches, each with its map mark (places/
 * marks.ts, drawn by the same function the map uses). They apply while
 * Places is on in Overlays; on a year's map before 2021 the modern ones
 * (parks, rest areas, airports, campgrounds) do not draw, and say so
 * (spec ruling 10). Gas and lodging are not among them: no public-domain
 * source has them (Help says so).
 */
function poiRows(ctx: AtlasContext, placesOn: ReadSignal<boolean>): Widget[] {
  const L = ctx.layers;
  const old = computed(() => {
    const y = ctx.historyYear.get();
    return y !== null && y < MODERN_YEAR;
  });
  return POI_KINDS.map((kind) => {
    const modern = kind !== "historic";
    return switchRow(POI_MARKS[kind].label, L[kind], poiSwatch(kind), {
      on: computed(() => placesOn.get() && !(modern && old.get())),
      why: computed(() =>
        !placesOn.get()
          ? "Turn on Places in Overlays to see this."
          : `Points of interest are today's: a map before ${String(MODERN_YEAR)} shows its own landmarks.`,
      ),
    });
  });
}

/**
 * The Businesses disc's switch (spec ruling 7): it applies while Businesses
 * is on in Overlays and the map is a year's, from the first listing year to
 * SHOWN_YEARS_AFTER past the last; otherwise it says why.
 */
function businessRow(ctx: AtlasContext, on: ReadSignal<boolean>): Widget {
  const first = BUSINESS_YEARS[0];
  const last = BUSINESS_YEARS[BUSINESS_YEARS.length - 1] ?? first;
  const inRange = computed(() => {
    const y = ctx.historyYear.get();
    return y !== null && y >= first && y <= last + SHOWN_YEARS_AFTER;
  });
  const canvas = new Canvas().w(22).h(14).flexNone();
  canvasPicture(
    canvas,
    recordPicture(22, 14, (p) => {
      drawBizMark(p, 0, 6, 7);
      drawBizMark(p, 2, 11, 7);
      drawBizMark(p, 4, 16, 7);
    }),
  );
  return switchRow("Business listings", ctx.layers.businesses, canvas, {
    on: computed(() => on.get() && inRange.get()),
    why: computed(() =>
      !on.get()
        ? "Turn on Businesses in Overlays to see this."
        : `Listings are from ${String(first)}–${String(last)}: choose a year from ${String(first)} to ${String(last + SHOWN_YEARS_AFTER)} on the timeline.`,
    ),
  });
}

/** A POI's legend sample: its map mark, drawn by the map's own function. */
function poiSwatch(kind: PoiKind): Widget {
  const canvas = new Canvas().w(22).h(14).flexNone();
  canvasPicture(
    canvas,
    recordPicture(22, 14, (p) => {
      drawPoiMark(p, kind, 11, 7);
    }),
  );
  return canvas;
}

/** The three maps the Edition section picks between. */
const MAP_KINDS: readonly SegmentedOption<MapKind>[] = [
  { value: "base", label: "Built-in" },
  { value: "detailed", label: "Detailed" },
  { value: "year", label: "By year" },
];

/** The timeline's axis (phase 0 catalog): fixed for the life of the panel. */
const SLOTS = timelineSlots(EDITIONS, MISSING_EDITIONS);

/**
 * The Edition section: the map kind, and under "By year" the cursor year,
 * the timeline and the card. `settled` reads the disc statuses again after
 * the card installs or updates a disc.
 */
function buildEditionSection(ctx: AtlasContext, settled: () => void): Widget[] {
  const discs = ctx.discs;
  const editable = ctx.trip.editable;
  const debug = storage.getBool("yore.atlas.timelineDebug");
  const tdbg = (...a: unknown[]): void => {
    if (debug) console.debug("[atlas-timeline]", ...a);
  };

  /** Puts a choice on the map: it is the trip's (one labelled edit) and the
   *  user's default; the map follows without installing anything. */
  const commit = (next: MapChoice): boolean => {
    const prev = untrack(() => ctx.mapChoice.get());
    if (prev.map === next.map && prev.year === next.year) return true;
    // A read-only trip keeps the map it was given (its controls are disabled).
    if (!untrack(() => editable.get())) return false;
    ctx.mapChoice.set(next);
    setMapChoice(next);
    ctx.trip.edited(choiceLabel(prev, next), "map");
    if (debug && next.map === "year") {
      const status = (id: string) => untrack(() => discs.status(id));
      tdbg(
        "settle",
        next.year,
        "in effect",
        editionInEffect(next, discs.published),
        "shown",
        shownEdition(next, (id) => status(id)?.state === "current", discs.published),
      );
    }
    void ctx.engine.showChoice(next, { install: false }).finally(() => {
      // The note follows what the map now shows (an older edition, or none).
      ctx.trip.mapShown();
    });
    return true;
  };

  const cursor = createYearCursor({
    start: untrack(() => ctx.mapChoice.get()).year,
    commit,
  });
  // Undo, a peer or a trip opening moves the choice: the cursor follows.
  effect(() => {
    const year = ctx.mapChoice.get().year;
    untrack(() => {
      cursor.reset(year);
      ctx.liveYear.set(null);
    });
  });
  // A panel closed mid-drag leaves no live year behind.
  onCleanup(() => {
    ctx.liveYear.set(null);
  });
  const kind = computed(() => ctx.mapChoice.get().map);
  const byYear = computed(() => kind.get() === "year");

  const kinds = new Segmented<MapKind>(MAP_KINDS, { variant: "pill" })
    .ariaLabel("Map")
    .bindValue(kind)
    .bindEnabled(editable)
    .onChange((map) => {
      commit({ map, year: untrack(() => ctx.mapChoice.get()).year });
    });

  // While Play runs, the cursor shows the year it plays (nothing written);
  // when it stops, the cursor is back on its own year.
  const play = ctx.play;
  const cursorYear = computed(() => play.year.get() ?? cursor.year.get());
  const yearLabel = new Text()
    .style("heading3")
    .tabularNums()
    .grow()
    .minW(0)
    .bindText(computed(() => String(cursorYear.get())));
  // Play: steps the map through the installed years, re-routing each; a
  // view, not an edit (play.ts). One control, at the end of the year row.
  const playButton = new Button()
    .look("tool")
    .icon("play")
    .ariaLabel("Drive the year")
    .bindTooltip(
      computed(() => {
        if (play.playing.get()) return "Stop driving the year";
        const why = ctx.playBlocked.get();
        return why === null ? "Drive the year" : `Drive the year — ${why}`;
      }),
    )
    .bindEnabled(computed(() => play.playing.get() || ctx.playBlocked.get() === null))
    .onClick(() => {
      if (untrack(() => play.playing.get())) play.stop("button");
      else play.start();
    });
  effect(() => {
    playButton.icon(play.playing.get() ? "pause" : "play");
  });
  const yearRow = new Box()
    .flexRow()
    .items("center")
    .gap(6)
    .bindVisible(byYear)
    .children([yearLabel, playButton]);

  const marks = computed(() =>
    timelineMarks((id) => {
      const st = discs.status(id);
      return st !== null && (st.state === "current" || st.state === "stale");
    }),
  );
  const slider = new Slider(
    untrack(() => cursor.year.get()),
    YEAR_MIN,
    YEAR_MAX,
    1,
  )
    // min and max are set by the constructor, before the scale (Slider).
    .valueScale(timelineScale(SLOTS))
    .ariaLabel("Year")
    // Fills the panel; never narrower than the width its labels were
    // measured on (timeline.test.ts).
    .widthSizing(Sizing.fill({ min: LAYERS_TRACK_PX }))
    .bindMarks(marks)
    .bindValue(cursorYear)
    .bindVisible(byYear)
    .bindEnabled(editable)
    .onInput((y, cause) => {
      if (!guard.input(y, cause)) return;
      cursor.input(y);
      // The history layers follow the thumb (view.ts), nothing written.
      ctx.liveYear.set(y);
    })
    .onChange((y, cause) => {
      if (!guard.settle(y, cause)) return;
      // Commit first, then let the settled choice take over from the live year.
      cursor.settle(y);
      ctx.liveYear.set(null);
    });
  // A move stops Play (play.ts): a pointer gesture goes on as the user's (its
  // release settles normally); a key that stopped it is consumed, and the
  // thumb goes back to the trip's year.
  const guard = createCursorGuard(play, () => {
    slider.value(untrack(() => cursor.year.get()));
  });
  onCleanup(() => {
    guard.dispose();
  });

  // ── The card: what the cursor's year means ──
  const shown = computed((): MapChoice => {
    const c = ctx.mapChoice.get();
    return c.map === "year" ? { map: "year", year: cursorYear.get() } : c;
  });
  const card = computed(() => editionCard(shown.get(), (id) => discs.status(id)));
  const line = (text: ReadSignal<string | null>, dim = 0.6): Text =>
    new Text()
      .size(13)
      .foreground(foregroundColor(dim))
      .bindText(computed(() => text.get() ?? ""))
      .bindVisible(computed(() => text.get() !== null));
  const detailLine = computed(() => {
    const c = card.get();
    const parts = [c.supports, c.size].filter((p): p is string => p !== null);
    return parts.length > 0 ? parts.join(" · ") : null;
  });
  const installButton = new Button()
    .look("ghost")
    .bindText(computed(() => card.get().action ?? ""))
    .bindVisible(computed(() => card.get().action !== null))
    .bindEnabled(editable)
    .onClick(() => {
      const action = untrack(() => card.get().action);
      const c = untrack(() => shown.get());
      // The disc the card describes, looked up now (the catalog may have
      // landed since the card was drawn).
      const id = c.map === "base" ? null : editionInEffect(c, discs.published);
      if (action === null || id === null) return;
      void runInstall(action, id, c);
    });
  /** Installs (or updates) the card's disc, then puts its choice on the
   *  map: the one place in Atlas that installs an edition. */
  const runInstall = async (action: "Install" | "Update", id: string, c: MapChoice) => {
    try {
      tdbg(action.toLowerCase(), id, JSON.stringify(c));
      if (action === "Update" && !(await install(id))) return;
      if (!(await ctx.engine.showChoice(c, { install: true }))) return;
      const prev = untrack(() => ctx.mapChoice.get());
      if (prev.map !== c.map || prev.year !== c.year) {
        if (c.map === "year") {
          cursor.reset(c.year);
          ctx.liveYear.set(null);
        }
        commit(c);
      }
    } catch (err: unknown) {
      console.warn(`atlas: ${id} install failed`, err);
    } finally {
      // The note follows whatever the map now shows (a failed read leaves
      // a year road-less).
      ctx.trip.mapShown();
      settled();
    }
  };
  const cardFrame = new Frame()
    .look("panel")
    .gap(2)
    .children([
      new Text().style("bold").bindText(computed(() => card.get().heading)),
      line(computed(() => card.get().cursor)),
      line(detailLine),
      new Box()
        .flexRow()
        .items("center")
        .bindVisible(computed(() => card.get().action !== null))
        .child(installButton),
      line(computed(() => card.get().unavailable)),
      line(computed(() => card.get().onMap)),
      line(computed(() => card.get().overlays)),
      line(computed(() => card.get().note)),
    ]);

  return [kinds, yearRow, slider, cardFrame];
}

function section(title: string, rows: Widget[]): Box {
  return new Box()
    .flexCol()
    .gap(6)
    .children([new Text(title).style("section"), ...rows]);
}

/** A source: its control and Install button on one line, the source and
 *  state under the label. */
function sourceRow(
  control: Widget,
  button: Button,
  line: ReturnType<typeof computed<string>>,
): Box {
  return new Box()
    .flexCol()
    .gap(1)
    .children([
      new Box().flexRow().items("center").gap(6).children([control, button]),
      new Text().size(13).mL(22).ellipsis().foreground(foregroundColor(0.6)).bindText(line),
    ]);
}

/** A line sample: what the switch's layer looks like on the map. */
function swatch(color: Color, width: number, pattern: "solid" | "dashed" = "solid"): Box {
  return new Box().w(22).h(0).flexNone().borderTop(color, width, pattern);
}

/** The history disc's six Show rows, in the map's own inks. They apply only
 *  while History is on in Overlays and the map is By year, and say which
 *  is missing when dimmed. */
function historyRows(ctx: AtlasContext, historyOn: ReadSignal<boolean>): Widget[] {
  const L = ctx.layers;
  const S = HISTORY_STROKES;
  const byYear = computed(() => ctx.mapChoice.get().map === "year");
  const applies = {
    on: computed(() => historyOn.get() && byYear.get()),
    why: computed(() =>
      historyOn.get()
        ? "History layers show on a year's map."
        : "Turn on History in Overlays to see this.",
    ),
  };
  return [
    switchRow("Railroads 1830–1916", L.rail, swatch(INKS.rail, S.rail.width), applies),
    switchRow("Canals", L.canals, swatch(INKS.canal, S.canal.width, "dashed"), applies),
    switchRow("Steamboat rivers", L.steamboats, swatch(INKS.steamboat, S.steamboat.width), applies),
    switchRow(
      "Historic counties",
      L.historicCounties,
      swatch(INKS.historyCounty, S.historyCounty.width),
      applies,
    ),
    switchRow("Former places", L.formerPlaces, dotSwatch(INKS.formerPlace), applies),
    switchRow(
      "Interstates by year",
      L.interstatesByYear,
      swatch(INKS.interstateHistory, S.interstateOpen.width),
      applies,
    ),
    // The railroad data ends in 1916: after it the same lines keep drawing.
    new Text(RAIL_AS_OF)
      .size(13)
      .foreground(foregroundColor(0.6))
      .bindVisible(
        computed(() => {
          const year = historyDrawYear(
            ctx.mapChoice.get(),
            ctx.play.year.get(),
            ctx.liveYear.get(),
          );
          return historyOn.get() && year !== null && year > RAIL_LAST_YEAR;
        }),
      ),
  ];
}

/** A dot sample (a former place), in a line sample's box. */
function dotSwatch(color: Color): Box {
  const d = 2 * HISTORY_STROKES.formerPlace.radius;
  return new Box()
    .w(22)
    .flexNone()
    .flexRow()
    .justify("center")
    .child(
      new Box()
        .w(d)
        .h(d)
        .flexNone()
        .rounded(d / 2)
        .background(color),
    );
}

function switchRow(
  label: string | ReturnType<typeof computed<string>>,
  value: Signal<boolean>,
  sample: Widget,
  applies?: { on: ReadSignal<boolean>; why: string | ReadSignal<string> },
): Box {
  const check = new Checkbox(typeof label === "string" ? label : "")
    .grow()
    .minW(0)
    .bindChecked(value)
    .onChange((on) => {
      value.set(on);
    });
  if (typeof label !== "string") check.bindText(label);
  const row = new Box().flexRow().items("center").gap(8).children([check, sample]);
  if (applies) {
    check.bindEnabled(applies.on);
    row.bindOpacity(computed(() => (applies.on.get() ? 1 : 0.5)));
    const why = applies.why;
    row.bindTooltip(
      computed(() => (applies.on.get() ? "" : typeof why === "string" ? why : why.get())),
    );
  }
  return row;
}

function cityLabelsRow(value: Signal<CityLabels>): Box {
  return new Box()
    .flexRow()
    .items("center")
    .gap(8)
    .children([
      new Text("City labels").grow().minW(0),
      new Select([
        { value: "major", label: "Major" },
        { value: "all", label: "All" },
        { value: "off", label: "Off" },
      ])
        .ariaLabel("City labels")
        .bindValue(value)
        .onChange((v) => {
          value.set(v as CityLabels);
        }),
    ]);
}
