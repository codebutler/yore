// apps/atlas/timeline.ts
// What a year on the map means: the edition card (the Layers panel's Map
// row tooltip says it) and the year the History layers draw. Pure and
// headless — the catalog, the map choice and plain disc statuses come in —
// so it runs under `bun test`.

import { editionsOf, MISSING_EDITIONS, editionById, type EditionSpec } from "./catalog.ts";
import { editionInEffect, shownEdition, type MapChoice } from "./map-choice.ts";
import { discPublished, formatBytes, type DiscStatus } from "./layers.ts";

/** What a map choice's year means (the Layers panel's Map row tooltip). */
export interface EditionCard {
  /** "2000 Edition — TIGER/Line 2000 (Census)", "No road map before 1992",
   *  "Built-in highways — Natural Earth" or "Detailed — Natural Earth". */
  heading: string;
  /** What the cursor's own year is when it is not the edition in effect's. */
  cursor: string | null;
  sourceNotice?: string;
  supports: string | null;
  size: string | null;
  action: "Install" | "Update" | null;
  unavailable: string | null;
  note: string | null;
  /** "On the map: the 2000 Edition." when an older installed edition is
   *  drawn in place of the edition in effect; else null. */
  onMap: string | null;
  /** What the History overlay shows for a year before the first edition (no
   *  road map there, but the overlay's layers draw); null from the first
   *  edition on. */
  overlays: string | null;
}

/** The last year of the railroad data (Atack): later years draw the 1916 lines. */
export const RAIL_LAST_YEAR = 1916;

/**
 * The year the History layers draw: Play's year first, else the trip's;
 * none off a year's map (Built-in and
 * Detailed are modern maps). The map and the railroad note both read this.
 */
export function historyDrawYear(
  choice: { map: string; year: number; region?: string },
  playYear: number | null,
): number | null {
  return choice.map === "year" && (!choice.region || choice.region === "world")
    ? (playYear ?? choice.year)
    : null;
}

/** Said wherever a year past the railroad data is shown (the card, the legend). */
export const RAIL_AS_OF = `Railroads are shown as of ${String(RAIL_LAST_YEAR)}, the last year of the data.`;

/** The History overlay's line on the card for a year before the first edition. */
function overlaysLine(year: number, st: DiscStatus | null): string {
  const y = String(year);
  const installed = st !== null && (st.state === "current" || st.state === "stale");
  const head = installed
    ? `History shows railroads, canals, rivers, county lines and Interstates as they were in ${y}.`
    : `Install History in Overlays to see railroads, canals and county lines for ${y}.`;
  // The rail rule is about History's layers, so it is said only when they are.
  return installed && year > RAIL_LAST_YEAR ? `${head} ${RAIL_AS_OF}` : head;
}

/** What an edition's map can do, in one line. `directions` false means an
 *  installed disc built before routing data. */
export function supportsLine(e: EditionSpec, directions?: boolean): string {
  if (e.kind === "vmap0") return "Roads by class, railways and named places";
  if (directions === false && !e.region) return "Streets; directions use the built-in highways";
  if (e.detail === "major")
    return `Major roads only, ${e.routable ? "with directions" : "no directions"}`;
  const head = e.addresses ? "Streets, addresses" : "Streets";
  return `${head}${e.routable ? " and directions" : ", no directions"}`;
}

const NOT_PUBLISHED = "Not published yet";
const UNREACHABLE = "Can't reach the package host";
const BASE_SUPPORTS = "Highways and directions";

/** A disc's size or install state for the card. */
function sizeOf(st: DiscStatus | null): string | null {
  if (!st) return null;
  if (st.state === "missing")
    return st.published !== false && st.bytes > 0 ? formatBytes(st.bytes) : null;
  if (st.state === "current") return "Installed";
  if (st.state === "stale") return "Update available";
  return null;
}

/** The action a disc's state offers (an unpublished row offers none, nor
 *  does one whose host cannot be reached). */
function actionOf(st: DiscStatus | null): "Install" | "Update" | null {
  if (!st) return null;
  if (st.state === "missing") return st.published === true && st.bytes > 0 ? "Install" : null;
  if (st.state === "stale") return "Update";
  return null;
}

function unavailableOf(st: DiscStatus | null): string | null {
  if (!st) return null;
  if (st.state === "missing" && st.published === false) return NOT_PUBLISHED;
  if (st.state === "missing" && st.published === null) return UNREACHABLE;
  if (st.state === "unavailable") return st.unavailableReason || "Unavailable here";
  return null;
}

/**
 * The edition card for a choice. `status` is each disc's package status (null
 * while not known). A year's card describes the edition in effect — the
 * latest published edition at or before it (an unpublished one never takes
 * effect) — and its cursor line says what the year itself is when that is
 * something else: a missing edition, an unpublished one, or no edition.
 */
export function editionCard(c: MapChoice, status: (id: string) => DiscStatus | null): EditionCard {
  const published = (id: string): boolean => discPublished(status(id));
  if (c.map === "base")
    return {
      heading: "Built-in highways — Natural Earth",
      cursor: null,
      supports: BASE_SUPPORTS,
      size: "On disk",
      action: null,
      unavailable: null,
      note: null,
      onMap: null,
      overlays: null,
    };
  if (c.map === "detailed") {
    const st = status("atlas-data");
    return {
      heading: "Detailed — Natural Earth",
      cursor: null,
      supports: BASE_SUPPORTS,
      size: sizeOf(st),
      action: actionOf(st),
      unavailable: unavailableOf(st),
      note: null,
      onMap: null,
      overlays: null,
    };
  }

  const inEffectId = editionInEffect(c, published);
  const spec = inEffectId === null ? null : editionById(inEffectId);
  // The year's own map: the alternate the choice names, else its default.
  const editions = editionsOf(c.region);
  const exact =
    (c.edition !== undefined && spec?.id === c.edition ? spec : null) ??
    editions.find((e) => e.year === c.year) ??
    null;
  const exactUnpublished = exact !== null && !published(exact.id);
  const missing = c.region ? null : (MISSING_EDITIONS.find((m) => m.year === c.year) ?? null);
  const showing = spec ? `; showing the ${spec.label}` : "";

  let cursor: string | null = null;
  // Why the year's own edition is skipped: its host says it is not
  // published, or the host could not be read (`discPublished`).
  const exactUnreachable = exactUnpublished && status(exact.id)?.published === null;
  if (exact && exactUnpublished)
    cursor = `${exact.label} — ${exactUnreachable ? "can't reach the package host" : "not published yet"}${showing}`;
  else if (!exact && missing) cursor = `${missing.label}. ${missing.reason}`;
  else if (!exact && spec) cursor = `${String(c.year)} — no edition that year${showing}`;

  const source = spec ?? exact;
  const editionNote = [source?.sheetEditions, source?.note].filter(Boolean).join(" ") || null;
  const notice = source?.licence
    ? { sourceNotice: [source.source, source.released, source.licence].filter(Boolean).join(" · ") }
    : {};
  if (!spec) {
    const first = editions.find((e) => published(e.id)) ?? editions[0];
    return {
      ...notice,
      heading:
        exactUnpublished && exact.region
          ? `${exact.label} — ${exact.source} (${exact.publisher})`
          : first
            ? `No road map before ${String(first.year)}`
            : "No road map",
      cursor,
      supports: null,
      size: null,
      action: null,
      unavailable: exactUnpublished ? (exactUnreachable ? UNREACHABLE : NOT_PUBLISHED) : null,
      note: exact && missing ? missing.reason : exact?.region ? editionNote : null,
      onMap: null,
      overlays:
        !c.region && first && c.year < first.year
          ? overlaysLine(c.year, status("atlas-history"))
          : null,
    };
  }

  const shown = shownEdition(c, (id) => status(id)?.state === "current", published);
  const shownSpec = shown === spec.id ? null : editionById(shown);
  const st = status(spec.id);
  const directions =
    st && (st.state === "current" || st.state === "stale") ? st.directions : undefined;
  return {
    ...notice,
    heading: st?.builtFrom
      ? `${spec.label} — ${st.builtFrom}`
      : `${spec.label} — ${spec.source} (${spec.publisher})`,
    cursor,
    supports: supportsLine(spec, directions),
    size: sizeOf(st),
    action: actionOf(st),
    unavailable: unavailableOf(st),
    note: exact && missing ? missing.reason : editionNote,
    onMap: shownSpec ? `On the map: the ${shownSpec.label}.` : null,
    overlays: null,
  };
}
