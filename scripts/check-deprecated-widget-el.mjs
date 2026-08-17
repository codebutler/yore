#!/usr/bin/env bun
// The public Widget.el property is gone. A deliberately ugly deprecated method
// keeps the remaining native-owner migrations explicit while preventing the
// debt from spreading. Per-file ceilings may decrease but never increase.

import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const ceilings = new Map([
  ["js/app-mount.ts", 1],
  ["js/dialog.ts", 6],
  ["js/apps/egg/egg-window.ts", 1],
  ["js/apps/glider/glider-window.ts", 1],
  ["js/apps/pinball/pinball-window.ts", 1],
  ["js/folder-view.ts", 6],
  ["js/lib/toy-shell.ts", 1],
  ["js/window-actions.ts", 1],
  ["js/window-manager/cluster.ts", 1],
  ["js/window-manager/index.ts", 1],
  ["sdk/gui/listbox.ts", 5],
  ["sdk/gui/menu.ts", 9],
  ["sdk/gui/surface.ts", 2],
  ["sdk/gui/toolkit.ts", 10],
  ["sdk/gui/window-surface.ts", 2],
]);

const tracked = spawnSync("git", ["ls-files", "-z", "js", "sdk"], {
  encoding: "utf8",
});
if (tracked.status !== 0) {
  process.stderr.write(tracked.stderr);
  process.exit(tracked.status ?? 1);
}

const failures = [];
let total = 0;
for (const path of tracked.stdout.split("\0").filter(Boolean)) {
  if (!/\.(?:js|ts|tsx)$/.test(path)) continue;
  const source = readFileSync(path, "utf8");
  const count = source.match(/\.__deprecated_el\b/g)?.length ?? 0;
  if (count === 0) continue;
  total += count;
  const ceiling = ceilings.get(path);
  if (ceiling == null) failures.push(`${path}: ${count} unapproved call(s)`);
  else if (count > ceiling) failures.push(`${path}: ${count} call(s), ceiling ${ceiling}`);
}

const toolkit = readFileSync("sdk/gui/toolkit.ts", "utf8");
if (/\bget\s+el\s*\(/.test(toolkit)) failures.push("sdk/gui/toolkit.ts: Widget.el getter returned");
if (!/get\s+__deprecated_el\(\): HTMLElement/.test(toolkit)) {
  failures.push("sdk/gui/toolkit.ts: approved deprecated getter is missing or changed");
}

if (failures.length) {
  console.error(
    "Widget deprecated-element gate failed:\n" + failures.map((f) => `  - ${f}`).join("\n"),
  );
  process.exit(1);
}

console.log(
  `✓ Widget.el is absent; ${total} deprecated native access calls remain within shrinking ceilings.`,
);
