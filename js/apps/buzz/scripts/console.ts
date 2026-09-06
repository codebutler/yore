// Buzz Console — singleton yore-window that shows every script's
// Sys.print output and any compile/runtime errors. Lines are kept in an
// in-memory ring buffer (LINE_CAP) whether or not the window is mounted,
// so when the user opens it later they see backlog. On the first script
// error each session the window auto-opens so the user notices something
// went wrong; subsequent errors just append silently. The Scripts menu
// in step 6 adds a "Show Console" item that calls showConsole() too.
//
// DOM-free: buildBody() composes named Widgets and mountWindow accepts the
// root Widget directly. The output and status Widgets are retained as typed
// references, so setup needs no root/window parameter or selector lookup.

import { mountWindow } from "../../../app-mount.ts";
import { showWindowGroup } from "../../../window-actions.ts";
import { update as updateTray } from "../../../taskbar/tray.ts";
import {
  Box,
  CodeBlock,
  Span,
  StatusBar,
  bgWindow,
  danger,
  fg,
} from "../../../../sdk/gui/toolkit.ts";

const LINE_CAP = 1000;
const lines: { text: string; isError: boolean }[] = [];
let logEl: CodeBlock | null = null;
let statsEl: Span | null = null;
let scriptCount = 0;
let errorCount = 0;
let autoShownThisSession = false;

function buildBody(): Box {
  logEl = new CodeBlock()
    .grow()
    .minH(0)
    .m(0)
    .p(8)
    .scroll()
    .font("'VT323',monospace")
    .size(14)
    .whiteSpace("pre-wrap")
    .color(fg());
  statsEl = new Span();
  return new Box()
    .flexCol()
    .h("100%")
    .bg(bgWindow())
    .child(logEl)
    .child(new StatusBar().child(statsEl));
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
    logEl.child(new Span(text + "\n").color(danger()));
  } else {
    logEl.child(new Span(text + "\n"));
  }
  logEl.resetScroll(Number.MAX_SAFE_INTEGER);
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
      logEl?.clearChildren();
      for (const { text, isError } of lines) appendDom(text, isError);
      renderStats();
    },
  });
  showWindowGroup(win);
  return win;
}
