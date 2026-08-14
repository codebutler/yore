#!/usr/bin/env bun
// Shared-js DOM RATCHET (#627 / #874).
//
// Everything under js/** EXCEPT js/apps/** ("shared js" — services, the
// window manager, the taskbar/desktop shell, VFS, dialogs, …) had NO DOM gate:
// check-app-nodom.mjs filters its diagnostics to ^js/apps/ and
// check-appjs-dom.mjs walks js/apps/**/*.js only. That made #874's final-state
// rule ("no document/window left in the ported program files") an
// unenforceable promise — new shared-js DOM could be added silently, and the
// window-policy waves (#874) would ratchet against a moving target.
//
// THE RATCHET CONTRACT:
//   - DOM_FILES below is the honest, MEASURED enumeration of every shared-js
//     file that had a free DOM-global reference on the day this gate landed
//     (same detection mechanism as check-appjs-dom.mjs — see below). It is an
//     accounting of existing debt, not an approval: nothing on the list is
//     endorsed, it is just already there.
//   - A file NOT on the list must stay DOM-free. New shared-js DOM cannot be
//     added silently — route it through sdk/platform/ (per #627's layering)
//     or, for genuinely new shell chrome, come here and justify the entry in
//     review (the bar is the same as check-appjs-dom.mjs's ALLOWLIST: a
//     reason, not convenience).
//   - Entries may only ever be DELETED. When a port makes a listed file
//     DOM-free (or deletes it), this gate FAILS until its entry is removed —
//     the same commit that earns the ratchet turns it. The list never grows
//     back: that would be un-ratcheting, and review rejects it.
//
// Mechanism (kept congruent with check-appjs-dom.mjs so the two gates agree
// on what "touches DOM" means): parse with the TypeScript AST and flag any
// *free* reference to a DOM global (`document`, `window`, `customElements`,
// `getComputedStyle`) or an `HTML*Element` name. Free means "used as an
// expression identifier" — property KEYS, property ACCESS NAMES, and
// destructuring keys don't count, so `obj.window`, `{ document: fake }`, and
// comments can't false-positive. Type-position uses of HTML*Element DO count,
// same as check-appjs-dom.mjs — a shared-js file that names a DOM type is
// part of the DOM surface being ratcheted down.

import ts from "typescript";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const DOM_GLOBALS = new Set(["document", "window", "customElements", "getComputedStyle"]);
const HTML_ELEMENT_RE = /^HTML\w*Element$/;

// The measured shared-js DOM surface at gate-landing time (2026-08-13, 110
// files). DELETE-ONLY — see the ratchet contract above.
const DOM_FILES = new Set([
  "js/accent-prefs.ts",
  "js/activity.ts",
  "js/anim-speed.ts",
  "js/app-mount.ts",
  "js/app-registry.ts",
  "js/audio.ts",
  "js/awareness.ts",
  "js/base-sheet.ts",
  "js/boot-session.ts",
  "js/bsod.ts",
  "js/bus.ts",
  "js/buzz/debug.ts",
  "js/buzz/presence.ts",
  "js/buzz/sounds.ts",
  "js/canvas-grid.ts",
  "js/chirp/media.ts",
  "js/clipart.ts",
  "js/clipboard.ts",
  "js/code-editor.ts",
  "js/components/seek-bar.ts",
  "js/components/virtual-list.ts",
  "js/components/yore-select.ts",
  "js/cursor-paths.ts",
  "js/cursor.ts",
  "js/desktop-obstacles.ts",
  "js/desktop/context-menu.ts",
  "js/desktop/icon-drag.ts",
  "js/desktop/index.ts",
  "js/dialog.ts",
  "js/document-window.ts",
  "js/drop-targets.ts",
  "js/emscripten-types.ts",
  "js/export-pdf.ts",
  "js/fancytext.ts",
  "js/file-opener.ts",
  "js/folder-sync/status-window.ts",
  "js/folder-view.ts",
  // js/gecko/ is a cross-app service (hoisted like js/mail/, js/buddies/ —
  // the toolkit WebView widget injects createGeckoEngine()), not an app, so
  // it falls outside the js/apps/ skip above. These three own the one
  // irreducibly-imperative surface (the injected engine's canvas + its popup
  // surfaces) — the same DOM-typed-driver shape as a js/apps/**/*-window.ts
  // driver, just organized under js/gecko/ because the engine is shared.
  // boot.ts + index.ts are also listed in tsconfig.drivers.json.
  "js/gecko/boot.ts",
  "js/gecko/index.ts",
  "js/gecko/popup-host.ts",
  "js/gui-app.ts",
  "js/html-canvas.ts",
  "js/icon-glyph.ts",
  "js/icon-tile.ts",
  "js/identicon.ts",
  "js/input-capture.ts",
  "js/keyboard.ts",
  "js/lib/toy-shell.ts",
  "js/linux/kernel-service.ts",
  "js/linux/wayland-compositor.ts",
  "js/long-press.ts",
  "js/main.ts",
  "js/meta-tracker.ts",
  "js/midi-fluidsynth.ts",
  "js/midi-playback.ts",
  "js/mobile.ts",
  "js/net-web/iframe-nav.ts",
  "js/network/status-window.ts",
  "js/notify.ts",
  "js/open-with-dialog.ts",
  "js/packages/verify.ts",
  "js/preview-stamp.ts",
  "js/properties-window.ts",
  "js/run-dialog.ts",
  "js/screensaver-orchestrator.ts",
  "js/screensaver-runner.ts",
  "js/scripting/droplets.ts",
  "js/scripting/system-events.ts",
  "js/shadow-selection.ts",
  "js/shell-server/ssh.ts",
  "js/splitter.ts",
  "js/ssh-client.ts",
  "js/state.ts",
  "js/taskbar/clock.ts",
  "js/taskbar/context-menu.ts",
  "js/taskbar/drag-reorder.ts",
  "js/taskbar/edge.ts",
  "js/taskbar/elements.ts",
  "js/taskbar/index.ts",
  "js/taskbar/quick-launch.ts",
  "js/taskbar/show-desktop.ts",
  "js/taskbar/start-menu.ts",
  "js/taskbar/task-buttons.ts",
  "js/taskbar/task-preview.ts",
  "js/taskbar/tray.ts",
  "js/taskbar/volume.ts",
  "js/tooltip.ts",
  "js/tts/index.ts",
  "js/types/globals.d.ts",
  "js/vfs/host-mount.ts",
  "js/vfs/index.ts",
  "js/vfs/mounters.ts",
  "js/virtual-desktops.ts",
  "js/vnet/wan/consent.ts",
  "js/wasm-canvas.ts",
  "js/wasm-worker/basilisk-host.ts",
  "js/wasm-worker/worker-host.ts",
  "js/window-actions.ts",
  "js/window-effects/burn.ts",
  "js/window-effects/cube.ts",
  "js/window-effects/genie.ts",
  "js/window-effects/gl-stage.ts",
  "js/window-effects/prefs.ts",
  "js/window-effects/wobbly.ts",
  "js/window-manager/cluster.ts",
  "js/window-manager/dialog-host.ts",
  "js/window-manager/index.ts",
  "js/window-manager/window-el.ts",
  "js/window-shortcuts.ts",
  "js/window-snap-prefs.ts",
  "js/windows.ts",
  "js/wren/app-dispatch.ts",
  "js/yorelink/share-dialogs.ts",
]);

const root = process.cwd();
const files = [];
const walk = (p) => {
  for (const e of readdirSync(p)) {
    const full = join(p, e);
    if (statSync(full).isDirectory()) {
      if (relative(root, full) === "js/apps") continue; // gated by check-app-nodom/check-appjs-dom
      walk(full);
    } else if (/\.(js|ts|tsx)$/.test(full) && !/\.test\.(js|ts)$/.test(full)) {
      files.push(full);
    }
  }
};
walk(join(root, "js"));

const newDomFindings = []; // hits in files NOT on the list → new DOM, rejected
const nowClean = []; // listed files with zero hits → ratchet: delete the entry
const seen = new Set();

for (const file of files) {
  const rel = relative(root, file);
  seen.add(rel);
  const src = ts.createSourceFile(rel, readFileSync(file, "utf8"), ts.ScriptTarget.ES2022, true);
  const fileHits = [];
  const visit = (node) => {
    if (ts.isIdentifier(node)) {
      const name = node.text;
      if (DOM_GLOBALS.has(name) || HTML_ELEMENT_RE.test(name)) {
        const parent = node.parent;
        const isPropertyKey =
          (ts.isPropertyAssignment(parent) ||
            ts.isMethodDeclaration(parent) ||
            ts.isPropertySignature(parent)) &&
          parent.name === node;
        const isAccessName = ts.isPropertyAccessExpression(parent) && parent.name === node;
        const isBindingKey = ts.isBindingElement(parent) && parent.propertyName === node;
        if (!isPropertyKey && !isAccessName && !isBindingKey) {
          const { line } = src.getLineAndCharacterOfPosition(node.getStart());
          fileHits.push(`${rel}:${line + 1}: free reference to \`${name}\``);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(src);
  if (fileHits.length && !DOM_FILES.has(rel)) newDomFindings.push(...fileHits);
  if (!fileHits.length && DOM_FILES.has(rel)) nowClean.push(rel);
}

const stale = [...DOM_FILES].filter((f) => !seen.has(f)); // deleted/moved files

let failed = false;
if (newDomFindings.length) {
  failed = true;
  console.error("✗ sharedjs-DOM ratchet: NEW DOM use in shared js/ (#627/#874).\n");
  for (const f of newDomFindings) console.error("  " + f);
  console.error(
    `\n${newDomFindings.length} DOM reference(s) in file(s) outside the measured DOM_FILES ` +
      "set. Shared js/ is being ratcheted DOWN to DOM-free program code — route the DOM " +
      "reach through sdk/platform/ (add a primitive if one is missing), or justify a new " +
      "DOM_FILES entry in review (the list is delete-only by contract; growing it is the " +
      "exception, not the workaround).",
  );
}
if (stale.length || nowClean.length) {
  failed = true;
  console.error("\n✗ sharedjs-DOM ratchet: the DOM_FILES ledger is stale — turn the ratchet.\n");
  for (const f of stale) console.error(`  ${f}: no longer exists — delete its DOM_FILES entry`);
  for (const f of nowClean)
    console.error(`  ${f}: now DOM-free — delete its DOM_FILES entry (entries only shrink)`);
}
if (failed) process.exit(1);

console.log(
  `✓ sharedjs-DOM ratchet: ${files.length} shared js/ files checked; ` +
    `${DOM_FILES.size} enumerated DOM files remain, no new DOM outside the ledger.`,
);
