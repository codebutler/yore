// scripts/atlas/tiger/iso-out.ts
// Writes a disc's ISO so that it replaces whatever stood at `out`.
//
// xorriso's `-outdev stdio:<file>` with `-blank as_needed` does not blank a
// file that already holds an ISO: it APPENDS a new session to it. The disc's
// files read the same, but its size and sha256 change, so a rebuild onto the
// path of an earlier build no longer matches its pin (a stale pmtiles output
// path made the CT pins look broken). So the ISO is written to a fresh
// `<out>.part` (any left by a crashed run is removed first) and renamed over
// `out`. scripts/lib/iso-builder.ts stays as it is (untyped, so this is a
// .mjs like the build script that calls it).

import { renameSync, rmSync } from "node:fs";
import { buildIsoFromDir } from "../../lib/iso-builder.ts";

/**
 * Packs the laid-out disc `dir` into the ISO `out`, replacing any file there.
 * @param {{volumeLabel: string, dir: string, out: string}} opts
 */
export function writeIsoReplacing({ volumeLabel, dir, out }) {
  const part = `${out}.part`;
  rmSync(part, { force: true });
  try {
    buildIsoFromDir({ volumeLabel, dir, out: part });
    renameSync(part, out);
  } finally {
    rmSync(part, { force: true });
  }
}
