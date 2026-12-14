// Atlas's Layers panel (plan 2026-11-24-atlas-layers-tree): a Map row —
// `Map: [1999 TIGER/Line ▾] [◀] [▶]` — over one checkbox tree of every map
// feature, each row with its legend sample drawn by the map's own inks and
// marks. The tree's rows and what a check means are layers-tree.ts's; the
// drop-down's rows and the year steps are map-picker.ts's. Play is the
// window's Play Years command (view.ts), not a control here.

import {
  Box,
  Button,
  Icon,
  Menu,
  Select,
  Text,
  Tree,
  foregroundColor,
  inputColor,
  type Widget,
} from "../../../sdk/gui/toolkit.ts";
import { openContextMenu } from "../../../sdk/gui/menu.ts";
import { treeCheckTargets } from "../../../sdk/gui/lists.ts";
import { environmentOf } from "../../../sdk/gui/environment.ts";
import { Dash, Paint } from "../../../sdk/gui/drawing.ts";
import type { Color } from "../../../sdk/std/color.ts";
import { computed, effect, signal, untrack, type Signal } from "../../../sdk/std/signal.ts";
import { storage } from "../../../sdk/system/prefs/app-state.ts";
import { recordPicture } from "../../../sdk/gui/canvas-surface.ts";
import { POI_KINDS } from "../places/format.ts";
import { drawPoiMark } from "../places/marks.ts";
import { drawBizMark } from "../businesses/marks.ts";
import { BORDER, FERRY_DASH, HISTORY_STROKES, INKS, PIN_FLAG, SAMPLE_WIDTH } from "../map-inks.ts";
import { install } from "../../../sdk/system/packages.ts";
import { customDialog } from "../../../sdk/system/dialog.ts";
import type { AtlasContext } from "../context.ts";
import { OVERLAY_SOURCES, disableOverlay, overlayEnabled, setMapChoice } from "../data-source.ts";
import { choiceLabel, type MapChoice } from "../map-choice.ts";
import { editionsOf, isRegionalMap, REGIONS } from "../catalog.ts";
import { editionCard } from "../timeline.ts";
import type { LayerValues } from "../layers.ts";
import {
  DEFAULT_OPEN,
  applyCheck,
  layersTree,
  type DiscId,
  type LayersTreeInput,
} from "../layers-tree.ts";
import { choiceOfValue, mapEntries, mapValue, pickAction, stepYear } from "../map-picker.ts";

/** Where the open branches are kept (a JSON list of row ids). */
const OPEN_KEY = "yore.atlas.layersOpen";

/** The terrain opacities its row's menu offers. */
const OPACITIES = [0.25, 0.4, 0.6, 0.8, 1] as const;

export function buildLayersPanel(ctx: AtlasContext): Widget {
  const discs = ctx.discs;
  const L = ctx.layers;
  const editable = ctx.trip.editable;
  const debug = storage.getBool("yore.atlas.timelineDebug");
  const tdbg = (...a: unknown[]): void => {
    if (debug) console.debug("[atlas-timeline]", ...a);
  };
  /** After an install or update: plans made on what was there are stale. */
  const settled = (): void => {
    void discs.refresh();
    ctx.recheckEditionRouting();
    ctx.directions.clearPlanCache();
  };

  // ── The Map row ──────────────────────────────────────────────────
  /** Puts a choice on the map: the trip's (one labelled edit) and the
   *  user's default; the map follows without installing anything. */
  const commit = (next: MapChoice): boolean => {
    const prev = untrack(() => ctx.mapChoice.get());
    if (
      prev.map === next.map &&
      prev.year === next.year &&
      prev.edition === next.edition &&
      prev.region === next.region
    )
      return true;
    // A read-only trip keeps the map it was given (its controls are disabled).
    if (!untrack(() => editable.get())) return false;
    ctx.mapChoice.set(next);
    setMapChoice(next);
    ctx.trip.edited(choiceLabel(prev, next), "map");
    tdbg("map", JSON.stringify(next));
    void ctx.engine.showChoice(next, { install: false }).finally(() => {
      ctx.trip.mapShown();
    });
    return true;
  };
  /** A pick in the drop-down: a disc that is not here (or is out of date)
   *  installs first, as the edition card's Install/Update did. */
  const pick = async (next: MapChoice): Promise<void> => {
    const todo = pickAction(next, (id) => discs.status(id), discs.published);
    if (todo === null) {
      commit(next);
      return;
    }
    try {
      tdbg(todo.action.toLowerCase(), todo.id, JSON.stringify(next));
      if (todo.action === "Update" && !(await install(todo.id))) return;
      const shown = await ctx.engine.showChoice(next, { install: true });
      if (shown) commit(shown);
    } catch (err: unknown) {
      console.warn(`atlas: ${todo.id} install failed`, err);
    } finally {
      ctx.trip.mapShown();
      settled();
      // A cancelled Setup leaves the map where it was: the drop-down follows.
      const current = untrack(() => ctx.mapChoice.get());
      regionChoice.value(current.region ?? "us");
      mapSelect.value(mapValue(current));
    }
  };

  // While Play runs the drop-down shows the year it plays (nothing written).
  const shownChoice = computed((): MapChoice => {
    const c = ctx.mapChoice.get();
    const playing = ctx.play.year.get();
    return playing === null ? c : { ...c, map: "year", year: playing };
  });
  const entries = computed(() => {
    discs.statuses.get(); // follows installs
    return mapEntries(shownChoice.get(), (id) => discs.status(id));
  });
  const card = computed(() => editionCard(shownChoice.get(), (id) => discs.status(id)));
  const cardText = computed(() => {
    const c = card.get();
    const action = c.action === null ? null : `${c.action}: pick it in this list.`;
    return [
      c.heading,
      c.cursor,
      [c.supports, c.size].filter((p) => p !== null).join(" · ") || null,
      action,
      c.unavailable,
      c.onMap,
      c.overlays,
      c.note,
      c.sourceNotice ?? null,
    ]
      .filter((l): l is string => l !== null && l !== "")
      .join("\n");
  });
  const mapSelect = new Select()
    .ariaLabel("Map")
    .grow()
    .minW(0)
    .bindEntries(entries)
    .bindValue(computed(() => mapValue(shownChoice.get())))
    .bindEnabled(editable)
    .bindTooltip(cardText)
    // A pick of the map already shown still installs it when its disc is
    // not here (◀/▶ step onto a year without installing).
    .onPick((value) => {
      const current = untrack(() => ctx.mapChoice.get());
      void pick(choiceOfValue(value, current.year, current.region));
    });
  const stepButton = (dir: -1 | 1): Button =>
    // Bordered buttons with a glyph (the mockup's ◀ ▶), not borderless tools.
    new Button()
      .look("standard")
      .minW(0)
      .padX(4)
      .child(new Icon(dir < 0 ? "chevron-left" : "chevron-right"))
      .ariaLabel(dir < 0 ? "Previous year" : "Next year")
      .tooltip(dir < 0 ? "Previous year" : "Next year")
      .bindEnabled(computed(() => editable.get() && stepYear(ctx.mapChoice.get(), dir) !== null))
      .onClick(() => {
        const next = stepYear(
          untrack(() => ctx.mapChoice.get()),
          dir,
        );
        if (next) commit(next);
      });
  const regionChoice = new Select()
    .ariaLabel("Region")
    .entries(Object.entries(REGIONS).map(([value, { label }]) => ({ value, label })))
    .bindValue(computed(() => ctx.mapChoice.get().region ?? "us"))
    .bindEnabled(editable)
    .onPick((value) => {
      const currentYear = untrack(() => ctx.mapChoice.get().year);
      if (!isRegionalMap(value)) {
        void pick({ map: "base", year: currentYear });
        return;
      }
      const regional = editionsOf(value);
      const target =
        [...regional].reverse().find((e) => {
          const st = untrack(() => discs.status(e.id));
          return st !== null && (st.state === "current" || st.state === "stale");
        }) ?? regional.at(-1);
      void pick({ map: "year", year: target?.year ?? currentYear, region: value });
    });
  const details = new Button("Map details…").onClick(() => {
    const body = new Box()
      .role("group")
      .ariaLabel("Edition information")
      .tabIndex(0)
      .grow()
      .minH(0)
      .scrollY()
      .child(new Text(cardText.get()).preWrap());
    customDialog({
      title: "Map details",
      body,
      parent: ctx.window,
      initialFocus: body,
      growBody: true,
      resize: { width: 500, height: 320, minWidth: 260, minHeight: 180 },
      cancel: false,
    });
  });
  const regionRow = new Box()
    .flexRow()
    .gap(4)
    .children([new Text("Region:"), regionChoice.minW(0), details]);
  const mapRow = new Box()
    .flexRow()
    .items("center")
    .gap(4)
    .children([new Text("Map:").nowrap().mR(2), mapSelect, stepButton(-1), stepButton(1)]);

  // ── The tree ─────────────────────────────────────────────────────
  // Whether each overlay is switched on (data-source.ts keeps the flag); read
  // again after each toggle settles.
  const overlayOn = new Map<DiscId, Signal<boolean>>(
    OVERLAY_SOURCES.map((s) => [s.id as DiscId, signal(overlayEnabled(s.id))]),
  );
  const onOf = (id: DiscId): boolean => overlayOn.get(id)?.get() ?? false;
  const legends = buildLegends();
  const input = computed((): LayersTreeInput => {
    discs.statuses.get();
    const overlay = (id: DiscId) => ({ on: onOf(id), status: discs.status(id) });
    return {
      region: ctx.mapChoice.get().region,
      values: {
        interstates: L.interstates.get(),
        highways: L.highways.get(),
        ferries: L.ferries.get(),
        stateLines: L.stateLines.get(),
        water: L.water.get(),
        cityLabels: L.cityLabels.get(),
        pins: L.pins.get(),
        route: L.route.get(),
        scaleBar: L.scaleBar.get(),
        terrainOpacity: L.terrainOpacity.get(),
        topoOpacity: L.topoOpacity.get(),
        editionRail: L.editionRail.get(),
        rail: L.rail.get(),
        japanRail: L.japanRail.get(),
        japanStations: L.japanStations.get(),
        japanExpressways: L.japanExpressways.get(),
        japanMunicipalities: L.japanMunicipalities.get(),
        canals: L.canals.get(),
        steamboats: L.steamboats.get(),
        historicCounties: L.historicCounties.get(),
        formerPlaces: L.formerPlaces.get(),
        interstatesByYear: L.interstatesByYear.get(),
        parks: L.parks.get(),
        restAreas: L.restAreas.get(),
        airports: L.airports.get(),
        campgrounds: L.campgrounds.get(),
        historic: L.historic.get(),
        businesses: L.businesses.get(),
      },
      overlays: {
        "atlas-terrain": overlay("atlas-terrain"),
        "atlas-topo": overlay("atlas-topo"),
        "atlas-hydro": overlay("atlas-hydro"),
        "atlas-japan-history": overlay("atlas-japan-history"),
        "atlas-history": overlay("atlas-history"),
        "atlas-places": overlay("atlas-places"),
        "atlas-businesses": overlay("atlas-businesses"),
      },
      pins: ctx.pins.get().length,
      byYear: ctx.mapChoice.get().map === "year",
      year: ctx.historyYear.get(),
      support: ctx.layerSupport.get(),
      legend: (id) => legends.get(id),
    };
  });

  /** Turns an overlay on or off (or installs its disc: the Setup wizard),
   *  then reads its flag again. */
  const setOverlay = (id: DiscId, on: boolean, installing: boolean): void => {
    // A flag left on from a disc since removed would make the toggle turn it off.
    if (installing && overlayEnabled(id)) disableOverlay(id);
    else if (overlayEnabled(id) === on) return;
    void ctx.engine.toggleOverlay(id).finally(() => {
      overlayOn.get(id)?.set(overlayEnabled(id));
      if (installing) settled();
    });
  };

  // A sunken white field, as the period's tree controls were.
  const tree = new Tree()
    .grow()
    .minH(0)
    .background(inputColor())
    .border(foregroundColor(0.3))
    .ariaLabel("Map features")
    .nodes(untrack(() => layersTree(input.get())))
    .onCheck((id, checked) => {
      const now = untrack(() => input.get());
      // A group stands for its rows: checking it sets each of them.
      const ids = treeCheckTargets(layersTree(now), id);
      if (ids.length === 0) return;
      const effectOf = applyCheck(now, ids, checked, id);
      for (const [key, value] of Object.entries(effectOf.set) as [
        keyof LayerValues,
        LayerValues[keyof LayerValues],
      ][])
        (L[key] as Signal<typeof value>).set(value);
      for (const [disc, on] of effectOf.overlays) setOverlay(disc, on, false);
      for (const disc of effectOf.install) setOverlay(disc, true, true);
    })
    .onContext(({ id, x, y }) => {
      if (id !== "atlas-terrain" && id !== "atlas-topo") return;
      const target = id === "atlas-topo" ? L.topoOpacity : L.terrainOpacity;
      const heading = id === "atlas-topo" ? "Historical topo opacity" : "Terrain opacity";
      const now = untrack(() => target.get());
      const menu = new Menu().replaceItems([
        new Menu(heading).header(),
        ...OPACITIES.map((o) =>
          new Menu(`${String(Math.round(o * 100))}%`)
            .indicator("radio")
            .checked(Math.abs(now - o) < 0.01)
            .onClick(() => {
              target.set(o);
            }),
        ),
      ]);
      openContextMenu(x, y, menu, environmentOf(tree));
    });
  effect(() => {
    const nodes = layersTree(input.get());
    untrack(() => tree.nodes(nodes));
  });

  // Which branches are open, kept across launches.
  const open = signal<readonly string[]>(loadOpen());
  effect(() => {
    const ids = open.get();
    untrack(() => tree.expanded(ids));
  });
  tree.onToggle((id, expanded) => {
    const now = untrack(() => open.get());
    const next = expanded ? [...now.filter((x) => x !== id), id] : now.filter((x) => x !== id);
    open.set(next);
    storage.set(OPEN_KEY, JSON.stringify(next));
  });

  const note = new Text().size(13).foreground(foregroundColor(0.6));
  effect(() => {
    note.text(
      card.get().sourceNotice ??
        "Checking a grey row opens Setup. The arrows step through the years.",
    );
  });
  return new Box().flexCol().gap(8).p(8).grow().minH(0).children([regionRow, mapRow, tree, note]);
}

function loadOpen(): readonly string[] {
  const raw = storage.get(OPEN_KEY);
  if (raw === null) return DEFAULT_OPEN;
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : DEFAULT_OPEN;
  } catch {
    return DEFAULT_OPEN;
  }
}

const LW = 22;
const LH = 14;

/** A line sample: what the row's layer looks like on the map. */
function line(color: Color, width: number, dash?: readonly number[]) {
  return recordPicture(LW, LH, (p) => {
    const paint = new Paint().color(color).stroke(width);
    if (dash) paint.pathEffect(new Dash([...dash]));
    p.drawLine(1, LH / 2, LW - 1, LH / 2, paint);
  });
}

/** Every row's legend sample, recorded once per panel in the map's inks
 *  and by the map's own mark functions. */
function buildLegends(): Map<string, ReturnType<typeof recordPicture>> {
  const W = SAMPLE_WIDTH;
  const S = HISTORY_STROKES;
  const legends = new Map<string, ReturnType<typeof recordPicture>>([
    ["interstates", line(INKS.road, W.interstate)],
    ["highways", line(INKS.road, W.highway)],
    ["ferries", line(INKS.ferry, W.ferry, FERRY_DASH)],
    ["stateLines", line(BORDER, W.border)],
    ["water", line(INKS.water, W.river)],
    ["atlas-hydro", line(INKS.water, W.river - 1)],
    ["rail", line(INKS.rail, S.rail.width)],
    ["canals", line(INKS.canal, S.canal.width, S.canal.dash)],
    ["steamboats", line(INKS.steamboat, S.steamboat.width)],
    ["historicCounties", line(INKS.historyCounty, S.historyCounty.width)],
    ["interstatesByYear", line(INKS.interstateHistory, S.interstateOpen.width)],
    [
      "formerPlaces",
      recordPicture(LW, LH, (p) => {
        p.drawCircle(LW / 2, LH / 2, S.formerPlace.radius, new Paint().color(INKS.formerPlace));
      }),
    ],
    [
      "businesses",
      recordPicture(LW, LH, (p) => {
        drawBizMark(p, 0, 6, 7);
        drawBizMark(p, 2, 11, 7);
        drawBizMark(p, 4, 16, 7);
      }),
    ],
    ["pins", line(PIN_FLAG, W.route)],
    ["route", line(INKS.route, W.route)],
    ["scaleBar", line(INKS.ink, W.border)],
  ]);
  for (const kind of POI_KINDS)
    legends.set(
      kind,
      recordPicture(LW, LH, (p) => {
        drawPoiMark(p, kind, LW / 2, LH / 2);
      }),
    );
  return legends;
}
