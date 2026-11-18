// Atlas's Layers panel: which road edition the map draws (a radio list over
// ROAD_SOURCES with each one's source and size or install state, and an
// inline Install), the streamed overlays, the Show switches (each with a
// line sample, so the list is also the map's legend) and the overlays'
// opacity. The switches are layers.ts's signals; the engine follows them.
// Sizes and install states come from the package catalog (packages()); a
// state not known yet reads "…".

import {
  Box,
  Button,
  Checkbox,
  Radio,
  Select,
  Slider,
  Text,
  foregroundColor,
  type Color,
  type Widget,
} from "../../../sdk/gui/toolkit.ts";
import {
  computed,
  signal,
  untrack,
  type ReadSignal,
  type Signal,
} from "../../../sdk/std/signal.ts";
import { BORDER, INKS, PIN_FLAG, SAMPLE_WIDTH } from "../map-inks.ts";
import { install, packages } from "../../../sdk/system/packages.ts";
import type { AtlasContext } from "../context.ts";
import {
  OVERLAY_SOURCES,
  ROAD_SOURCES,
  disableOverlay,
  discMeta,
  overlayEnabled,
  setMapChoice,
} from "../data-source.ts";
import { choiceFromEdition, choiceLabel } from "../map-choice.ts";
import {
  asksDirections,
  editionLine,
  hasDirectionsData,
  type CityLabels,
  type DiscStatus,
} from "../layers.ts";
import type { JsonValue } from "../../../sdk/std/json-value.ts";

interface SourceRow {
  id: string;
  label: string;
  sub?: string;
  builtin?: boolean;
}

/** The edition radios' set (Atlas has one window and one Layers panel). */
const EDITION_GROUP = "atlas-edition";

export function buildLayersPanel(ctx: AtlasContext): Widget {
  const statuses = signal<ReadonlyMap<string, DiscStatus> | null>(null);
  let refreshing = 0;

  /** Asks the catalog what is installed, then reads each current disc's
   *  meta for routing data. Only a disc whose version is current is
   *  mounted: a stale one would open the Setup wizard. */
  const refresh = async (): Promise<void> => {
    const ticket = ++refreshing;
    const ids = new Set([...ROAD_SOURCES, ...OVERLAY_SOURCES].map((s) => s.id));
    let rows;
    try {
      rows = await packages();
    } catch (err) {
      console.warn("atlas: the package catalog could not be read", err);
      return;
    }
    if (ticket !== refreshing) return;
    const next = new Map<string, DiscStatus>();
    for (const p of rows)
      if (ids.has(p.id))
        next.set(p.id, { state: p.state, bytes: p.bytes, unavailableReason: p.unavailableReason });
    statuses.set(next);
    for (const s of ROAD_SOURCES as SourceRow[]) {
      const st = next.get(s.id);
      if (!st || st.state !== "current" || !asksDirections(s.id)) continue;
      try {
        const meta = (await discMeta(s.id)) as JsonValue;
        if (ticket !== refreshing) return;
        const updated = new Map(untrack(() => statuses.get()) ?? next);
        updated.set(s.id, { ...st, directions: hasDirectionsData(meta) });
        statuses.set(updated);
      } catch (err) {
        console.warn(`atlas: ${s.id} meta could not be read`, err);
      }
    }
  };
  void refresh();
  const settled = (): void => {
    void refresh();
    ctx.recheckEditionRouting();
  };

  const statusOf = (id: string) => computed(() => statuses.get()?.get(id) ?? null);
  const isInstalled = (st: DiscStatus | null) =>
    st !== null && (st.state === "current" || st.state === "stale");

  // ── Edition ──────────────────────────────────────────────────────
  // A user's pick may install the disc; once it is on the map it is the
  // trip's map (one "Map" or "Year" edit) and their default.
  const pickEdition = async (id: string): Promise<void> => {
    const prev = untrack(() => ctx.mapChoice.get());
    const next = choiceFromEdition(id, prev.year);
    // The pick may install the edition in effect (Setup); false when it was
    // cancelled, failed or superseded.
    if (!(await ctx.engine.showChoice(next, { install: true }))) return;
    // A read-only trip keeps the map it was given (its radios are disabled).
    if (!untrack(() => ctx.trip.editable.get())) return;
    // The pick is the user's default either way.
    setMapChoice(next);
    if (next.map === prev.map && next.year === prev.year) {
      // The trip's own map, now here (its disc was just installed): the
      // trip is unchanged, only its note follows the map.
      ctx.trip.mapShown();
      return;
    }
    ctx.mapChoice.set(next);
    ctx.trip.edited(choiceLabel(prev, next), "map");
  };
  const radios: { id: string; radio: Radio }[] = [];
  const resyncRadios = (): void => {
    const on = untrack(() => ctx.edition.get());
    for (const r of radios) r.radio.checked(r.id === on);
  };
  const editionRows = (ROAD_SOURCES as SourceRow[]).map((s) => {
    const status = statusOf(s.id);
    const radio = new Radio()
      .text(s.label)
      .group(EDITION_GROUP)
      .grow()
      .minW(0)
      .bindChecked(computed(() => ctx.edition.get() === s.id))
      // An edition that is not installed is installed with its Install
      // button, never by picking the radio.
      // A read-only trip (a peer before its host) keeps the map it was given.
      .bindEnabled(
        computed(() => ctx.trip.editable.get() && (!!s.builtin || isInstalled(status.get()))),
      )
      .onChange((on) => {
        if (!on) return;
        void pickEdition(s.id).finally(resyncRadios);
      });
    radios.push({ id: s.id, radio });
    const action = computed(() => {
      const st = status.get();
      if (s.builtin || !st) return null;
      if (st.state === "missing") return "Install";
      if (st.state === "stale") return "Update";
      return null;
    });
    const button = new Button()
      .look("ghost")
      // Install and Update put the edition on the map: not on a read-only trip.
      .bindEnabled(ctx.trip.editable)
      .bindText(computed(() => action.get() ?? ""))
      .bindVisible(computed(() => action.get() !== null))
      .onClick(() => {
        const kind = untrack(() => action.get());
        // Install runs the Setup wizard and then shows the edition; Update
        // reinstalls and shows it.
        const run =
          kind === "Update"
            ? install(s.id).then((ok) => (ok ? pickEdition(s.id) : undefined))
            : pickEdition(s.id);
        void run
          .catch((err: unknown) => {
            console.warn(`atlas: ${s.id} install failed`, err);
          })
          .finally(() => {
            resyncRadios();
            settled();
          });
      });
    return sourceRow(
      radio,
      button,
      computed(() => editionLine(s, status.get())),
    );
  });

  // ── Overlays ─────────────────────────────────────────────────────
  const overlayRows = (OVERLAY_SOURCES as SourceRow[]).map((s) => {
    const status = statusOf(s.id);
    const on = signal(overlayEnabled(s.id));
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
      section("Edition", editionRows),
      section("Overlays", overlayRows),
      section("Show", show),
      section("Opacity", [opacity]),
    ]);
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

function switchRow(
  label: string | ReturnType<typeof computed<string>>,
  value: Signal<boolean>,
  sample: Widget,
  applies?: { on: ReadSignal<boolean>; why: string },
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
    row.bindTooltip(computed(() => (applies.on.get() ? "" : applies.why)));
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
