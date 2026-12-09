// Print Trip… (spec § Trips, Print): the plan as a motor-club strip-map
// booklet, composed of ordinary widgets for paper only and printed with
// `Window.printContent` (the window keeps it in an invisible host).
//
//   Page 1   the trip's name, the summary's three lines, the lettered stops
//            and the whole route on a 680 × 520 map (map-worker.ts, drawn
//            from AtlasEngine.printFrame).
//   Page 2…  one per booklet page (booklet.ts, 16 steps each): a 190 × 860
//            strip ribbon of that page's stretch (ribbon-worker.ts, laid out
//            by layoutRibbonRange) beside the Itinerary's rows for it.
//
// The canvases' painter workers end with them: the window's print host
// releases (disposes) the content once the print has ended, or when the
// next print or the window replaces it.

import { must } from "./must.ts";
import { canvasPainterWorker } from "../../sdk/gui/canvas-surface.ts";
import { Box, Canvas, Table, Text, type Widget } from "../../sdk/gui/toolkit.ts";
import { Color } from "../../sdk/std/color.ts";
import { bookletPages, type BookletPage } from "./booklet.ts";
import type { AtlasContext } from "./context.ts";
import { summaryLines } from "./directions-model.ts";
import { instructionRuns, itineraryRows, type ItineraryRow } from "./instructions.ts";
import type { Itinerary } from "./itinerary.ts";
import { STOP_INKS } from "./map-inks.ts";
import { ITINERARY_COLUMNS, markCell } from "./panels/itinerary.ts";
import type { Profile } from "./places/model.ts";
import { layoutRibbonRange, PAD, PROFILE_W, profilePointsForRange, stopLetters } from "./ribbon.ts";
import type { RibbonFrame } from "./ribbon-worker.ts";
import { routeLine } from "./route-hit.ts";

/** The overview map on page 1, px. */
export const PRINT_MAP = { width: 680, height: 520 } as const;
/** A strip page's ribbon, px. */
export const PRINT_RIBBON = { width: 190, height: 860 } as const;

/** The pages, as one block of widgets for `printContent`. Regional maps can also be printed by themselves. */
export function bookletContent(
  ctx: AtlasContext,
  title: string,
  profile: Profile | null = null,
): Widget | null {
  const it = ctx.plan.get()?.itinerary;
  if (!it || !it.steps.length) {
    return ctx.regionalView.get()
      ? new Box()
          .foreground(Color.black)
          .child(new Text(title).style("heading1"))
          .child(printMap(ctx))
      : null;
  }
  const rows = itineraryRows(it);
  return new Box()
    .foreground(Color.black)
    .child(firstPage(ctx, it, title))
    .children(bookletPages(it).map((page) => stripPage(it, rows, page, profile)));
}

/** Prints the current plan's booklet from the trip's window. */
export async function printTrip(ctx: AtlasContext, title: string): Promise<void> {
  const plan = ctx.plan.get();
  const it = plan?.itinerary;
  const places = ctx.places.get();
  let profile: Profile | null = null;
  if (it && it.steps.length && places) {
    profile = await places.profile(routeLine(it.steps)).catch((err: unknown) => {
      console.warn("atlas: the print elevation profile could not be read", err);
      return null;
    });
    if (ctx.plan.get() !== plan) return;
  }
  const content = bookletContent(ctx, title, profile);
  if (!content) return;
  ctx.window.printContent(content, { title, orientation: "portrait", margin: "normal" });
}

function printMap(ctx: AtlasContext): Canvas {
  const map = new Canvas().w(PRINT_MAP.width).h(PRINT_MAP.height).ariaLabel("Trip map");
  const painter = canvasPainterWorker(map, new URL("./map-worker.ts", import.meta.url));
  painter.post(ctx.engine.printFrame(PRINT_MAP.width, PRINT_MAP.height));
  map.refresh();
  return map;
}

function firstPage(ctx: AtlasContext, it: Itinerary, title: string): Widget {
  const summary = summaryLines(it);
  const letters = stopLetters(it);
  const stops = [...letters].map(([step, letter], n) => {
    const tone = n === 0 ? "start" : n === letters.size - 1 ? "end" : "mid";
    const badge = new Text(letter)
      .weight("bold")
      .foreground(Color.white)
      .background(STOP_INKS[tone])
      .w(18)
      .textAlign("center")
      .flexNone();
    return new Box()
      .flexRow()
      .gap(8)
      .child(badge)
      .child(new Text(must(it.steps[step], "it.steps[step]").near ?? ""));
  });
  return (
    new Box()
      .child(new Text(title).style("heading1"))
      .child(
        new Box()
          .flexCol()
          .gap(2)
          .padY(6)
          .child(new Text(summary.totals).weight("bold"))
          .child(new Text(summary.arrival))
          .child(new Text(summary.fuel)),
      )
      .child(new Box().flexCol().gap(4).padY(6).children(stops))
      // The rule is the wrapper's: a canvas's own border would resize its picture.
      .child(
        new Box()
          .flexRow()
          .padY(6)
          .child(
            new Box()
              .flexRow()
              .flexNone()
              .border(Color.black.withOpacity(0.5))
              .child(printMap(ctx)),
          ),
      )
  );
}

function stripPage(
  it: Itinerary,
  rows: readonly ItineraryRow[],
  page: BookletPage,
  profile: Profile | null,
): Widget {
  const items = layoutRibbonRange(
    it,
    page.from,
    page.to,
    PRINT_RIBBON.height,
    profile?.labels ?? [],
  );
  const lastY = items.at(-1)?.y ?? PAD;
  // The band runs the page's whole stretch, down to its arrival when it has one.
  const ends = page.to === it.steps.length;
  const bandBottom = ends ? lastY : Math.max(lastY, PRINT_RIBBON.height - PAD);
  const hasProfile = profile !== null && profile.low !== null && profile.high !== null;
  const frame: RibbonFrame = {
    items,
    selection: null,
    band: [PAD, bandBottom],
    paper: true,
    ...(hasProfile
      ? {
          profile: {
            points: profilePointsForRange(
              profile.samples,
              items,
              page.startMiles,
              page.endMiles,
              bandBottom,
            ),
            low: must(profile.low, "profile.low"),
            high: must(profile.high, "profile.high"),
          },
        }
      : {}),
  };
  const ribbon = new Canvas()
    .w(PRINT_RIBBON.width + (hasProfile ? PROFILE_W : 0))
    .h(PRINT_RIBBON.height)
    .flexNone()
    .ariaLabel("Strip map");
  const painter = canvasPainterWorker(ribbon, new URL("./ribbon-worker.ts", import.meta.url));
  painter.post(frame);
  ribbon.refresh();

  // The Itinerary's columns and cells; the figures stay on one line.
  const table = new Table();
  const head = table.head().row();
  for (const c of ITINERARY_COLUMNS)
    head
      .headerCell(c.header)
      .align(c.align ?? "left")
      .padX(4)
      .nowrap();
  for (let i = page.from; i < page.to; i++) {
    const row = must(rows[i], "rows[i]");
    const r = table.body().row();
    const mark = markCell(row);
    const cells = [
      typeof mark === "string" || typeof mark === "number"
        ? r.cell(String(mark))
        : r.cell().child(mark),
      r.cell().child(new Text(...instructionRuns(row.step, row.facts))),
      r.cell(row.head),
      r.cell(row.leg),
      r.cell(row.total),
      r.cell(row.time),
    ];
    cells.forEach((cell, k) => {
      cell
        .padX(4)
        .padY(1)
        .align(must(ITINERARY_COLUMNS[k], "ITINERARY_COLUMNS[k]").align ?? "left");
      if (k !== 1) cell.nowrap();
    });
    if (row.muted) r.opacity(0.7);
  }
  // A block (not a flex item), so the page break applies.
  return new Box()
    .pageBreakBefore()
    .child(new Box().flexRow().items("start").gap(12).child(ribbon).child(table.grow().minW(0)));
}
