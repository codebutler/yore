// scripts/atlas/time/measure-discs.ts
// The matcher on published street discs (no TLIDs): how much of one
// edition's routable chains inside a box another edition covers, at the
// matcher's tolerances. Run beside measure-matcher.ts's TLID-checked numbers
// on the same box to see that the discs' quantised, simplified geometry
// matches as the raw files do.
//
//   bun scripts/atlas/time/measure-discs.ts <a.iso> <b.iso> [west south east north]

import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import {
  ChainIndex,
  lineMeters,
  MATCH_RULES,
  matchChain,
  sampleStatus,
  type NamedChain,
} from "../../../apps/atlas/road-match.ts";
import { tileOfMicro, uniqueChains, type TileChain } from "../../../apps/atlas/tiger/format.ts";
import { streetTileReader } from "../../../apps/atlas/tiger/street-routing.ts";
import { openStreetStore, type StreetClass } from "../../../apps/atlas/tiger/streets.ts";
import { isoReader } from "../tiger/iso-files.ts";

type Box = [number, number, number, number];

export async function discChains(path: string, box: Box): Promise<TileChain[]> {
  const file = await isoReader(new Uint8Array(readFileSync(path)));
  const meta = JSON.parse(gunzipSync(file("/meta.json")).toString()) as {
    tiger: { streets: string; classes: StreetClass[] };
  };
  const store = await openStreetStore(new Blob([file(meta.tiger.streets).slice()]), meta.tiger.classes);
  const reader = streetTileReader(store, Infinity, Infinity);
  const [w, s, e, n] = box.map((v) => Math.round(v * 1e6)) as Box;
  const [tx0, ty0] = tileOfMicro(w, s);
  const [tx1, ty1] = tileOfMicro(e, n);
  const lists: TileChain[][] = [];
  for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) lists.push(await reader.tile(tx, ty));
  return uniqueChains(lists).filter((c) =>
    c.pts.every(([x, y]) => x >= w && x <= e && y >= s && y <= n),
  );
}

if (import.meta.main) {
  const [a, b, ...rest] = process.argv.slice(2);
  if (!a || !b) throw new Error("usage: measure-discs.ts a.iso b.iso [w s e n]");
  const box: Box = rest.length === 4 ? (rest.map(Number) as Box) : [-72.75, 41.3, -72.35, 41.65];
  const A = await discChains(a, box);
  const B = await discChains(b, box);
  const index = new ChainIndex(B as NamedChain[]);
  for (const meters of [30, 60, 90]) {
    const rules = { ...MATCH_RULES, meters };
    let n = 0;
    const st: Record<string, number> = {};
    for (const c of A) {
      if (lineMeters(c.pts) < 20) continue;
      n++;
      const m = matchChain(c, index, rules);
      const run = { ...c, ...(c.road.identity !== undefined ? { identity: c.road.identity } : {}) };
      const k = m.same && m.chain !== null ? sampleStatus(run, B[m.chain] ?? null).kind : "missing";
      st[k] = (st[k] ?? 0) + 1;
    }
    const missing = st.missing ?? 0;
    console.log(
      `${a.split("/").pop()} → ${b.split("/").pop()} ${String(meters)} m: ${String(n)} chains, covered ${(100 * (1 - missing / n)).toFixed(1)}% ${JSON.stringify(st)}`,
    );
  }
}
