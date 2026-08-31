// index.ts — Butler's DOM-free orchestrator (toolkit). Owns the app lifecycle
// (a tray-resident singleton companion window), the persisted-for-context
// conversation, the LLM turn orchestration (plain streamText + the grammar/
// native tool loops, all off the main thread via the existing worker in
// llm.js), the model + TTS-engine selection, the tray icon + context menu +
// settings window, and the Microsoft Agent character verbs (play/speak/think/
// moveTo/gestureAt/stop/animations) — exported from create() so scripting and
// Butler's own tell_app can drive the character.
//
// The toolkit split: view.ts builds the chrome (state label, input, statusbar)
// as widgets; butler-window.ts (the DOM-typed driver) owns the irreducibly
// imperative half — the robot sprite, the mouth-waveform canvas, and the
// playback-synced reply reveal; store.ts holds the reactive UI state. agent.js,
// llm.js, tool-loop.js, tool-protocol.js, tools.js, models.js, storage.js, and
// worker.js are shared DOM-free service modules, imported unchanged. No
// module-level mutable state — create() builds a fresh instance per launch.

import { toolkitApp, mountToolkitWindow } from "../../gui-app.ts";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.ts";
import { openMenu } from "../../../sdk/gui/menu.ts";
import * as tray from "../../taskbar/tray.ts";
import {
  toggleAppVisibility,
  quitApp,
  openApp,
  appsByKind,
  listRunningProcesses,
} from "../../app-registry.ts";
import { installProactive, type ProactiveHandle } from "./proactive.ts";
import type { ProactiveMode, TipChoice, TipPresentation } from "./proactive-tips.ts";
import type { ButlerProactiveMode } from "./store.ts";
import { getAwareness } from "../../awareness-state.ts";
import {
  MODELS,
  DEFAULT_MODEL_ID,
  TOOL_CONTEXT_WINDOW,
  modelById,
  modelSupportsNativeTools,
} from "./models.ts";
import { streamText, z } from "../../../vendor/web-llm/web-llm.mjs";
import { TOOLS } from "./tools.ts";
import { runGrammarToolTurn, runNativeToolTurn, type ToolTurnDeps } from "./tool-loop.ts";
import * as llm from "./llm.ts";
import { STANDARD_ANIMATIONS } from "./agent.ts";
import { groupedEngines, DEFAULT_ENGINE } from "../../tts/voices/index.ts";
import { now } from "../../time.ts";
import { createButlerStore } from "./store.ts";
import { formatSize } from "./butler-model.ts";
import { buildButlerView } from "./view.ts";
import { buildButlerSettingsView } from "./settings-view.ts";
import { createButlerDriver, type ButlerDriver } from "./butler-window.ts";
import { presentProactiveTip } from "./proactive-present.ts";
import type { ButlerViewHandle } from "./view.ts";
import type { ButlerSettingsHandle } from "./settings-view.ts";
import type { ModelMessage, JSONValue } from "ai";

// index.ts is DOM-free (no-DOM gate, tsconfig.nodom.json's webworker-only
// lib), so `addEventListener`/`removeEventListener` on globalThis need a
// structural view instead of the real (dom-lib) Window type — this file only
// ever listens for "unhandledrejection" (the engine-error race in
// streamReply below).
interface UnhandledRejectionTarget {
  addEventListener?(
    type: "unhandledrejection",
    listener: (ev: PromiseRejectionEvent) => void,
  ): void;
  removeEventListener?(
    type: "unhandledrejection",
    listener: (ev: PromiseRejectionEvent) => void,
  ): void;
}
const g = globalThis as unknown as UnhandledRejectionTarget;
const TRAY_ID = "butler";

function proactiveDebug(...args: unknown[]): void {
  try {
    const g = globalThis as unknown as { localStorage?: { getItem(k: string): string | null } };
    if (g.localStorage?.getItem("yore.butler.proactiveDebug") === "1") {
      console.log("[butler-proactive]", ...args);
    }
  } catch {
    /* ignore */
  }
}

export function create() {
  const store = createButlerStore();
  let driver: ButlerDriver | null = null;
  let viewHandle: (ButlerViewHandle & { dispose?: () => void }) | null = null;
  let abort: AbortController | null = null;
  let proactive: ProactiveHandle | null = null;

  // Opaque yore-window handle (see gui-app.ts's mountToolkitWindow) — passed
  // straight through to showWindowGroup/hideWindowGroup, never touched
  // directly, so it's genuinely opaque data rather than a DOM type this
  // DOM-free module can't reference under the no-DOM gate.
  let settingsWin: unknown = null;
  let settingsHandle: ButlerSettingsHandle | null = null;
  let settingsPromise: Promise<void> | null = null;

  const app = toolkitApp(
    {
      app: "butler",
      title: "B.U.T.L.E.R.",
      label: "B.U.T.L.E.R.",
      singleton: true,
      utility: true,
      alwaysOnTop: true,
      noTaskButton: true,
      noMinimize: true,
      noMaximize: true,
      center: true,
      minimized: true,
      hideOnClose: true,
      width: 360,
      height: 120,
      minWidth: 360,
      minHeight: 120,
    },
    (chrome) => {
      const handle = buildButlerView(chrome, {
        store,
        onSend: (t) => void onSendClicked(t),
        onEscape: () => onEscClicked(),
        makeDriver: (charEl, replyEl, driverChrome) => {
          driver = createButlerDriver(charEl, replyEl, driverChrome, {
            store,
            onSettingsMenu: (x, y) => openSettingsMenu(x, y),
            onCharacterClick: () => onCharacterClick(),
          });
        },
      });
      viewHandle = handle;
      return handle;
    },
    {
      onShow: () => void onShow(),
      onHide: () => driver?.stopSpeaking(),
      onQuit: (h) => onQuitWindow(h),
    },
  );

  // ── lifecycle ──────────────────────────────────────────────────────────
  async function onShow(): Promise<void> {
    ensureTrayIcon();
    if (!store.chat) {
      const prefs = store.loadPrefs();
      store.newChat({ model: prefs.model, voice: prefs.voice, tools: prefs.tools });
      if (prefs.engine) driver?.setEngine(prefs.engine);
    }
    ensureProactive();
    store.loaded.set(llm.isLoaded());
    // Auto-wake on launch (and on first show after a quit-induced unload).
    if (store.chat && !llm.isLoaded() && !store.loading.get()) {
      loadActiveModel().catch((e) => console.error("[butler] auto-wake failed", e));
    }
  }

  function onQuitWindow(h: ButlerViewHandle & { dispose?: () => void }): void {
    stopSpeaking();
    proactive?.dispose();
    proactive = null;
    driver?.teardown();
    h.dispose?.();
    settingsHandle?.dispose();
    store.dispose();
    tray.remove(TRAY_ID);
    void llm.unload();
    driver = null;
    viewHandle = null;
  }

  function readProactiveMode(): ProactiveMode {
    const mode = store.loadPrefs().proactive;
    if (mode === "off" || mode === "tray" || mode === "tips") return mode;
    return "tips";
  }

  function ensureProactive(): void {
    if (proactive) return;
    proactive = installProactive({
      getMode: readProactiveMode,
      isDismissed: (id) => (store.loadPrefs().dismissedTips || []).includes(id),
      dismiss: (id, forever) => {
        if (!forever) return;
        const prefs = store.loadPrefs();
        const set = new Set(prefs.dismissedTips || []);
        set.add(id);
        store.savePrefs({ ...prefs, dismissedTips: [...set] });
      },
      isBusy: () => store.generating.get() || store.loading.get() || store.speaking.get(),
      isModelLoaded: () => llm.isLoaded(),
      complete: (system, user) => completeProactive(system, user),
      present: (tip, mode) => presentTip(tip, mode),
      dbg: proactiveDebug,
    });
  }

  async function completeProactive(system: string, user: string): Promise<string> {
    const model = llm.getModel();
    if (!model) return '{"action":"silent"}';
    const result = streamText({
      model,
      system,
      messages: [{ role: "user", content: user }],
      abortSignal: undefined,
    });
    let acc = "";
    for await (const chunk of result.textStream) {
      acc += chunk;
    }
    return acc;
  }

  async function presentTip(tip: TipPresentation, mode: ProactiveMode): Promise<void> {
    if (mode === "tray") {
      tray.update(TRAY_ID, { attention: true, label: "B.U.T.L.E.R. — tip waiting" });
      return;
    }
    tray.update(TRAY_ID, { attention: true, label: "B.U.T.L.E.R. — tip waiting" });
    await app.show();
    if (tip.animation) await driver?.play(tip.animation);
    const prefs = store.loadPrefs();
    const speak = tip.speak !== false && prefs.proactiveVoice !== false && store.voiceOn();
    await presentProactiveTip({
      driver,
      tip,
      speak,
      onChoice: (choiceId, dontShowAgain) => {
        void onTipChoice(tip, choiceId, dontShowAgain);
      },
      isPending: () => proactive?.pending() === tip,
      onSpeakError: (error) => {
        console.error("[butler] proactive tip speech failed", error);
      },
    });
  }

  async function onTipChoice(
    tip: TipPresentation,
    choiceId: string,
    dontShowAgain: boolean,
  ): Promise<void> {
    const choice = tip.choices.find((c) => c.id === choiceId);
    tray.update(TRAY_ID, { attention: false, label: "B.U.T.L.E.R." });
    driver?.clearReply();
    driver?.setTipExpanded(false);
    if (dontShowAgain || choice?.action.kind === "dismiss_forever") {
      proactive?.dismissPending(true);
    } else {
      proactive?.clearPending();
    }
    if (!choice) return;
    await runChoiceAction(tip, choice);
  }

  async function runChoiceAction(tip: TipPresentation, choice: TipChoice): Promise<void> {
    const action = choice.action;
    if (action.kind === "dismiss" || action.kind === "dismiss_forever") return;
    if (action.kind === "wake") {
      driver?.unlockVoice();
      if (!llm.isLoaded()) void loadActiveModel();
      else void greet({ poked: true });
      return;
    }
    if (action.kind === "open_app") {
      try {
        await openApp(action.app);
      } catch (e) {
        console.error("[butler] tip open_app failed", e);
      }
      return;
    }
    if (action.kind === "open_network_status") {
      try {
        // The Status window's chrome lives in network/tray.ts, which holds the
        // lazy handle to network/status-window.ts. network/index.ts is the
        // fabric only and exposes no window opener.
        const net = await import("../../network/tray.ts");
        await net.openNetworkStatus();
      } catch (e) {
        console.error("[butler] tip open_network_status failed", e);
        driver?.setLoadingMessage("Couldn't open YoreNet Status.");
      }
      return;
    }
    if (action.kind === "help") {
      await runHelpTurn(tip, action.prompt);
    }
  }

  /** Clippy "Get help…" → a real chat turn with tools, doc context attached. */
  async function runHelpTurn(tip: TipPresentation, prompt: string): Promise<void> {
    if (!store.chat) return;
    if (!llm.isLoaded()) {
      void loadActiveModel();
      return;
    }
    if (store.generating.get()) return;
    if (!store.toolsOn()) {
      store.setTools(true);
      persistPrefs();
      await reloadEngine("proactive help needs tools");
      if (!llm.isLoaded()) return;
    }
    const aw = getAwareness();
    const doc = aw.document;
    let context = `[Context: user accepted tip "${tip.id}".]`;
    if (doc && aw.focus?.appId === doc.appId) {
      context =
        `[Context: user accepted tip "${tip.id}" while editing ${doc.appId}` +
        `${doc.path ? ` (${doc.path})` : ""}. Document follows.]\n` +
        doc.text.slice(0, 4000);
    }
    store.pushUser(`${prompt}\n\n${context}`);
    driver?.clearReply();
    await streamReply();
  }

  function ensureTrayIcon(): void {
    tray.add({
      id: TRAY_ID,
      label: "B.U.T.L.E.R.",
      icon: "px-robot",
      onClick: () => toggleAppVisibility("butler"),
      onContextMenu: (e: { preventDefault(): void; clientX: number; clientY: number }) => {
        e.preventDefault();
        openSettingsMenu(e.clientX, e.clientY);
      },
    });
  }

  // ── character / input actions ────────────────────────────────────────────
  function onCharacterClick(): void {
    if (store.loading.get()) return;
    // Tip balloon is up — choices are the links; poke doesn't auto-accept.
    if (proactive?.pending()) return;
    // Prime audio inside the click gesture — the greeting speaks much later.
    driver?.unlockVoice();
    if (!llm.isLoaded()) {
      void loadActiveModel();
      return;
    }
    void greet({ poked: true });
  }

  // Esc — dismiss pending tip, else cancel speech, else in-flight generation.
  function onEscClicked(): void {
    if (proactive?.pending()) {
      tray.update(TRAY_ID, { attention: false, label: "B.U.T.L.E.R." });
      proactive.dismissPending(false);
      driver?.clearReply();
      driver?.setTipExpanded(false);
      return;
    }
    if (store.speaking.get()) {
      stopSpeaking();
      return;
    }
    if (store.generating.get()) abort?.abort();
  }

  function stopSpeaking(): void {
    driver?.stopSpeaking();
  }

  // ── settings menu ──────────────────────────────────────────────────────
  function openSettingsMenu(x: number, y: number): void {
    const pendingTip = proactive?.pending() ?? null;
    openMenu({
      x,
      y,
      items: [
        { label: "Voice", indicator: "check", current: store.voiceOn(), action: toggleVoice },
        ...(pendingTip
          ? [
              { separator: true as const },
              ...pendingTip.choices.map((c) => ({
                label: c.label,
                action: () => void onTipChoice(pendingTip, c.id, false),
              })),
              {
                label: "Don't show this tip again",
                action: () => {
                  proactive?.dismissPending(true);
                  tray.update(TRAY_ID, { attention: false, label: "B.U.T.L.E.R." });
                  driver?.clearReply();
                  driver?.setTipExpanded(false);
                },
              },
            ]
          : []),
        { separator: true },
        { label: "Reset", action: resetChat },
        { label: "Settings…", action: () => void openSettings() },
        { separator: true },
        { label: "Quit", action: () => quitApp("butler") },
      ],
    });
  }

  function toggleVoice(): void {
    if (!store.chat) return;
    store.setVoice(!store.voiceOn());
    store.savePrefs({ ...store.loadPrefs(), voice: store.voiceOn() });
    if (!store.voiceOn()) stopSpeaking();
  }

  function resetChat(): void {
    if (!store.chat) return;
    abort?.abort();
    stopSpeaking();
    const model = store.model();
    const voice = store.voiceOn();
    const tools = store.toolsOn();
    store.newChat({ model, voice: voice ? undefined : false, tools });
    driver?.clearReply();
    viewHandle?.clearInput();
    if (llm.isLoaded() && !store.generating.get()) {
      greet({ poked: false }).catch((e) => console.error("[butler] reset greet failed", e));
    }
  }

  // ── settings window ──────────────────────────────────────────────────────
  function modelSelectOptions() {
    return MODELS.map((m) => ({
      value: m.id,
      label:
        m.vramMb && m.vramMb >= 4000
          ? `${m.label} — ${formatSize(m.sizeMb)} · needs ~${(m.vramMb / 1024).toFixed(1)} GB GPU`
          : `${m.label} — ${formatSize(m.sizeMb)}`,
    }));
  }
  function engineSelectOptions() {
    return groupedEngines().flatMap(({ group, engines }) => [
      { header: group },
      ...(engines as { id: string; label: string; short: string }[]).map((e) => ({
        value: e.id,
        label: e.short,
        trailingIcon: e.id === DEFAULT_ENGINE ? "px-star-solid" : undefined,
      })),
    ]);
  }

  async function ensureSettings(): Promise<void> {
    if (settingsHandle) return;
    if (settingsPromise) return settingsPromise;
    settingsPromise = (async () => {
      const { win, value } = await mountToolkitWindow(
        {
          app: "butler",
          title: "B.U.T.L.E.R. Settings",
          label: "B.U.T.L.E.R. Settings",
          minimized: true,
          utility: true,
          noMinimize: true,
          noMaximize: true,
          noTaskButton: true,
          noResize: true,
          width: 320,
          height: 420,
          onClose: () => hideWindowGroup(settingsWin),
        },
        (chrome) =>
          buildButlerSettingsView(chrome, {
            modelOptions: modelSelectOptions(),
            engineOptions: engineSelectOptions(),
            proactiveOptions: [
              { value: "off", label: "Off" },
              { value: "tray", label: "Tray attention only" },
              { value: "tips", label: "Tips (character)" },
            ],
            onModel: applyModel,
            onTools: applyTools,
            onEngine: applyEngine,
            onVoice: applyVoiceOn,
            onProactive: applyProactive,
            onProactiveVoice: applyProactiveVoice,
            onResetDismissed: resetDismissedTips,
            onClose: () => hideWindowGroup(settingsWin),
          }),
      );
      settingsWin = win;
      settingsHandle = value as ButlerSettingsHandle;
    })();
    return settingsPromise;
  }

  async function openSettings(): Promise<void> {
    if (!store.chat) return;
    await ensureSettings();
    const prefs = store.loadPrefs();
    settingsHandle?.refresh({
      model: store.model(),
      tools: store.toolsOn(),
      engine: driver?.currentEngineId() ?? DEFAULT_ENGINE,
      voice: store.voiceOn(),
      proactive: readProactiveMode(),
      proactiveVoice: prefs.proactiveVoice !== false,
    });
    showWindowGroup(settingsWin);
  }

  function applyProactive(mode: ButlerProactiveMode): void {
    store.savePrefs({ ...store.loadPrefs(), proactive: mode });
  }

  function applyProactiveVoice(on: boolean): void {
    store.savePrefs({ ...store.loadPrefs(), proactiveVoice: on });
  }

  function resetDismissedTips(): void {
    store.savePrefs({ ...store.loadPrefs(), dismissedTips: [] });
  }

  function persistPrefs(): void {
    store.savePrefs({
      ...store.loadPrefs(),
      model: store.model(),
      voice: store.chat?.voice,
      tools: store.toolsOn(),
      engine: driver?.currentEngineId(),
    });
  }

  // Changing model/tools makes mid-conversation continuity meaningless (the
  // history was produced under a different setup), so swap in a fresh chat.
  // `tools` must be passed explicitly when toggling — the checkbox already
  // holds the new value, but store.toolsOn() still reflects the old chat
  // until newChat runs (toolkit-port regression vs. the classic path, which
  // read toolsBox.checked here).
  function resetChatTo(model: string, opts?: { tools?: boolean }): void {
    abort?.abort();
    stopSpeaking();
    const tools = opts?.tools ?? store.toolsOn();
    const voice = store.voiceOn();
    store.newChat({ model, tools, voice: voice ? undefined : false });
    driver?.clearReply();
  }

  // Unload must finish before loadActiveModel: a fire-and-forget unload races
  // loadModel's same-id early-return, then disposes the engine underneath the
  // "loaded" handle → streamText throws "Object has already been disposed".
  async function reloadEngine(reason: string): Promise<void> {
    try {
      await llm.unload();
      store.loaded.set(false);
      await loadActiveModel();
    } catch (e) {
      console.error(`[butler] reload after ${reason} failed`, e);
    }
  }

  function applyModel(newModel: string): void {
    if (newModel === store.model()) return;
    resetChatTo(newModel);
    persistPrefs();
    void reloadEngine("model change");
  }

  function applyTools(newTools: boolean): void {
    if (newTools === store.toolsOn()) return;
    console.log(
      `[butler] tool calling ${newTools ? "enabled" : "disabled"} (model ${store.model()})`,
    );
    resetChatTo(store.model(), { tools: newTools });
    persistPrefs();
    // Context window is chosen at load time from the tools flag, so toggling
    // must reload the engine (bigger KV cache). If asleep, the next wake picks
    // up the new flag on its own.
    if (llm.isLoaded()) void reloadEngine("tools change");
  }

  function applyEngine(id: string): void {
    driver?.setEngine(id); // loads lazily on the next utterance
    persistPrefs();
  }

  function applyVoiceOn(on: boolean): void {
    store.setVoice(on);
    if (!on) stopSpeaking();
    persistPrefs();
  }

  // ── model loading ──────────────────────────────────────────────────────
  async function loadActiveModel(): Promise<void> {
    if (!store.chat) return;
    let entry = modelById(store.model());
    if (!entry) {
      store.chat.model = DEFAULT_MODEL_ID;
      entry = modelById(DEFAULT_MODEL_ID);
    }
    if (!entry) {
      driver?.setLoadingMessage(`Unknown model: ${store.model()}`);
      return;
    }
    store.loading.set(true);
    store.loadProgress.set(null);
    console.log("[butler] waking up:", entry.id);
    // The model's weights are a "files"-kind package: first use runs the Setup
    // wizard; once installed this resolves instantly (100% cache hits).
    if (entry.pkgId) {
      try {
        const { ensurePackage } = await import("../../packages/install.ts");
        await ensurePackage(entry.pkgId);
      } catch (e) {
        const cancelled = e instanceof Error && e.name === "CancelError";
        console.warn("[butler] model install did not complete:", e);
        store.loading.set(false);
        store.loadProgress.set(null);
        driver?.setLoadingMessage(
          cancelled
            ? "Model install cancelled."
            : `Couldn't install model: ${e instanceof Error ? e.message : String(e)}`,
        );
        return;
      }
    }
    try {
      await llm.loadModel(
        entry.id,
        (data) => {
          if (typeof data?.progress === "number") {
            store.loadProgress.set(Math.round(data.progress * 100));
          }
        },
        { contextWindowSize: store.toolsOn() ? TOOL_CONTEXT_WINDOW : undefined },
      );
    } catch (e) {
      const msg = `Couldn't wake up: ${e instanceof Error ? e.message : String(e)}. WebGPU required.`;
      console.error("[butler] load failed —", msg, e);
      store.loading.set(false);
      store.loadProgress.set(null);
      store.loaded.set(false);
      driver?.setLoadingMessage(msg);
      return;
    }
    store.loading.set(false);
    store.loadProgress.set(null);
    store.loaded.set(true);
    viewHandle?.focusInput();
    await greet({ poked: false });
  }

  // First wake-up uses *hello*; clicking pokes ("*poke*"). Both push a user
  // turn and stream a reaction so later turns can reference them.
  async function greet({ poked }: { poked: boolean }): Promise<void> {
    if (!store.chat || !llm.isLoaded() || store.generating.get()) return;
    store.pushUser(poked ? "*poke*" : "*hello*");
    driver?.clearReply();
    await streamReply();
  }

  // ── send / stream ──────────────────────────────────────────────────────
  async function onSendClicked(text: string): Promise<void> {
    if (store.generating.get()) {
      abort?.abort();
      return;
    }
    const trimmed = text.trim();
    if (!trimmed || !store.chat) return;
    store.pushUser(trimmed);
    driver?.clearReply();
    try {
      await streamReply();
    } finally {
      viewHandle?.clearInput();
    }
  }

  // Provider options for the current model. enable_thinking is Qwen3-specific.
  function butlerProviderOptions(): Record<string, Record<string, JSONValue>> | undefined {
    const id = store.model();
    if (id.startsWith("Qwen3")) {
      return { "web-llm": { extra_body: { enable_thinking: false } } };
    }
    return undefined;
  }

  // A TOOLS entry, as built by tools.ts's `tool()` calls — a real zod schema
  // (so z.toJSONSchema below stays genuinely typed) plus the minimal execute
  // shape this file actually invokes (one positional args value; the wider
  // ai-sdk ToolExecuteFunction also threads a ToolExecutionOptions second
  // arg that nothing here passes or needs).
  interface ToolEntry {
    description?: string;
    inputSchema: z.ZodType;
    execute: (args: unknown) => Promise<unknown>;
  }
  // z.toJSONSchema's real return type is zod's fully recursive JSONSchema
  // union; this is the flat slice toolSpecs actually reads/mutates (drops
  // $schema, enum-constrains the `app` property).
  interface ToolParamSchema {
    $schema?: string;
    properties?: Record<string, { type?: string; enum?: string[] } | undefined>;
    [key: string]: unknown;
  }

  // Plain-JSON tool specs for the prompt + grammar, derived from TOOLS. Any
  // string `app` param is constrained to the real windowed-app ids (an enum).
  function toolSpecs(): { name: string; description: string; parameters: object }[] {
    const appIds = appsByKind("app").map((a) => a.id);
    return Object.entries(TOOLS as unknown as Record<string, ToolEntry>).map(([name, t]) => {
      const parameters = z.toJSONSchema(t.inputSchema) as ToolParamSchema;
      delete parameters.$schema;
      const appProp = parameters?.properties?.app;
      if (appProp && appProp.type === "string" && appIds.length) appProp.enum = appIds;
      return { name, description: t.description ?? "", parameters };
    });
  }

  // The slice of listDictionaries()'s rows (js/scripting/dictionary.js) this
  // file reads — every app's declared verbs with their arg names.
  interface VerbDictEntry {
    appId: string;
    verbs: Record<string, { args?: Record<string, unknown> }>;
  }

  // Compact "appId: verb(args), …" catalog inlined into the decision prompt.
  async function appVerbCatalog(): Promise<string> {
    try {
      const { APPS } = await import("../../app-registry.ts");
      const { listDictionaries } = await import("../../scripting/dictionary.ts");
      const dicts = listDictionaries(APPS) as unknown as VerbDictEntry[];
      return dicts
        .filter((d) => Object.keys(d.verbs).length)
        .map((d) => {
          const verbs = Object.entries(d.verbs).map(([n, decl]) => {
            const args = Object.keys(decl.args || {});
            return args.length ? `${n}(${args.join(",")})` : n;
          });
          return `${d.appId}: ${verbs.join(", ")}`;
        })
        .join("\n");
    } catch (e) {
      console.warn("[butler] verb catalog failed", e);
      return "";
    }
  }

  // Execute one parsed tool call, zod-validating args first. Never throws.
  async function execToolCall(call: {
    name: string;
    arguments: object;
  }): Promise<{ name: string; result: string }> {
    const t = (TOOLS as unknown as Record<string, ToolEntry>)[call.name];
    if (!t) return { name: call.name, result: `Error: unknown tool "${call.name}".` };
    try {
      const args = t.inputSchema?.parse
        ? t.inputSchema.parse(call.arguments ?? {})
        : call.arguments;
      const out = await t.execute(args);
      return { name: call.name, result: String(out ?? "OK") };
    } catch (e) {
      return { name: call.name, result: `Error: ${e instanceof Error ? e.message : String(e)}` };
    }
  }

  async function runToolTurn(
    persona: string,
    history: { role: string; content: string }[],
    signal: AbortSignal,
  ): Promise<{ text: string; lastToolResult: string | null }> {
    const engine = llm.getRawEngine();
    if (!engine) throw new Error("model not loaded");
    const extra = store.model().startsWith("Qwen3")
      ? { extra_body: { enable_thinking: false } }
      : {};
    const deps: ToolTurnDeps = {
      // MLCEngineInterface's real chat.completions.create() is the strict
      // OpenAI-shaped overload set (literal message `role` unions); tool-loop.ts's
      // ToolTurnDeps.engine is a deliberately looser duck-typed contract shared
      // with the plain scripted mock in tool-loop.test.ts. The real engine
      // satisfies it structurally at runtime — only the static role-literal
      // strictness needs bridging here.
      engine: engine as unknown as ToolTurnDeps["engine"],
      execToolCall,
      specs: toolSpecs(),
      extra,
      log: (...a: unknown[]) => console.log("[butler]", ...a),
    };
    if (modelSupportsNativeTools(store.model())) {
      return runNativeToolTurn(persona, history, deps, signal);
    }
    deps.appVerbs = await appVerbCatalog();
    deps.runningApps = (listRunningProcesses() as { id: string; windowCount: number }[])
      .filter((p) => p.id !== "butler" && p.windowCount > 0)
      .map((p) => p.id)
      .join(", ");
    return runGrammarToolTurn(persona, history, deps, signal);
  }

  // Run a chat turn. Plain chat goes through streamText; tool-enabled turns go
  // through runToolTurn (the strategy dispatcher). Either way collect the final
  // visible text and speak it.
  async function streamReply(): Promise<void> {
    if (!store.chat) return;
    store.setGenerating(true);
    abort = new AbortController();
    stopSpeaking();

    let acc = "";
    let lastError: unknown = null;
    let onRejection: ((e: PromiseRejectionEvent) => void) | null = null;
    const engineFailed = new Promise<never>((_, reject) => {
      onRejection = (ev) => reject(ev.reason ?? new Error("inference engine error"));
      g.addEventListener?.("unhandledrejection", onRejection);
    });
    try {
      const messagesForModel = store.messagesForModel();
      const systemForModel = buildSystemContent();
      console.log("[butler] → system:", systemForModel);
      console.log("[butler] → messages:", messagesForModel);
      const toolsEnabled = store.toolsOn();
      const generate = async (): Promise<{ text: string; toolResult: string | null }> => {
        if (toolsEnabled) {
          const turn = await runToolTurn(systemForModel, messagesForModel, abort!.signal);
          return { text: turn.text, toolResult: turn.lastToolResult ?? null };
        }
        const result = streamText({
          model: llm.getModel()!,
          system: systemForModel,
          messages: messagesForModel as unknown as ModelMessage[],
          abortSignal: abort!.signal,
          providerOptions: butlerProviderOptions(),
        });
        let out = "";
        for await (const delta of result.textStream) out += delta;
        return { text: out, toolResult: null };
      };
      const res = await Promise.race([generate(), engineFailed]);
      console.log("[butler] ← raw:", res.text);
      acc = res.text.replace(/<think>[\s\S]*?<\/think>\s*/g, "").trim();
      // Fallback confirmation when the reply phase came back empty but a tool ran.
      if (!acc && res.toolResult) {
        acc = /^\s*[[{]/.test(res.toolResult) ? "Done." : res.toolResult.trim();
      }
    } catch (e) {
      console.error("[butler] stream failed", e);
      lastError = e;
    } finally {
      if (onRejection) g.removeEventListener?.("unhandledrejection", onRejection);
    }

    store.setGenerating(false);
    abort = null;
    if (lastError) {
      const msg = lastError instanceof Error ? lastError.message : String(lastError);
      driver?.setError(`[error: ${msg}]`);
      return;
    }
    if (acc.trim() && store.chat) {
      store.pushAssistant(acc);
      await driver?.revealAndSpeak(acc);
    }
  }

  // Single hard-coded system prompt (not user-editable). The year is pinned to
  // 2003 via time.js so the model can't drift out of the 2000s-era PC framing.
  function buildSystemContent(): string {
    const date = now().toLocaleDateString(undefined, {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
    });
    return `You are B.U.T.L.E.R. (Basic User Tool for Lookup, Explanation & Reference), a friendly chatbot inside pc, a retro simulation of an early-2000s personal computer. Today is ${date}. Reply briefly, in one or two short sentences.`;
  }

  // ── Microsoft Agent scripting surface ──────────────────────────────────
  async function play({ animation }: { animation?: string } = {}): Promise<unknown> {
    await app.show();
    return driver?.play(animation);
  }
  async function speak({ text }: { text?: string } = {}): Promise<unknown> {
    await app.show();
    return driver?.speak(text);
  }
  async function think({ text }: { text?: string } = {}): Promise<unknown> {
    await app.show();
    return driver?.think(text);
  }
  async function moveTo({
    x,
    y,
    speed,
  }: { x?: number; y?: number; speed?: number } = {}): Promise<unknown> {
    await app.show();
    return driver?.moveTo(x, y, speed);
  }
  async function gestureAt({ x, y }: { x?: number; y?: number } = {}): Promise<unknown> {
    await app.show();
    return driver?.gestureAt(x, y);
  }
  function stopAgent(): void {
    driver?.stopAgent();
  }
  function animations(): string[] {
    return STANDARD_ANIMATIONS;
  }

  return {
    show: app.show,
    hide: app.hide,
    isVisible: app.isVisible,
    onQuit: app.onQuit,
    play,
    speak,
    think,
    moveTo,
    gestureAt,
    stop: stopAgent,
    animations,
  };
}
