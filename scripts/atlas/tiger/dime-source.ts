// scripts/atlas/tiger/dime-source.ts
// The ICPSR 8378 copy of the 1980 GBF/DIME files: its manifest
// (08378-manifest.txt) read into one row per dataset, which the 1980 build
// checks every data file against (MD5 and record count) and names each
// SMSA from. Pure and headless: text in, rows out.
//
// A dataset block reads:
//
//   DS0001 Abilene, TX [SMSA]: GBF/DIME Code 0040
//       Filename          Record  Record    Var.    Date        MD5
//                         Length  Count     Count   Updated     Checksum
//       08378-0001-Data.txt   300     7,199     unknown 1995-09-26  5bdf392b…
//
// The manifest's code is not always the file's own (DS0059 Corpus Christi
// lists 1800 and files 1880; DS0377 Casper lists 0470 and files 1350;
// DS0164 lists none; DS0263 spells it "BGF/DIME"): the file's records are
// the authority, and the build records where the two differ.

/** One dataset as the manifest lists it. */
export interface DimeDataset {
  /** "DS0001". */
  ds: string;
  /** "Abilene, TX" as titled. */
  title: string;
  /**
   * The central city or cities: the title without its state tags
   * ("Abilene", "Albany-Schenectady-Troy", "Lafayette, West Lafayette",
   * "Texarkana-Texarkana", "Northeast Pennsylvania").
   */
  cities: string;
  kind: "SMSA" | "MSA";
  /** The manifest's GBF/DIME code, or null when it lists none. */
  code: string | null;
  file: string;
  /** Lines in the file (header records included). */
  records: number;
  md5: string;
}

// "GBF/DIME", and once each "GBG/DIME" (DS0209) and "BGF/DIME" (DS0263).
const HEAD = /^(DS\d{4}) (.+?) \[(SMSA|MSA)\]: [A-Z]{3}\/DIME Code ?(\d{4})?\s*$/;
/** A state tag: ", TX" or ", PA-NJ" (DS0253 "Texarkana, TX-Texarkana, AR" has two). */
const STATE_TAG = /,\s+[A-Z]{2}(?:-[A-Z]{2})*(?=$|-)/g;
const ROW =
  /^\s+(08378-\d{4}-Data\.txt)\s+300\s+([\d,]+)\s+\S+\s+\d{4}-\d{2}-\d{2}\s+([0-9a-f]{32})\s*$/;

/** Every dataset the manifest lists, in its order. Throws on a block it cannot read. */
export function parseDimeManifest(text: string): DimeDataset[] {
  const lines = text.split(/\r?\n/);
  const out: DimeDataset[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (!line.startsWith("DS")) continue;
    const h = HEAD.exec(line);
    if (!h) throw new Error(`08378-manifest.txt:${String(i + 1)}: unreadable dataset line`);
    const [, ds = "", title = "", kind = "", code] = h;
    let row: RegExpExecArray | null = null;
    for (let j = i + 1; j < lines.length && !(lines[j] ?? "").startsWith("DS"); j++) {
      row = ROW.exec(lines[j] ?? "");
      if (row) break;
    }
    if (!row) throw new Error(`08378-manifest.txt:${String(i + 1)}: ${ds} has no data file row`);
    out.push({
      ds,
      title,
      cities: title.replace(STATE_TAG, "").trim(),
      kind: kind as "SMSA" | "MSA",
      code: code ?? null,
      file: row[1] ?? "",
      records: Number((row[2] ?? "").replace(/,/g, "")),
      md5: row[3] ?? "",
    });
  }
  return out;
}
