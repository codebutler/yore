// scripts/atlas/history/zip.mjs
// Reading members of the mirrored source zips (unzip shell-outs), shared by
// fetch.mjs and fetch-ct-fixture.mjs.
//
// Newberry's Gen001 zip is slightly damaged: unzip reports "12104 extra
// bytes at beginning or within zipfile" and "bad zipfile offset (local
// header sig)" on its first entry, re-compensates, and then reads every
// member with a good CRC, but exits 1 (listing) or 2 (extracting). So a
// member is read whatever unzip's exit below 3, and only after
// `unzip -t` has checked that member's CRC: its line must say OK.

import { run } from "../tiger/archive.mjs";

const TOLERANT = { ok: (/** @type {number} */ code) => code <= 2 };

/** Zip member names. @param {string} zip */
export async function listZip(zip) {
  const r = await run("unzip", "unzip", ["-Z1", zip], TOLERANT);
  const names = r.stdout.split("\n").filter(Boolean);
  if (!names.length) throw new Error(`${zip}: no members listed`);
  return names;
}

/**
 * One zip member's bytes, after its CRC tests good.
 * @param {string} zip
 * @param {string} name
 */
export async function readMember(zip, name) {
  const t = await run("unzip", "unzip", ["-t", zip, name], TOLERANT);
  const line = t.stdout.split("\n").find((l) => l.includes(`testing: ${name} `));
  if (!line?.trimEnd().endsWith("OK"))
    throw new Error(`${zip}: member ${name} did not test OK (${line?.trim() ?? "not found"})`);
  // Bytes straight from the child: archive.mjs's run() decodes stdout as
  // TextDecoder("latin1"), which is windows-1252 and so not byte-preserving.
  const p = Bun.spawn(["unzip", "-p", zip, name], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([
    new Response(p.stdout).arrayBuffer(),
    new Response(p.stderr).text(),
    p.exited,
  ]);
  if (code > 2)
    throw new Error(`unzip -p ${zip} ${name} exited ${String(code)}: ${err.slice(0, 300)}`);
  return new Uint8Array(out);
}
