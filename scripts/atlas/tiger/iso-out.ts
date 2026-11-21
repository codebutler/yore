// scripts/atlas/tiger/iso-out.ts
// Writes a disc's ISO so that it replaces whatever stood at `out`.
//
// xorriso's `-outdev stdio:<file>` with `-blank as_needed` does not blank a
// file that already holds an ISO: it APPENDS a new session to it. The disc's
// files read the same, but its size and sha256 change, so a rebuild onto the
// path of an earlier build no longer matches its pin (a stale pmtiles output
// path made the CT pins look broken). So the ISO is written to a fresh
// `<out>.part` (any left by a crashed run is removed first) and renamed over
// `out`. scripts/lib/iso-builder.ts stays as it is.

import { renameSync, rmSync } from "node:fs";
import { buildIsoFromDir } from "../../lib/iso-builder.ts";

export interface IsoOut {
  volumeLabel: string;
  /** The laid-out disc. */
  dir: string;
  /** The ISO path; an existing file there is replaced, never appended to. */
  out: string;
}

export function writeIsoReplacing({ volumeLabel, dir, out }: IsoOut): void {
  const part = `${out}.part`;
  rmSync(part, { force: true });
  try {
    buildIsoFromDir({ volumeLabel, dir, out: part });
    renameSync(part, out);
  } finally {
    rmSync(part, { force: true });
  }
}
