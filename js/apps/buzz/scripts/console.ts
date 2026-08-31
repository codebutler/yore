// Buzz Console orchestrator — owns buffering, counters, window policy, and
// retained-view lifetime. UI composition lives in console-view.ts.

import { mountToolkitWindow, onWindowClose } from "../../../gui-app.ts";
import { showWindowGroup } from "../../../window-actions.ts";
import { update as updateTray } from "../../../taskbar/tray.ts";
import type { WindowHandle } from "../../../../sdk/platform/window.ts";
import { buildConsoleView, type ConsoleViewHandle } from "./console-view.ts";

const LINE_CAP = 1000;
const lines: { text: string; isError: boolean }[] = [];
let consoleWin: WindowHandle | null = null;
let consoleView: ConsoleViewHandle | null = null;
let consoleMount: Promise<void> | null = null;
let scriptCount = 0;
let errorCount = 0;
let autoShownThisSession = false;

function timeStr() {
  const d = new Date();
  return [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}

function statsText(): string {
  const scripts = `${scriptCount} script${scriptCount === 1 ? "" : "s"} loaded`;
  const errors = errorCount > 0 ? ` · ${errorCount} error${errorCount === 1 ? "" : "s"}` : "";
  return scripts + errors;
}

function renderStats() {
  consoleView?.setStats(statsText());
}

function appendView(text: string, isError: boolean) {
  consoleView?.append(text, isError);
}

function releaseConsole(view: ConsoleViewHandle): void {
  view.dispose();
  if (consoleView !== view) return;
  consoleView = null;
  consoleWin = null;
}

async function ensureConsole(): Promise<void> {
  if (consoleWin && consoleView) return;
  if (consoleMount) return consoleMount;
  consoleMount = (async () => {
    const { win, value } = await mountToolkitWindow(
      {
        app: "buzz",
        title: "Buzz Console",
        width: 640,
        height: 360,
      },
      (chrome) => buildConsoleView(chrome),
    );
    if (!value) throw new Error("Buzz Console view did not mount");
    consoleWin = win;
    consoleView = value;
    value.clear();
    for (const { text, isError } of lines) value.append(text, isError);
    value.setStats(statsText());
    onWindowClose(win, () => releaseConsole(value));
  })().finally(() => {
    consoleMount = null;
  });
  return consoleMount;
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
      updateTray("buzz", { attention: true });
    }
  }
  appendView(text, isError);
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

export function disposeConsole(): void {
  if (consoleView) releaseConsole(consoleView);
}

export async function showConsole() {
  await ensureConsole();
  if (!consoleWin) throw new Error("Buzz Console window did not mount");
  showWindowGroup(consoleWin);
  return consoleWin;
}
