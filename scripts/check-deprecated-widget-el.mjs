#!/usr/bin/env bun
// The public Widget.el property and its temporary migration escape hatch are
// gone. Keep both declarations and every call site from returning.

import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const tracked = spawnSync("git", ["ls-files", "-z", "js", "sdk"], {
  encoding: "utf8",
});
if (tracked.status !== 0) {
  process.stderr.write(tracked.stderr);
  process.exit(tracked.status ?? 1);
}

const failures = [];
for (const path of tracked.stdout.split("\0").filter(Boolean)) {
  if (!/\.(?:js|ts|tsx)$/.test(path)) continue;
  // A delete-first migration leaves the removed path in the index until the
  // checkpoint is staged. Gates must inspect the working tree being tested,
  // not fail while trying to read a path that no longer exists there.
  if (!existsSync(path)) continue;
  const source = readFileSync(path, "utf8");
  const count = source.match(/\.__deprecated_el\b/g)?.length ?? 0;
  if (count > 0) failures.push(`${path}: ${count} removed native-access call(s)`);
}

const toolkit = readFileSync("sdk/gui/toolkit.ts", "utf8");
const widget = readFileSync("sdk/gui/internal/legacy/widget.ts", "utf8");
if (
  /\bget\s+(?:__deprecated_)?el\s*\(/.test(toolkit) ||
  /\bget\s+(?:__deprecated_)?el\s*\(/.test(widget)
) {
  failures.push("Widget native-element getter returned");
}

if (failures.length) {
  console.error(
    "Widget deprecated-element gate failed:\n" + failures.map((f) => `  - ${f}`).join("\n"),
  );
  process.exit(1);
}

console.log("✓ Widget native-element access is absent from declarations and call sites.");
