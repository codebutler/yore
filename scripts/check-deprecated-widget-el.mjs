#!/usr/bin/env bun
// The public Widget.el property is gone. A deliberately ugly deprecated getter
// keeps the remaining native-owner migrations explicit while preventing the
// debt from spreading. These ceilings are the post-wrapper-removal baseline and
// may decrease but never increase.

import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const ceilings = new Map([
  ["js/app-mount.ts", 1],
  ["js/apps/atlas/map-canvas.ts", 1],
  ["js/apps/burst/burst-window.ts", 1],
  ["js/apps/butler/butler-window.ts", 3],
  ["js/apps/cam/cam-window.ts", 1],
  ["js/apps/chopper/chopper-window.ts", 3],
  ["js/apps/classicube/engine.ts", 1],
  ["js/apps/doom/doom-window.ts", 1],
  ["js/apps/dosbox/dosbox-window.ts", 1],
  ["js/apps/egg/egg-window.ts", 1],
  ["js/apps/executor/executor-window.ts", 1],
  ["js/apps/executor/rootless-window.ts", 7],
  ["js/apps/flash/flash-window.ts", 1],
  ["js/apps/flick/video-backend.ts", 1],
  ["js/apps/glider/glider-window.ts", 1],
  ["js/apps/machines/backends/basiliskii.ts", 1],
  ["js/apps/machines/backends/minivmac.ts", 1],
  ["js/apps/machines/backends/screen.ts", 2],
  ["js/apps/machines/backends/tinyemu.ts", 1],
  ["js/apps/machines/screen-host.ts", 1],
  ["js/apps/mandelbrot/index.ts", 1],
  ["js/apps/omnia/reader-host.ts", 1],
  ["js/apps/pinball/pinball-window.ts", 1],
  ["js/apps/retro/retro-window.ts", 1],
  ["js/apps/scummvm/scummvm-window.ts", 1],
  ["js/apps/sheet/sheet-window.ts", 2],
  ["js/apps/slide/slide-window.ts", 4],
  ["js/apps/surf/iframe-driver.ts", 1],
  ["js/apps/terminal/terminal-window.ts", 2],
  ["js/apps/tic80/tic80-window.ts", 1],
  ["js/apps/tuxracer/tuxracer-window.ts", 1],
  ["js/apps/viewer/render-engine.ts", 2],
  ["js/apps/wasm4/wasm4-window.ts", 1],
  ["js/apps/weave/frame-nav.ts", 1],
  ["js/apps/wine/engines/boxed/boxed-driver.ts", 1],
  ["js/apps/wine/rootless-host.ts", 1],
  ["js/apps/wine/wine-worker-shell.ts", 2],
  ["js/desktop/index.ts", 1],
  ["js/dialog.ts", 6],
  ["js/folder-view.ts", 8],
  ["js/gecko/popup-host.ts", 1],
  ["js/gui-app.ts", 3],
  ["js/icon-tile.ts", 1],
  ["js/lib/toy-shell.ts", 2],
  ["js/notify.ts", 1],
  ["js/preview-stamp.ts", 1],
  ["js/properties-window.ts", 1],
  ["js/screensaver-runner.ts", 1],
  ["js/taskbar/quick-launch.ts", 1],
  ["js/taskbar/task-preview.ts", 1],
  ["js/taskbar/volume.ts", 1],
  ["js/virtual-desktops.ts", 1],
  ["js/window-actions.ts", 1],
  ["js/window-manager/cluster.ts", 1],
  ["js/window-manager/index.ts", 1],
  ["sdk/gui/listbox.ts", 5],
  ["sdk/gui/inline-completion.ts", 1],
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
  // `git ls-files` includes a tracked path deleted in the working tree. A
  // deletion cannot introduce a deprecated getter use, so skip it.
  if (!existsSync(path)) continue;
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
