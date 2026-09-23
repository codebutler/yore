#!/usr/bin/env bun
// Writes docs/wren/SIGNATURES.md: one line per member of every Wren class
// generated from a binding descriptor (js/wren/bindings/signatures.ts). The
// file is the reviewable face of the bindings — a descriptor change shows up
// as a one-line diff, and a removed or re-spelled member (a break for users'
// droplets) is visible before it merges.
//
//   bun scripts/build-wren-signatures.mjs          regenerate
//   bun scripts/build-wren-signatures.mjs --check  fail if stale (typecheck gate)

import { readFile, writeFile } from "node:fs/promises";
import { signaturesMarkdown } from "../js/wren/bindings/signatures.ts";
import { STDLIB_SERVICES } from "../js/wren/stdlib/services.ts";
import { WRENCH_DESCRIPTORS } from "../js/wrench-runtime/model/index.ts";

// Every registered descriptor set, in page order: the stdlib's, then Wrench's.
const REGISTERED = [...STDLIB_SERVICES, ...WRENCH_DESCRIPTORS];

const markdown = signaturesMarkdown(REGISTERED);
const destination = new URL("../docs/wren/SIGNATURES.md", import.meta.url);
if (process.argv.includes("--check")) {
  const current = await readFile(destination, "utf8").catch(() => "");
  if (current !== markdown) {
    console.error(
      "docs/wren/SIGNATURES.md is stale; run bun scripts/build-wren-signatures.mjs and commit it.",
    );
    process.exit(1);
  }
} else await writeFile(destination, markdown);
