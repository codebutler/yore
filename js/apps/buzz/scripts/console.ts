// Buzz Console — singleton cb-window that shows every script's
// Sys.print output and any compile/runtime errors. Lines are kept in an
// in-memory ring buffer (LINE_CAP) whether or not the window is mounted,
// so when the user opens it later they see backlog. On the first script
// error each session the window auto-opens so the user notices something
// went wrong; subsequent errors just append silently. The Scripts menu
// in step 6 adds a "Show Console" item that calls showConsole() too.

import { mountWindow } from "../../../app-mount.ts";
import { showWindowGroup } from "../../../window-actions.ts";
import { update as updateTray } from "../../../taskbar/tray.ts";

const LINE_CAP = 1000;
const lines: { text: string; isError: boolean }[] = [];
let logEl: HTMLPreElement | null = null;
let statsEl: HTMLElement | null = null;
let scriptCount = 0;
let errorCount = 0;
let autoShownThisSession = false;

function buildBody() {
  const root = document.createElement("div");
  root.style.cssText =
    "display:flex;flex-direction:column;height:100%;background:var(--bg-window);";
  root.innerHTML = `
    <pre class="buzz-console-log" style="flex:1;margin:0;padding:8px;overflow:auto;font-family:'VT323',monospace;font-size:14px;white-space:pre-wrap;color:rgb(var(--c-fg));"></pre>
    <cb-statusbar><span class="buzz-console-stats"></span></cb-statusbar>
  `;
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
  statsEl.textContent = s + e;
}

function appendDom(text: string, isError: boolean) {
  if (!logEl) return;
  if (isError) {
    const span = document.createElement("span");
    span.style.color = "rgb(var(--c-fg-error, 220 60 60))";
    span.textContent = text + "\n";
    logEl.appendChild(span);
  } else {
    logEl.appendChild(document.createTextNode(text + "\n"));
  }
  logEl.scrollTop = logEl.scrollHeight;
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
    setup: (_win: unknown, root: ParentNode) => {
      logEl = root.querySelector(".buzz-console-log") as HTMLPreElement | null;
      statsEl = root.querySelector(".buzz-console-stats") as HTMLElement | null;
      // Replay buffer into the freshly-mounted DOM.
      if (logEl) logEl.textContent = "";
      for (const { text, isError } of lines) appendDom(text, isError);
      renderStats();
    },
  });
  showWindowGroup(win);
  return win;
}
