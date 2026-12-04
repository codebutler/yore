// apps/atlas/disc-status.ts
// One Atlas's view of the package catalog: each road and overlay disc's
// state and size (and, once read off a current disc, whether it carries
// routing data, or is a TIGER disc in a retired layout and so stale). One holder per Atlas instance (index.ts makes it); the
// Layers panel, the map engine, the trip binding, the Directions panel and
// the status line all read it, so none of them asks the catalog on its own
// about what is published. Pure over injected seams, so it loads headless.

import { signal, untrack, type ReadSignal } from "../../sdk/std/signal.ts";
import type { JsonValue } from "../../sdk/std/json-value.ts";
import {
  asksDirections,
  discPublished,
  discPublishedForWrite,
  hasDirectionsData,
  type DiscStatus,
} from "./layers.ts";
import type { PublishedLookup } from "./map-choice.ts";
import { isRetiredDisc, editionById } from "./editions.ts";

/** A catalog row, as `packages()` gives it. */
export interface CatalogRow {
  readonly id: string;
  readonly historyLayers?: readonly string[];
  readonly state: string;
  readonly bytes: number;
  readonly unavailableReason: string | null;
  readonly published: boolean | null;
}

export interface DiscStatusSeams {
  /** The disc ids Atlas cares about (its road and overlay rows). */
  ids: readonly string[];
  /** The package catalog (`packages()`). */
  list(): Promise<readonly CatalogRow[]>;
  /** A current disc's meta.json (data-source.ts `discMeta`). */
  meta?(id: string): Promise<unknown>;
  /** Told once when the catalog cannot be read. */
  warn?: (message: string, err: unknown) => void;
  /** Debug trace (`yore.atlas.discDebug`, `[atlas-discs]`): each read, what
   *  it found and whether it was kept. */
  log?: (...a: unknown[]) => void;
}

export interface DiscStatuses {
  /** Every disc's status; null until the catalog has been read once. */
  readonly statuses: ReadSignal<ReadonlyMap<string, DiscStatus> | null>;
  /** A disc's status (tracked); null while not known. */
  status(id: string): DiscStatus | null;
  /** Settles once the catalog has first answered (read or failed); the
   *  routing markers read after it do not hold it up. */
  readonly loaded: Promise<void>;
  /** `loaded`, or `ms` later, whichever is first: a window is never held
   *  up for long by a catalog that does not answer (writes stay closed). */
  whenLoaded(ms?: number): Promise<void>;
  /** Reads the catalog again (after an install, update or remove). */
  refresh(): Promise<void>;
  /** Whether a disc is installed at the catalog's current version. */
  current(id: string): boolean;
  /** For what is SHOWN (the card, the map, the status line): a status not
   *  known yet counts as published (layers.ts `discPublished`). */
  readonly published: PublishedLookup;
  /** For what is WRITTEN (a trip's `edition`): fails closed. Until the
   *  catalog has been read — or when it could not be — every disc counts
   *  as unpublished, so a trip never records an edition that may not be. */
  readonly publishedForWrite: PublishedLookup;
}

/** How long a new window waits for the catalog's first answer (ms). */
export const LOAD_WAIT_MS = 3000;

export function createDiscStatuses(seams: DiscStatusSeams): DiscStatuses {
  const statuses = signal<ReadonlyMap<string, DiscStatus> | null>(null);
  const ids = new Set(seams.ids);
  let ticket = 0;
  let warned = false;
  /** The last read succeeded (a failed read keeps what came before). */
  let known = false;
  let markLoaded: () => void = () => {};
  const loaded = new Promise<void>((resolve) => {
    markLoaded = resolve;
  });

  const log = seams.log ?? (() => {});
  const read = async (): Promise<void> => {
    const mine = ++ticket;
    log(`read ${String(mine)} start`);
    let rows: readonly CatalogRow[];
    try {
      rows = await seams.list();
    } catch (err) {
      log(`read ${String(mine)} failed`, err);
      markLoaded();
      if (mine !== ticket) return;
      known = false;
      if (!warned) {
        warned = true;
        const message = "atlas: the package catalog could not be read";
        if (seams.warn) seams.warn(message, err);
        else console.warn(message, err);
      }
      return;
    }
    if (mine !== ticket) {
      log(`read ${String(mine)} superseded by ${String(ticket)}`);
      markLoaded();
      return;
    }
    const next = new Map<string, DiscStatus>();
    for (const p of rows)
      if (ids.has(p.id))
        next.set(p.id, {
          ...(p.historyLayers && { historyLayers: p.historyLayers }),
          state: p.state,
          bytes: p.bytes,
          published: p.published,
          unavailableReason: p.unavailableReason,
        });
    known = true;
    log(
      `read ${String(mine)} kept`,
      [...next]
        .map(([id, st]) => `${id}:${st.state}:${String(st.bytes)}:${String(st.published)}`)
        .join(" "),
    );
    statuses.set(next);
    markLoaded();
    if (!seams.meta) return;
    for (const [id, st] of next) {
      if (st.state !== "current" || !asksDirections(id)) continue;
      try {
        const meta = (await seams.meta(id)) as JsonValue;
        if (mine !== ticket) return;
        const updated = new Map(untrack(() => statuses.get()) ?? next);
        // A TIGER disc in the retired pmtiles layout is stale whatever its
        // version says (the channel could not be read, say): Update is offered.
        const builtFrom =
          editionById(id)?.region &&
          meta &&
          typeof meta === "object" &&
          !Array.isArray(meta) &&
          "builtFrom" in meta &&
          typeof meta.builtFrom === "string"
            ? meta.builtFrom
            : undefined;
        updated.set(
          id,
          isRetiredDisc(id, meta)
            ? { ...st, state: "stale" }
            : { ...st, directions: hasDirectionsData(meta), ...(builtFrom ? { builtFrom } : {}) },
        );
        statuses.set(updated);
      } catch (err) {
        console.warn(`atlas: ${id} meta could not be read`, err);
      }
    }
  };

  void read();
  const status = (id: string): DiscStatus | null => statuses.get()?.get(id) ?? null;
  const peek = (id: string): DiscStatus | null => untrack(() => status(id));
  return {
    statuses,
    status,
    loaded,
    whenLoaded: (ms = LOAD_WAIT_MS) =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, ms);
        void loaded.then(() => {
          clearTimeout(timer);
          resolve();
        });
      }),
    refresh: read,
    current: (id) => peek(id)?.state === "current",
    published: (id) => discPublished(peek(id)),
    publishedForWrite: (id) => known && discPublishedForWrite(peek(id)),
  };
}
