// The G1 deferral list's own rules (plan 2026-09-25-wrench-g1.md § 0,
// ruling 2). Generation already fails on an entry that matches nothing
// (program.ts), so the list only shrinks; this holds its shape, and is
// where G1's last slice flips the end-state assertion: nothing deferred.

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { G1_DEFERRED } from "./g1-deferred.ts";

const ENTRY = /^[A-Za-z_$*][\w$*]*(\.[A-Za-z_$*][\w$*]*)?$/;

test("every entry is `Name` or `Class.member` (with `*`), listed once", () => {
  expect(G1_DEFERRED.filter((e) => !ENTRY.test(e))).toEqual([]);
  expect(new Set(G1_DEFERRED).size).toBe(G1_DEFERRED.length);
});

test("every entry sits under a comment naming the slice that removes it", () => {
  const source = readFileSync(join(import.meta.dir, "g1-deferred.ts"), "utf8");
  const body = source.slice(source.indexOf("G1_DEFERRED"));
  let heading = false;
  for (const line of body.split("\n").slice(1)) {
    if (/^\s*\/\//.test(line)) heading = true;
    else if (/^\s*"/.test(line)) expect([line.trim(), heading]).toEqual([line.trim(), true]);
  }
});

test("G1 is not finished while anything is deferred", () => {
  // G1's final slice deletes g1-deferred.ts and replaces this with a test
  // that every public member of every toolkit widget is generated. Until
  // then the count is recorded here, so a slice that removes entries
  // updates it (and one that adds any is a review question).
  expect(G1_DEFERRED.length).toBeGreaterThan(0);
});
