// Join only the 1997 business subsets. The base export wins on phone;
// different offices sharing a phone on the same source are still distinct.
import { Database } from "bun:sqlite";
import { STATE_ABBR } from "../../../apps/atlas/states.ts";
import { readAbiDisc, type AbiReport } from "./abi.ts";
import { SUBSET_DISCS, emptyCounts, type Listing, type ReadCounts } from "./read.ts";

export async function readSubsets(root: string) {
  const states = new Set(Object.values(STATE_ABBR).filter((st) => st !== "PR"));
  const db = new Database(":memory:");
  db.run(`CREATE TABLE offices (source INTEGER, phone TEXT, name TEXT, street TEXT, zip TEXT, fax TEXT, listing TEXT);
    CREATE TABLE covered (phone TEXT PRIMARY KEY) WITHOUT ROWID;`);
  const insert = db.query("INSERT INTO offices VALUES (?, ?, ?, ?, ?, ?, ?)");
  const files: { path: string; counts: ReadCounts; ms: number; subset: AbiReport }[] = [];
  for (const [source, disc] of SUBSET_DISCS.entries()) {
    const start = performance.now();
    const counts = emptyCounts();
    const subset = await readAbiDisc(disc, root, counts, (l) => {
      if (states.has(l.st) && l.phone) {
        insert.run(source, l.phone, l.name, l.street, l.zip, l.fax ?? "", JSON.stringify(l));
      }
    });
    files.push({ path: disc.iso, counts, ms: Math.round(performance.now() - start), subset });
  }
  db.run("CREATE INDEX byOffice ON offices(phone,name,street,zip)");
  const cover = db.query("INSERT OR IGNORE INTO covered VALUES (?)");
  const lookup = db.query<
    { fax: string },
    [string, string, string, string]
  >(`SELECT min(fax) AS fax FROM offices
    WHERE phone=? AND name=? AND street=? AND zip=? AND fax<>'' HAVING min(fax)=max(fax)`);
  return {
    files,
    observe(l: Listing) {
      if (!l.phone) return;
      cover.run(l.phone);
      if (l.street) {
        const f = lookup.get(l.phone, l.name, l.street, l.zip);
        if (f) l.fax = f.fax;
      }
    },
    emitAdded(emit: (l: Listing) => void) {
      // Prefer Healthcare's SIC on phones that both supplements add.
      for (const { listing } of db
        .query<{ listing: string }, []>(`SELECT listing FROM offices o
          WHERE NOT EXISTS (SELECT 1 FROM covered c WHERE c.phone=o.phone)
          AND (source=0 OR NOT EXISTS (SELECT 1 FROM offices h WHERE h.phone=o.phone AND h.source=0))
          ORDER BY o.rowid`)
        .iterate()) {
        emit(JSON.parse(listing) as Listing);
      }
      db.close();
    },
  };
}
