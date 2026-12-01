// ISO 9660 image *writer* — a thin, deterministic wrapper around the
// battle-tested `xorriso` CLI (replaces the former hand-rolled packer; see
// issue #293). Build-time / test only (Node/bun, never the browser): it lays
// the files map out in a temp directory and shells out to xorriso, which
// covers the full Joliet / Rock Ridge / SUSP surface the runtime parser
// (iso9660.js) reads — including multi-sector directories, the spec corner
// the hand-rolled builder used to truncate on.
//
// buildIso({ volumeLabel, files, joliet = true, rockRidge = true }) → Uint8Array
//   files: { '/README.txt': 'text' | Uint8Array, '/dir/nested.txt': … }
// Produces a Uint8Array. Deterministic: every volume/file timestamp and the
// descriptor identity fields are pinned, so a clean rebuild reproduces the
// digest the package registry pins (verified byte-identical across rebuilds).
//
// Requires the `xorriso` CLI on PATH (CI/local: `apt-get install xorriso`).

import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";

// A fixed point in time for every date xorriso would otherwise stamp with
// "now" (volume creation/modification/expiration/effective + all file dates).
const FIXED_DATE = "2020010100000000"; // YYYYMMDDHHMMSScc

// Identity fields xorriso defaults from the host/version — pinned so the
// image is reproducible across machines and xorriso releases, not just within
// one. The parser ignores these; they exist only for determinism.
const FIXED_ID = "YORE";

export function buildIso({
  volumeLabel = "TESTDISC",
  files = {},
  joliet = true,
  rockRidge = true,
}: {
  volumeLabel?: string;
  files?: Readonly<Record<string, string | Uint8Array>>;
  joliet?: boolean;
  rockRidge?: boolean;
}): Uint8Array {
  const work = mkdtempSync(join(tmpdir(), "pc-iso-"));
  const srcRoot = join(work, "root");
  mkdirSync(srcRoot, { recursive: true });
  try {
    for (const [path, content] of Object.entries(files)) {
      const abs = join(srcRoot, path.replace(/^\/+/, ""));
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(
        abs,
        typeof content === "string" ? Buffer.from(content, "utf8") : Buffer.from(content),
      );
    }
    const out = join(work, "out.iso");
    buildIsoFromDir({ volumeLabel, dir: srcRoot, out, joliet, rockRidge });
    return new Uint8Array(readFileSync(out));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

// buildIsoFromDir({ volumeLabel, dir, out, joliet, rockRidge }) — the same
// image from a directory already laid out on disk, written to `out`, so a
// multi-gigabyte disc never has to be held in memory. Same pinned dates and
// identity fields, so it is as reproducible as buildIso.
export function buildIsoFromDir({
  volumeLabel = "TESTDISC",
  dir,
  out,
  joliet = true,
  rockRidge = true,
}: {
  volumeLabel?: string;
  dir: string;
  out: string;
  joliet?: boolean;
  rockRidge?: boolean;
}) {
  execFileSync(
    "xorriso",
    [
      "-outdev",
      `stdio:${out}`,
      "-blank",
      "as_needed",
      "-volid",
      volumeLabel,
      "-joliet",
      joliet ? "on" : "off",
      "-rockridge",
      rockRidge ? "on" : "off",
      "-compliance",
      "iso_9660_level=3",
      // Pin every timestamp xorriso would otherwise take from "now".
      "-volume_date",
      "all_file_dates",
      FIXED_DATE,
      "-volume_date",
      "c",
      FIXED_DATE,
      "-volume_date",
      "m",
      FIXED_DATE,
      "-volume_date",
      "x",
      FIXED_DATE,
      "-volume_date",
      "f",
      FIXED_DATE,
      // Pin host/version-derived identity fields.
      "-system_id",
      FIXED_ID,
      "-application_id",
      FIXED_ID,
      "-publisher",
      FIXED_ID,
      "-preparer_id",
      FIXED_ID,
      "-map",
      dir,
      "/",
      // Rock Ridge records each file's owner; pin it, or the image depends on
      // who built it and the group of the directory it was laid out in (the
      // national Atlas discs differed between a sandboxed and a plain shell
      // by nothing else).
      "-chown_r",
      "0",
      "/",
      "--",
      "-chgrp_r",
      "0",
      "/",
      "--",
    ],
    { stdio: ["ignore", "ignore", "ignore"] },
  );
}
