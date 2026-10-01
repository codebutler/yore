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

const path = new URL("./Wallops.bin", import.meta.url);
const bytes = readFileSync(path);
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
