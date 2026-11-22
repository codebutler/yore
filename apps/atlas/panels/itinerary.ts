// Atlas's Itinerary panel (spec § "Itinerary panel"): the strip ribbon
// (panels/ribbon.ts) beside the itinerary table, in a SplitView. The rows'
// words and cells are instructions.ts's; this file only shows them.
//
// Linking (spec § Linking), all through `ctx.selectedStep`: a row clicked or
// reached by the arrows selects its step, which the map overdraws and the
// ribbon scrolls to; a click on the ribbon or a hover over the route on the
// map selects the row here, and the table scrolls it into view; Enter or a
// double-click zooms the map to the row's stretch (route-hit.ts stepTarget).

import { atIndex } from "../must.ts";
import {
  Box,
  DataTable,
  SplitView,
  Text,
  type DataTableCell,
  type DataTableRow,
  type Widget,
} from "../../../sdk/gui/toolkit.ts";
import { icon } from "../../../sdk/gui/styled-text.ts";
import { computed, effect, root, untrack } from "../../../sdk/std/signal.ts";
import { changesHeader } from "../compare.ts";
import type { AtlasContext } from "../context.ts";
import { instructionRuns, itineraryRows, type ItineraryRow } from "../instructions.ts";
import { stopLetters } from "../ribbon.ts";
import { stepTarget } from "../route-hit.ts";
import { buildRibbon } from "./ribbon.ts";

/** Every row is this tall, the height of a row with a highway shield in it,
 *  so rows with and without one line up and the table never jitters. */
const ROW_TEXT_HEIGHT = 20;

/** The Itinerary table's columns (the printed booklet's too). */
export const ITINERARY_COLUMNS = [
  { id: "mark", header: "#", width: 40, align: "center" as const },
  { id: "instruction", header: "Instruction", width: 380 },
  { id: "head", header: "Head", width: 52, align: "center" as const },
  { id: "leg", header: "Leg mi", width: 70, align: "right" as const },
  { id: "total", header: "Total", width: 70, align: "right" as const },
  { id: "time", header: "Time", width: 110, align: "right" as const },
];

/** A row's # cell: its number, its stop letter, or the moon on a night (the
 *  printed booklet's table too). */
export function markCell(row: ItineraryRow): DataTableCell {
  const mark = row.mark;
  if (!mark) return "";
  if ("night" in mark) return new Text(icon("moon")).minH(ROW_TEXT_HEIGHT);
  if ("letter" in mark) return mark.letter;
  return String(mark.number);
}

/** The panel: the ribbon beside the table. Its first showing builds in three
 *  tasks (the frame, then the table, then the ribbon's canvas and painter
 *  worker): built in one, it was a 56–90 ms main-thread task when the first
 *  route arrived (profiled in TIGER Task 16; budget 50 ms). */
export function buildItineraryPanel(ctx: AtlasContext): Widget {
  const pane = () => new Box().flexCol().grow().minW(0).minH(0);
  const ribbonPane = pane();
  const tablePane = pane();
  // Each later part gets a reactive root of its own, disposed with its pane.
  const later = (host: Box, build: () => Widget) => {
    root((dispose) => {
      host.own(dispose);
      host.child(build());
    });
  };
  let timer = setTimeout(() => {
    later(tablePane, () => buildTable(ctx));
    timer = setTimeout(() => {
      later(ribbonPane, () => buildRibbon(ctx));
    }, 0);
  }, 0);
  tablePane.own(() => {
    clearTimeout(timer);
  });
  return new SplitView(ribbonPane, tablePane, {
    persistKey: "atlas.itinerary",
    // The spec's ≈190 px clips junction labels: "I-29 NE Council Bluffs" ends
    // at x = 191 and "I-25 S Colorado Springs" at 202 (13 px UI face).
    slotPx: 220,
    min: 150,
    max: 320,
  });
}

/** The header and the step table, linked to the plan and the selected step. */
function buildTable(ctx: AtlasContext): Widget {
  const header = new Text("").padX(10).padY(4).ellipsis().flexNone();
  const table = new DataTable().columns(ITINERARY_COLUMNS).rowSelection().empty("No route yet");
  // The current plan's rows and their widgets, made once per plan so a new
  // selection only re-marks rows (the table keeps the same widgets).
  let rows: ItineraryRow[] = [];
  let cells: DataTableCell[][] = [];
  let serial = 0;
  const idOf = (i: number) => `${String(serial)}:${String(i)}`;
  const indexOf = (id: string) => Number(id.slice(id.indexOf(":") + 1));

  const show = (selected: number | null) => {
    const data: DataTableRow[] = rows.map((row, i) => ({
      id: idOf(i),
      cells: atIndex(cells, i),
      selected: i === selected,
      muted: row.muted,
    }));
    table.data(data);
  };

  table.own(
    effect(() => {
      const it = ctx.plan.get()?.itinerary;
      untrack(() => {
        serial++;
        rows = it ? itineraryRows(it) : [];
        cells = rows.map((row) => [
          markCell(row),
          new Text(...instructionRuns(row.step, row.facts)).ellipsis().minH(ROW_TEXT_HEIGHT),
          row.head,
          row.leg,
          row.total,
          row.time,
        ]);
        // "San Francisco → Denver → Chicago · 31 steps" (driving rows).
        const places = it
          ? [...stopLetters(it).keys()].map((i) =>
              (atIndex(it.steps, i).near ?? "").replace(/,.*$/, ""),
            )
          : [];
        const steps = rows.filter((r) => r.head !== "").length;
        header.text(
          places.length
            ? `${places.join(" → ")} · ${String(steps)} ${steps === 1 ? "step" : "steps"}`
            : "",
        );
        show(ctx.selectedStep.get());
      });
    }),
  );
  table.own(
    effect(() => {
      const selected = ctx.selectedStep.get();
      untrack(() => {
        show(selected);
        if (selected !== null) table.rowWidget(idOf(selected))?.scrollIntoView();
      });
    }),
  );

  table.onRowClick(({ id }) => {
    ctx.selectedStep.set(indexOf(id));
  });
  table.onRowDblClick((id) => {
    const i = indexOf(id);
    ctx.selectedStep.set(i);
    const step = rows[i]?.step;
    const target = step && stepTarget(step);
    if (target) ctx.engine.goTo(target);
  });

  const steps = new Box().flexCol().grow().minW(0).minH(0).child(header).child(table);
  // The Changes list under the steps (design 2026-11-22-atlas-time): shown
  // while Compare or Play has an answer.
  const changes = buildChanges(ctx);
  return new SplitView(steps, changes, {
    axis: "y",
    mode: "ratio",
    defaultRatio: 0.55,
    min: 0.2,
    max: 0.85,
    persistKey: "atlas.changes",
  }).bindShowB(computed(() => ctx.comparison.changes.get() !== null));
}

/** A Changes row's detail, its "→" drawn as the pixel arrow (the UI face has
 *  none, and the fallback font's taller line made those rows taller). */
function changeDetail(detail: string): DataTableCell {
  const parts = detail.split(" → ");
  if (parts.length < 2) return detail;
  const runs: (string | ReturnType<typeof icon>)[] = [];
  parts.forEach((p, i) => {
    if (i > 0) runs.push(" ", icon("arrow-right"), " ");
    runs.push(p);
  });
  return new Text(...runs).ellipsis().minH(ROW_TEXT_HEIGHT);
}

/** The Changes columns: what kind of change, and what changed. */
const CHANGE_COLUMNS = [
  { id: "title", header: "Change", width: 170 },
  { id: "detail", header: "Where", width: 440 },
];

/** The Itinerary's Changes: one row per difference along the route, in its
 *  order; a row picks its stretch on the map, a double-click goes there. */
function buildChanges(ctx: AtlasContext): Widget {
  const c = ctx.comparison;
  const header = new Text("").padX(10).padY(4).ellipsis().flexNone();
  const note = new Text("").style("caption").padX(10).flexNone();
  const table = new DataTable()
    .columns(CHANGE_COLUMNS)
    .rowSelection()
    .empty("No changes along this route");
  const show = (): void => {
    const res = c.changes.get();
    const picked = c.selected.get();
    header.text(res ? changesHeader(res) : "");
    note.text(res?.note ?? "").visible(Boolean(res?.note));
    table.data(
      (res?.rows ?? []).map((r, i) => ({
        id: String(i),
        cells: [r.title, changeDetail(r.detail)],
        selected: i === picked,
      })),
    );
  };
  table.own(
    effect(() => {
      c.changes.get();
      c.selected.get();
      untrack(show);
    }),
  );
  table.onRowClick(({ id }) => {
    c.selected.set(Number(id));
  });
  table.onRowDblClick((id) => {
    const row = c.changes.get()?.rows[Number(id)];
    c.selected.set(Number(id));
    if (!row || row.path.length === 0) return;
    let w = Infinity;
    let s = Infinity;
    let e = -Infinity;
    let n = -Infinity;
    for (const [x, y] of row.path) {
      w = Math.min(w, x);
      e = Math.max(e, x);
      s = Math.min(s, y);
      n = Math.max(n, y);
    }
    ctx.engine.goTo({ lon: (w + e) / 2, lat: (s + n) / 2, extent: [w, s, e, n] });
  });
  return new Box().flexCol().grow().minW(0).minH(0).children([header, note, table]);
}
