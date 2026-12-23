// Buzz Console orchestrator — owns buffering, counters, window policy, and
// retained-view lifetime. UI composition lives in console-view.ts.

import { mountToolkitWindow } from "../../../sdk/system/windows/toolkit-app.ts";
import { showWindowGroup, destroyWindowGroup } from "../../../sdk/system/windows.ts";
import { update as updateTray } from "../../../sdk/system/tray.ts";
import type { ConsoleEntryKind, Window } from "../../../sdk/gui/toolkit.ts";
import { interpretRepl, needsMore, type WrenDebugVariable } from "../../../sdk/wren/index.ts";
import { buildConsoleView, type ConsoleViewHandle, type ScriptEntry } from "./console-view.ts";
import { effect } from "../../../sdk/gui/toolkit.ts";
import { createWrenLanguageService } from "../../../sdk/wren/language/service.ts";
import { wrenLibrary } from "../../../sdk/wren/language/desktop.ts";

const LINE_CAP = 1000;
const lines: { script: string; text: string; kind: ConsoleEntryKind }[] = [];
let consoleWin: Window | null = null;
let consoleView: ConsoleViewHandle | null = null;
let consoleMount: Promise<void> | null = null;
let scriptCount = 0;
let errorCount = 0;
let waitingCount = 0;
let stdoutCount = 0;
let autoShownThisSession = false;
type ScriptVM = {
  source?: string;
  vm: {
    interpret(src: string): Promise<unknown>;
    inspectGlobals?: () => Promise<WrenDebugVariable[]>;
  };
};
let scriptVMs: ReadonlyMap<string, ScriptVM> = new Map();
// Every script this run has heard from, in order, live or not: a script that
// failed to load has no VM, but its errors still need a row to be read from.
const scriptOrder: string[] = [];
const scriptErrors = new Map<string, number>();
/** The scripts that compute and do not answer, each with what ends that. */
const hungScripts = new Map<string, () => void>();
/** Those the Console has been opened for: once each, until a reload. */
const shownHung = new Set<string>();
let selectedScript: string | null = null;
let inspectorTimer: ReturnType<typeof setInterval> | null = null;
let inspecting: ScriptVM | null = null;
let replEpoch = 0;
let replBuffer = "";
let replCounter = 0;
/** Each script's lines run in order; none waits for another script's. */
const replQueues = new Map<string, Promise<void>>();
let promptSource = "";
const language = createWrenLanguageService({
  library: () => wrenLibrary().get(),
  provider: {
    units: () => [
      { id: "script", source: selectedScript ? (scriptVMs.get(selectedScript)?.source ?? "") : "" },
      { id: "repl", source: promptSource, scratch: true },
    ],
  },
});

function scriptEntries(): ScriptEntry[] {
  const names = [...scriptOrder];
  for (const name of scriptVMs.keys()) if (!names.includes(name)) names.push(name);
  return names.map((name) => ({
    name,
    live: scriptVMs.has(name),
    errors: scriptErrors.get(name) ?? 0,
  }));
}

function renderScripts(): void {
  consoleView?.handle.setScripts(scriptEntries(), selectedScript);
}

function selectScript(name: string | null): void {
  if (name === selectedScript) return;
  selectedScript = name;
  replBuffer = "";
  consoleView?.handle.continuation(false);
  renderScripts();
  renderTranscript();
  updateCompletion();
  void refreshInspector();
}

function noteScript(name: string): void {
  if (!name || scriptOrder.includes(name)) return;
  scriptOrder.push(name);
  if (!selectedScript) selectScript(name);
  else renderScripts();
}

function updateCompletion(): void {
  consoleView?.handle.prompt.promptEditor()?.completions(language.completionScope("repl"));
}

function renderTranscript(): void {
  consoleView?.handle.clear();
  for (const line of lines) {
    if (line.script === selectedScript || (!selectedScript && !line.script))
      consoleView?.handle.append(line.text, line.kind);
  }
}

function timeStr() {
  const d = new Date();
  return [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}

export function statsText(): string {
  const scripts = `${String(scriptCount)} script${scriptCount === 1 ? "" : "s"} loaded`;
  const errors =
    errorCount > 0 ? ` · ${String(errorCount)} error${errorCount === 1 ? "" : "s"}` : "";
  const waiting =
    waitingCount > 0
      ? ` · ${String(waitingCount)} script${waitingCount === 1 ? " is" : "s are"} waiting`
      : "";
  return scripts + waiting + errors;
}

function renderStats() {
  consoleView?.handle.setStats(statsText());
}

function appendLine(script: string, text: string, kind: ConsoleEntryKind) {
  if (kind === "stdout") stdoutCount += text.length || 1;
  lines.push({ script, text, kind });
  if (lines.length > LINE_CAP) lines.shift();
  if (script === selectedScript || (!selectedScript && !script))
    consoleView?.handle.append(text, kind);
}

function stopRepl(): void {
  replEpoch++;
  replBuffer = "";
  replQueues.clear();
}

async function refreshInspector(): Promise<void> {
  const view = consoleView;
  const name = selectedScript;
  if (!view) return;
  const script = name ? scriptVMs.get(name) : undefined;
  const inspect = script?.vm.inspectGlobals;
  if (!script || !inspect) {
    view.handle.setInspector(
      !name ? "No VM selected." : script ? "VM unavailable." : "Not loaded.",
    );
    return;
  }
  if (name && hungScripts.has(name)) {
    view.handle.setInspector("Not responding.");
    return;
  }
  if (inspecting === script) return;
  inspecting = script;
  try {
    const globals = await inspect();
    if (view === consoleView && name === selectedScript) view.handle.setInspector(globals);
  } catch {
    if (view === consoleView && name === selectedScript)
      view.handle.setInspector("VM unavailable.");
  } finally {
    if (inspecting === script) inspecting = null;
  }
}

async function runRepl(source: string, name: string, epoch: number): Promise<void> {
  if (epoch !== replEpoch) return;
  try {
    const script = scriptVMs.get(name);
    if (!script) {
      appendLine(name, `${name} is no longer loaded.`, "info");
      return;
    }
    const { timing } = await interpretRepl(
      async (code) => {
        const result = await script.vm.interpret(code);
        return typeof result === "number" ? result : 0;
      },
      source,
      replCounter++,
      { getStdoutCount: () => stdoutCount },
    );
    if (epoch === replEpoch) appendLine(name, timing, "info");
    void refreshInspector();
  } catch (error) {
    if (epoch === replEpoch)
      appendLine(name, error instanceof Error ? error.message : String(error), "error");
  }
}

function submitRepl(line: string): void {
  const name = selectedScript;
  if (!name || !scriptVMs.has(name)) {
    appendLine(name ?? "", "Load a script and select its VM to run Wren.", "info");
    return;
  }
  appendLine(name, `${replBuffer ? "…" : ">"} ${line}`, "input");
  replBuffer += (replBuffer ? "\n" : "") + line;
  if (needsMore(replBuffer)) {
    consoleView?.handle.continuation(true);
    return;
  }
  const source = replBuffer;
  replBuffer = "";
  consoleView?.handle.continuation(false);
  if (!source.trim()) return;
  const epoch = replEpoch;
  const before = replQueues.get(name) ?? Promise.resolve();
  replQueues.set(
    name,
    before.then(() => runRepl(source, name, epoch)),
  );
}

/** The registry calls this after load/reload so the picker lists live VMs. */
export function setScriptVMs(vms: ReadonlyMap<string, ScriptVM>): void {
  scriptVMs = vms;
  const names = [...vms.keys()];
  if (!names.length) {
    stopRepl();
    replCounter = 0;
  }
  const known = scriptEntries().map((entry) => entry.name);
  if (selectedScript && known.includes(selectedScript)) {
    renderScripts();
    updateCompletion();
    void refreshInspector();
  } else {
    selectScript(known[0] ?? null);
    renderScripts();
  }
}

function releaseConsole(view: ConsoleViewHandle): void {
  stopRepl();
  if (inspectorTimer) clearInterval(inspectorTimer);
  inspectorTimer = null;
  view.dispose();
  if (consoleView !== view) return;
  // A view's dispose only clears content; drop the ad-hoc frame as well so a
  // released console does not linger as an empty registered window. On the
  // × path the window is already closing and this is a no-op.
  if (consoleWin) destroyWindowGroup(consoleWin);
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
        width: 820,
        height: 400,
      },
      (chrome) =>
        buildConsoleView(chrome, submitRepl, selectScript, (name) => hungScripts.get(name)?.()),
    );
    if (!value) throw new Error("Buzz Console view did not mount");
    consoleWin = win;
    consoleView = value;
    value.handle.clear();
    value.handle.prompt.onPromptChange((text) => {
      promptSource = text;
      updateCompletion();
    });
    win.own(
      effect(() => {
        wrenLibrary().get();
        updateCompletion();
      }),
    );
    renderTranscript();
    value.handle.setStats(statsText());
    renderScripts();
    value.handle.setNotResponding([...hungScripts.keys()]);
    updateCompletion();
    void refreshInspector();
    inspectorTimer = setInterval(() => void refreshInspector(), 1000);
    win.onUnload(() => {
      releaseConsole(value);
    });
  })().finally(() => {
    consoleMount = null;
  });
  return consoleMount;
}

export function append(scriptName: string, line: string, isError = false) {
  const prefix = `[${timeStr()}] [${scriptName}]`;
  const text = isError ? `${prefix} ERROR: ${line}` : `${prefix} ${line}`;
  noteScript(scriptName);
  appendLine(scriptName, text, isError ? "error" : "stdout");
  if (isError) {
    errorCount++;
    scriptErrors.set(scriptName, (scriptErrors.get(scriptName) ?? 0) + 1);
    renderScripts();
    if (!autoShownThisSession) {
      autoShownThisSession = true;
      // Open on the script that failed, so its error is what shows.
      selectScript(scriptName);
      showConsole().catch(() => {});
      updateTray("buzz", { attention: true });
    }
  }
  renderStats();
}

/** A script does not respond, and what ends the code it runs; null once it
 *  does again, or is gone. The Console opens on it, the first time. */
export function noteNotResponding(name: string, end: (() => void) | null) {
  if (end) hungScripts.set(name, end);
  else if (!hungScripts.delete(name)) return;
  consoleView?.handle.setNotResponding([...hungScripts.keys()]);
  if (!end || shownHung.has(name)) return;
  shownHung.add(name);
  selectScript(name);
  showConsole().catch(() => {});
  updateTray("buzz", { attention: true });
}

export function noteLoaded() {
  scriptCount++;
  renderStats();
}

export function noteUnloaded() {
  scriptCount = Math.max(0, scriptCount - 1);
  renderStats();
}

/** A script the user has not allowed to run yet. */
export function noteWaiting() {
  waitingCount++;
  renderStats();
}

export function resetForReload() {
  scriptCount = 0;
  waitingCount = 0;
  errorCount = 0;
  scriptOrder.length = 0;
  scriptErrors.clear();
  shownHung.clear();
  renderScripts();
  renderStats();
}

export function disposeConsole(): void {
  if (consoleView) releaseConsole(consoleView);
  else stopRepl();
}

export async function showConsole() {
  await ensureConsole();
  if (!consoleWin) throw new Error("Buzz Console window did not mount");
  showWindowGroup(consoleWin);
  consoleView?.handle.focusPrompt();
  return consoleWin;
}
