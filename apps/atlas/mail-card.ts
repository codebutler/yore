// Mail's preview of a Mail Directions… letter (kind "atlas-directions",
// registered by index.ts's registerMailPreviews): the summary, a small strip
// ribbon of the trip (ribbon-worker.ts, drawn from the letter's own miles —
// stops and a tick per step, no towns or shields: the letter carries
// neither) and Open in Atlas, which follows the letter's link.
//
// The letter is untrusted (anyone can send one): parseDirectionsMail reads
// only its fixed format, caps it, and accepts only an atlas:route link;
// anything else is shown as the plain text it is.

import { must } from "./must.ts";
import { canvasPainterWorker } from "../../sdk/gui/canvas-surface.ts";
import { Box, Button, Canvas, Text, type Widget } from "../../sdk/gui/toolkit.ts";
import { dispatchUrl } from "../../sdk/system/urls.ts";
import { PAD, type RibbonItem } from "./ribbon.ts";
import type { RibbonFrame } from "./ribbon-worker.ts";
import { mailStopLetter, parseDirectionsMail, type DirectionsMail } from "./share-out.ts";
import { parseAtlasLink, routeLink } from "./links.ts";

/** The thumbnail ribbon, px. */
export const CARD_RIBBON = { width: 160, height: 240 } as const;
/** Step ticks closer than this to a mark already placed are left out. */
const TICK_GAP = 14;

/** The trip's miles from the summary's first line ("1,103 mi · …"), or 0. */
function summaryMiles(m: DirectionsMail): number {
  const hit = /^([\d,]+(?:\.\d+)?) mi\b/.exec(m.summary[0] ?? "");
  const miles = hit ? Number(must(hit[1], "hit[1]").replace(/,/g, "")) : 0;
  return Number.isFinite(miles) ? miles : 0;
}

/** The thumbnail's items: A at mile 0, each later stop at the miles where its
 *  leg's first numbered step starts (the last at the end of the last step,
 *  or at the summary's miles when that is further: a one-highway trip has no
 *  numbered step at all), a tick per step where there is room. */
export function cardRibbonItems(m: DirectionsMail, height = CARD_RIBBON.height): RibbonItem[] {
  const end = (k: number): number =>
    must(m.steps[k], "m.steps[k]").total + must(m.steps[k], "m.steps[k]").miles;
  const total = summaryMiles(m);
  const at: number[] = [];
  let k = 0;
  let last = 0;
  m.stops.forEach((_, i) => {
    // A leg's start is its first step's total; one with no steps, where the
    // previous one ended. Never behind the stop before it.
    const here =
      i === 0
        ? 0
        : i === m.stops.length - 1
          ? Math.max(k ? end(k - 1) : last, total)
          : m.legs[i]
            ? must(m.steps[k], "m.steps[k]").total
            : last;
    last = Math.max(last, here);
    at.push(last);
    k += m.legs[i] ?? 0;
  });
  const span = Math.max(at.at(-1) ?? 0, 1e-9);
  const y = (miles: number): number => PAD + (Math.min(miles, span) / span) * (height - 2 * PAD);
  const stops: RibbonItem[] = m.stops.map((label, i) => ({
    y: y(must(at[i], "at[i]")),
    kind: "stop",
    label,
    miles: must(at[i], "at[i]"),
    step: 0,
    letter: mailStopLetter(m, i),
    tone: i === 0 ? "start" : i === m.stops.length - 1 ? "end" : "mid",
  }));
  const placed = stops.map((s) => s.y);
  const ticks: RibbonItem[] = [];
  m.steps.forEach((s, i) => {
    const ty = y(s.total);
    if (placed.some((p) => Math.abs(p - ty) < TICK_GAP)) return;
    placed.push(ty);
    ticks.push({ y: ty, kind: "town", label: "", miles: s.total, step: i });
  });
  return [...ticks, ...stops];
}

/** The preview for a directions letter's envelope (`{ body }`). */
export function renderDirectionsCard(envelope: unknown): Widget {
  const body =
    envelope &&
    typeof envelope === "object" &&
    typeof (envelope as { body?: unknown }).body === "string"
      ? (envelope as { body: string }).body
      : "";
  const m = parseDirectionsMail(body);
  if (!m) return new Box().child(new Text(body).preWrap());

  const ribbon = new Canvas()
    .w(CARD_RIBBON.width)
    .h(CARD_RIBBON.height)
    .flexNone()
    .ariaLabel("Strip map");
  const frame: RibbonFrame = { items: cardRibbonItems(m), selection: null };
  const painter = canvasPainterWorker(ribbon, new URL("./ribbon-worker.ts", import.meta.url));
  painter.post(frame);
  ribbon.refresh();

  // Never the received text itself: the link rebuilt from its parsed stops
  // (the parser already accepted only that canonical form).
  const parsed = parseAtlasLink(m.link);
  const target = parsed?.kind === "route" ? routeLink(parsed.stops) : null;
  const open = new Button()
    .icon("earth", "Open in Atlas")
    .enabled(target !== null)
    .onClick(() => {
      if (target) void dispatchUrl(target);
    });
  const facts = new Box()
    .flexCol()
    .gap(4)
    .grow()
    .minW(0)
    .child(new Text(m.title.replace(/^Directions: /, "")).weight("bold"))
    .children(m.summary.map((line) => new Text(line)))
    .child(new Box().flexRow().padY(6).child(open));
  return new Box()
    .flexCol()
    .gap(8)
    .child(new Box().flexRow().items("start").gap(12).child(ribbon).child(facts));
}
