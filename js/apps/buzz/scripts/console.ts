// Buzz Console — singleton yore-window that shows every script's
// Sys.print output and any compile/runtime errors. Lines are kept in an
// in-memory ring buffer (LINE_CAP) whether or not the window is mounted,
// so when the user opens it later they see backlog. On the first script
// error each session the window auto-opens so the user notices something
// went wrong; subsequent errors just append silently. The Scripts menu
// in step 6 adds a "Show Console" item that calls showConsole() too.
//
// DOM-free (#627 Phase 3): checked with the no-DOM lib by
// tsconfig.nodom.json. buildBody() constructs its own markup with
// `createEl`/`El` and returns the root `El` itself — `mountWindow`'s
// `body` field accepts an `El` directly (js/app-mount.ts already unwraps
// `El.raw` internally), so this file never reads `.raw`. logEl/statsEl are
// captured as direct references while building (not re-resolved via a
// selector query afterward), so `setup()` needs no root/window param at
// all and this file never calls `wrapUnknown`.

import { createEl, type El } from "../../../../sdk/platform/dom.ts";
import { mountWindow } from "../../../app-mount.ts";
import { showWindowGroup } from "../../../window-actions.ts";
import { update as updateTray } from "../../../taskbar/tray.ts";

const LINE_CAP = 1000;
const lines: { text: string; isError: boolean }[] = [];
let logEl: El | null = null;
let statsEl: El | null = null;
let scriptCount = 0;
let errorCount = 0;
let autoShownThisSession = false;

function buildBody(): El {
  const root = createEl("div");
  root.style("display", "flex");
  root.style("flex-direction", "column");
  root.style("height", "100%");
  root.style("background", "var(--bg-window)");

  const log = createEl("pre");
  log.addClass("buzz-console-log");
  log.style("flex", "1");
  log.style("margin", "0");
  log.style("padding", "8px");
  log.style("overflow", "auto");
  log.style("font-family", "'VT323',monospace");
  log.style("font-size", "14px");
  log.style("white-space", "pre-wrap");
  log.style("color", "rgb(var(--c-fg))");
  logEl = log;

  const statusbar = createEl("yore-statusbar");
  const stats = createEl("span");
  stats.addClass("buzz-console-stats");
  statusbar.append(stats);
  statsEl = stats;

  root.append(log);
  root.append(statusbar);

  return root;
}

function timeStr() {
  const d = new Date();
  return [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}

function renderStats() {
  if (!statsEl) return;
  const s = `${scriptCount} script${scriptCount === 1 ? "" : "s"} loaded`;
  const e = errorCount > 0 ? ` · ${errorCount} error${errorCount === 1 ? "" : "s"}` : "";
  statsEl.text(s + e);
}

function appendDom(text: string, isError: boolean) {
  if (!logEl) return;
  if (isError) {
    const span = createEl("span");
    span.style("color", "rgb(var(--c-fg-error, 220 60 60))");
    span.text(text + "\n");
    logEl.append(span);
  } else {
    const textNode = createEl("span");
    textNode.text(text + "\n");
    logEl.append(textNode);
  }
  logEl.setScrollTop(logEl.scrollHeight());
}

export function append(scriptName: string, line: string, isError = false) {
  const prefix = `[${timeStr()}] [${scriptName}]`;
  const text = isError ? `${prefix} ERROR: ${line}` : `${prefix} ${line}`;
  lines.push({ text, isError });
  if (lines.length > LINE_CAP) lines.shift();
  if (isError) {
    errorCount++;
    if (!autoShownThisSession) {
      autoShownThisSession = true;
      showConsole().catch(() => {});
      // Pulse the Buzz tray icon so the user notices a script went
      // sideways even if the console window is hidden behind others.
      updateTray("buzz", { attention: true });
    }
  }
  appendDom(text, isError);
  renderStats();
}

export function noteLoaded() {
  scriptCount++;
  renderStats();
}

export function noteUnloaded() {
  scriptCount = Math.max(0, scriptCount - 1);
  renderStats();
}

export function resetForReload() {
  scriptCount = 0;
  errorCount = 0;
  renderStats();
}

export async function showConsole() {
  const win = await mountWindow({
    app: "buzz",
    title: "Buzz Console",
    singleton: true,
    width: 640,
    height: 360,
    body: buildBody,
    // Runs once per actual mount (skipped on a singleton cache hit, same as
    // body) — logEl/statsEl are already fresh from buildBody, so this just
    // replays the buffer into the newly-built DOM.
    setup: () => {
      if (logEl) logEl.text("");
      for (const { text, isError } of lines) appendDom(text, isError);
      renderStats();
    },
  });
  showWindowGroup(win);
  return win;
}
