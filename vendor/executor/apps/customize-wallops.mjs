#!/usr/bin/env node

// Package the upstream Wallops 2.2 release for Yore.  Wallops stores its
// first-run server default as a fixed-size C string in the application
// resource fork.  Point that default at the local gateway, where the Buzz IRC
// proxy listens, instead of sending a classic guest toward public Libera.
//
// This is guest packaging, not Executor behaviour: the emulator and MacTCP
// bridge remain application-agnostic, and users can still edit/save any IRC
// server in Wallops normally.  The shorter replacement deliberately stays
// within the release binary's existing string storage, so resource offsets and
// the MacBinary header remain unchanged.

import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";

const path = new URL("./Wallops.bin", import.meta.url);
const bytes = readFileSync(path);
// Optional unar output: rebuild from the verified upstream resource fork,
// removing historical executable patches instead of carrying them forward.
// Usage: node customize-wallops.mjs /path/to/Wallops.rsrc
if (process.argv[2]) {
  const extracted = readFileSync(process.argv[2]);
  let fork = extracted;
  if (extracted.readUInt32BE(0) === 0x00051607) {
    fork = null;
    for (let i = 0; i < extracted.readUInt16BE(24); i++) {
      const entry = 26 + i * 12;
      if (extracted.readUInt32BE(entry) === 2) {
        const start = extracted.readUInt32BE(entry + 4);
        fork = extracted.subarray(start, start + extracted.readUInt32BE(entry + 8));
      }
    }
  }
  const upstreamHash = "57c065aa012d6f4b7dced24a764d34f642d10ab270e0fda70568be2efd7b6e27";
  if (!fork || createHash("sha256").update(fork).digest("hex") !== upstreamHash) {
    throw new Error("expected the unmodified Wallops 2.2 resource fork from jcs.org");
  }
  if (bytes.readUInt32BE(83) !== 0 || bytes.readUInt32BE(87) !== fork.length) {
    throw new Error("unexpected Wallops MacBinary fork layout");
  }
  fork.copy(bytes, 128);
  // SIZE -1 flags in this hash-verified release: Wallops is 32-bit clean.
  // This is launch metadata; every CODE resource remains upstream-identical.
  bytes.writeUInt16BE(0x5a80, 128 + 82674);
}
const upstream = Buffer.from("irc.libera.chat\0", "ascii");
const packaged = Buffer.from("10.0.2.1\0", "ascii");

function occurrences(needle) {
  const found = [];
  for (let at = bytes.indexOf(needle); at !== -1; at = bytes.indexOf(needle, at + 1)) {
    found.push(at);
  }
  return found;
}

const already = occurrences(packaged);
if (already.length === 1 && occurrences(upstream).length === 0) {
  console.log("Wallops.bin already defaults to Buzz");
  process.exit(0);
}

const found = occurrences(upstream);
if (found.length !== 1) {
  throw new Error(`expected one upstream Wallops server default, found ${found.length}`);
}

// Do not blank the remainder of the compiler's string pool entry. Classic
// 68k linkers can coalesce suffixes in that pool; only the bytes Wallops reads
// through DEFAULT_SERVER_NAME belong to this customization.
packaged.copy(bytes, found[0]);
writeFileSync(path, bytes);
console.log("Wallops.bin now defaults to Buzz at 10.0.2.1:6667");
