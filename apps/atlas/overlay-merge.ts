// overlay-merge.ts — which streamed overlay source a map shows, as pure
// rules the map engine (map-canvas.ts) and the loader (data-source.ts) share:
//
// - a disc's identity (its package id, installed version and stored .iso),
//   so a source is reused only for the very disc it was opened on;
// - whether a load reuses the shown overlay's source, opens a fresh one, or
//   skips the overlay (the disc is gone);
// - which records a newly adopted dataset shows and which loaded sources it
//   ends (`mergeOverlays`), and a toggle's replace (`replaceOverlay`).
//
// The engine routes the results through its source-set owner
// (source-owner.ts), which ends whatever no shown dataset holds. Headless.

/** An overlay record: its catalog id, the disc identity it was opened on, its source. */
export interface MergeRecord {
  readonly id: string;
  readonly disc: string;
  readonly src: object;
}

/** A source is alive unless it says otherwise (`alive` false once a history
 *  source is disposed or stopped, history-source.ts; PMTiles sources never say). */
export function sourceAlive(src: object): boolean {
  return !("alive" in src) || src.alive !== false;
}

/** The stored .iso's fields that change when a disc is replaced. */
export interface DiscFile {
  readonly id?: unknown;
  readonly size?: unknown;
  readonly pkgVersion?: unknown;
  readonly sha256?: unknown;
  readonly modifiedAt?: unknown;
}

/** A disc's identity: the package, its installed version and the stored file. */
export function discIdentityOf(pkgId: string, file: DiscFile): string {
  const part = (v: unknown): string =>
    typeof v === "string" || typeof v === "number" ? String(v) : "";
  const parts = [file.id, file.pkgVersion, file.size, file.sha256, file.modifiedAt].map(part);
  return [pkgId, ...parts].join("|");
}

/**
 * What a load does with an overlay that is on: `skip` when its disc is not
 * installed (`identity` null), `reuse` the shown record when it was opened
 * on this very disc and is still alive, else `open` a fresh source.
 */
export function pickOverlay(
  shown: MergeRecord | undefined,
  identity: string | null,
): "skip" | "reuse" | "open" {
  if (identity === null) return "skip";
  if (shown && shown.disc === identity && sourceAlive(shown.src)) return "reuse";
  return "open";
}

/**
 * The records a newly adopted dataset shows, and the loaded sources to end.
 * A record for an overlay turned off while it loaded is dropped. A loaded
 * record whose source died meanwhile (a reused source toggled off and back
 * on) gives way to the shown record of the same id, when that one is alive.
 * Every other loaded record is shown as it is, a fresh source over the one
 * shown before it (the owner ends that one).
 */
export function mergeOverlays<R extends MergeRecord>(
  prev: readonly R[],
  loaded: readonly R[],
  enabled: (id: string) => boolean,
): { shown: R[]; discard: R["src"][] } {
  const shown: R[] = [];
  const discard: R["src"][] = [];
  for (const r of loaded) {
    if (!enabled(r.id)) {
      discard.push(r.src);
      continue;
    }
    if (!sourceAlive(r.src)) {
      discard.push(r.src);
      const p = prev.find((x) => x.id === r.id);
      if (p && sourceAlive(p.src)) shown.push(p);
      continue;
    }
    shown.push(r);
  }
  return { shown, discard };
}

/** `list` with `rec` in place of any record of its id, in catalog order (`order` of an id). */
export function replaceOverlay<R extends { readonly id: string }>(
  list: readonly R[],
  rec: R,
  order: (id: string) => number,
): R[] {
  return [...list.filter((o) => o.id !== rec.id), rec].sort((a, b) => order(a.id) - order(b.id));
}
