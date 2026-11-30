// Atlas's place card (spec ruling 8): What's Here? and Go To in Find open it
// beside the point on the map, in place of the old painted callout's text
// (the map still draws the ring). With the Places disc attached it asks the
// places worker what is there — the feature's class, county, elevation,
// population, a historic site's listing — and offers Open in Omnia; without
// it, it says what the callout said (the name, the detail, the coordinates).
// Escape, a click elsewhere or a pan of half the map closes it (the engine
// owns that); so does its own close button. DOM-free.

import { Box, Button, Text, type Widget } from "../../../sdk/gui/toolkit.ts";
import { Color } from "../../../sdk/std/color.ts";
import { computed, effect, signal, untrack, type ReadSignal } from "../../../sdk/std/signal.ts";
import { dispatchUrl } from "../../../sdk/system/urls.ts";
import type { CalloutView } from "../map-canvas.ts";
import type { CardAnswer, PlacesClient } from "../places-source.ts";
import type { BusinessCardAnswer, BusinessesClient } from "../businesses-source.ts";
import type { BusinessCard } from "../businesses/model.ts";
import { formatCoords } from "../store.ts";
import { STATE_ABBR } from "../states.ts";

/** The card's width, px. */
const CARD_W = 250;
/** About how tall a full card is, px (for flipping it above the point). */
const CARD_H = 150;
const FT_PER_M = 3.28084;

const STATE_NAME = new Map(Object.entries(STATE_ABBR).map(([name, abbr]) => [abbr, name]));
const thousands = (n: number) => Math.round(n).toLocaleString("en-US");

export interface PlaceCardDeps {
  callout: ReadSignal<CalloutView | null>;
  places: ReadSignal<PlacesClient | null>;
  /** The Businesses disc's client (a business Find found, or one at What's Here?'s point). */
  businesses: ReadSignal<BusinessesClient | null>;
  /** The shown map's year (null: a modern map). */
  year: ReadSignal<number | null>;
  close(): void;
}

/** The lines a card shows: pure (bun-tested), from the callout and the worker's answer. */
export interface CardLines {
  title: string;
  kind: string;
  facts: string[];
  /** The titles Omnia is asked for, best first; empty: no Omnia link. */
  omnia: string[];
}

/** A business's card (spec ruling 9): its heading and town, address, phone, years and how it was placed. */
export function businessCardLines(b: BusinessCard): CardLines {
  const facts = [
    b.address ? `${b.address}, ${b.where}` : b.where,
    b.phone,
    b.fax ? `Fax (1997) ${b.fax}` : "",
    b.gap ? `${b.listed} (${b.gap})` : b.listed,
    b.since,
    b.placed,
  ].filter(Boolean);
  return { title: b.name, kind: b.heading || b.category, facts, omnia: [] };
}

export function cardLines(
  c: CalloutView,
  answer: CardAnswer | null,
  business: BusinessCardAnswer = null,
): CardLines {
  if (business) return businessCardLines(business.card);
  const coords = formatCoords(c.lon, c.lat);
  const card = answer?.card ?? null;
  if (!card) {
    const facts = [c.detail];
    if (answer?.ground !== null && answer?.ground !== undefined)
      facts.push(`Ground ≈ ${thousands(answer.ground * FT_PER_M)} ft · 1-minute grid`);
    return { title: c.title, kind: "", facts: facts.filter(Boolean), omnia: [] };
  }
  const facts: string[] = [];
  if (card.elevationFt !== null)
    facts.push(
      `Elevation ${thousands(card.elevationFt)} ft (${thousands(card.elevationFt / FT_PER_M)} m)`,
    );
  else if (answer?.ground !== null && answer?.ground !== undefined)
    facts.push(`Ground ≈ ${thousands(answer.ground * FT_PER_M)} ft · 1-minute grid`);
  if (card.population !== null)
    facts.push(`Population ${thousands(card.population)} · 2010 census`);
  if (card.listed !== null || card.landmark)
    facts.push(
      [
        card.listed !== null
          ? `National Register, listed ${String(card.listed)}`
          : "National Register",
        card.landmark ? "National Historic Landmark" : "",
      ]
        .filter(Boolean)
        .join(" · "),
    );
  facts.push(coords);
  const abbr = card.where.slice(-2);
  const state = STATE_NAME.get(abbr);
  const omnia = state ? [`${card.name}, ${state}`, card.name] : [card.name];
  return { title: card.name, kind: `${card.kind} · ${card.where}`, facts, omnia };
}

/** The `omnia:` address that opens the first title Omnia has (Omnia's openUrl). */
export function omniaUrl(titles: readonly string[]): string {
  return `omnia:article?${titles.map((t) => `title=${encodeURIComponent(t)}`).join("&")}`;
}

/** What a business lookup asks for a callout's target: a Find hit's id, or the business at What's Here?'s point. */
function businessLookup(c: CalloutView, year: number | null, showing: boolean) {
  const t = c.target;
  if ("id" in t && t.id.startsWith("biz:")) return { id: t.id, lon: c.lon, lat: c.lat, year };
  // What's Here? names a business only where the map draws them.
  if (showing && (!("id" in t) || t.id.startsWith("coord:")))
    return { lon: c.lon, lat: c.lat, year };
  return null;
}

/** What a card lookup asks the worker for a callout's target. */
function lookup(c: CalloutView, year: number | null) {
  const t = c.target;
  const base = { lon: c.lon, lat: c.lat, year };
  if (!("id" in t)) return base;
  if (t.id.startsWith("place:")) return { ...base, id: t.id };
  if (t.id.startsWith("city:")) return { ...base, name: t.label };
  if (t.id.startsWith("coord:")) return base;
  // A highway, a former place, a pin or an address: the callout says it.
  return null;
}

/** The card, and how view.ts tells it the stage's size (to flip it at the right and bottom edges). */
export function buildPlaceCard(deps: PlaceCardDeps): {
  card: Widget;
  setStageSize(width: number, height: number): void;
} {
  const answer = signal<{
    target: CalloutView["target"];
    answer: CardAnswer | null;
    business: BusinessCardAnswer;
  } | null>(null);
  const stage = signal({ width: 0, height: 0 });
  let ticket = 0;
  // A new target asks the worker once; a pan (same target) only moves the card.
  let asked: CalloutView["target"] | null = null;
  effect(() => {
    const c = deps.callout.get();
    const places = deps.places.get();
    const biz = deps.businesses.get();
    untrack(() => {
      if (!c) {
        asked = null;
        return;
      }
      if (c.target === asked) return;
      asked = c.target;
      const t = ++ticket;
      const year = deps.year.get();
      const q = places ? lookup(c, year) : null;
      const bq = biz ? businessLookup(c, year, biz.showing) : null;
      answer.set({ target: c.target, answer: null, business: null });
      const got = { answer: null as CardAnswer | null, business: null as BusinessCardAnswer };
      const show = () => {
        if (t === ticket) answer.set({ target: c.target, ...got });
      };
      if (places && q)
        places.card(q).then(
          (a) => {
            got.answer = a;
            show();
          },
          (err: unknown) => {
            console.warn("atlas: the place card lookup failed", err);
          },
        );
      if (biz && bq)
        biz.card(bq).then(
          (b) => {
            got.business = b;
            show();
          },
          (err: unknown) => {
            console.warn("atlas: the business card lookup failed", err);
          },
        );
    });
  });
  const lines = computed((): CardLines | null => {
    const c = deps.callout.get();
    if (!c) return null;
    const a = answer.get();
    const mine = a && a.target === c.target ? a : null;
    return cardLines(c, mine?.answer ?? null, mine?.business ?? null);
  });

  const title = new Text()
    .style("bold")
    .grow()
    .minW(0)
    .bindText(computed(() => lines.get()?.title ?? ""));
  const kind = new Text()
    .size(13)
    .foreground(Color.foreground.withOpacity(0.7))
    .bindText(computed(() => lines.get()?.kind ?? ""))
    .bindVisible(computed(() => !!lines.get()?.kind));
  const facts = new Text()
    .size(13)
    .preWrap()
    .bindText(computed(() => (lines.get()?.facts ?? []).join("\n")));
  const omnia = new Button("Open in Omnia")
    .look("ghost")
    .bindVisible(computed(() => (lines.get()?.omnia.length ?? 0) > 0))
    .onClick(() => {
      const titles = untrack(() => lines.get()?.omnia ?? []);
      if (titles.length) void dispatchUrl(omniaUrl(titles));
    });
  const close = new Button()
    .look("icon")
    .icon("close")
    .tooltip("Close")
    .ariaLabel("Close")
    .onClick(() => {
      deps.close();
    });

  const card = new Box()
    .absolute()
    .w(CARD_W)
    .flexCol()
    .gap(3)
    .p(8)
    .background(Color.window)
    .border(Color.foreground.withOpacity(0.25), 1)
    .shadow(Color.black.withOpacity(0.3))
    .children([
      new Box().flexRow().items("start").gap(6).children([title, close]),
      kind,
      facts,
      new Box().flexRow().child(omnia),
    ])
    .bindVisible(computed(() => deps.callout.get() !== null));
  // Beside the point, to the right and above; flipped left near the right edge.
  card.own(
    effect(() => {
      const c = deps.callout.get();
      const { width: w, height: h } = stage.get();
      if (!c) return;
      const right = c.x + 16 + CARD_W > w - 4 && c.x - 16 - CARD_W >= 4;
      // Above the point near the bottom edge (the card is about CARD_H tall).
      const low = h > 0 && c.y - 40 + CARD_H > h - 4;
      const top = low ? c.y - CARD_H - 12 : c.y - 40;
      card.move(right ? c.x - 16 - CARD_W : c.x + 16, Math.max(4, top));
    }),
  );
  return {
    card,
    setStageSize: (width, height) => {
      stage.set({ width, height });
    },
  };
}
