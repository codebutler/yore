import { butlerToolSpecs, executeButlerTool, toolEchoText } from "./tool-adapter.ts";
import { promiseFrom } from "../../sdk/std/promise.ts";
import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { desktopEnvironment } from "../../sdk/system/environment.ts";
// index.ts — Butler's DOM-free orchestrator (toolkit). Owns the app lifecycle
// (a tray-resident singleton companion window), the persisted-for-context
// conversation, the LLM turn orchestration (plain answers + the tool loop) over
// whatever runs language models on this computer (sdk/system/language-models.ts:
// Butler does not know which engine that is), the model + TTS-engine selection, the tray icon + context menu +
// settings window, and the Microsoft Agent character verbs (play/speak/think/
// moveTo/gestureAt/stop/animations) — exported from create() so scripting and
// Butler's own tell_app can drive the character.
//
// The toolkit split: view.ts builds the window (state label, input, statusbar)
// as widgets; butler-window.ts (the DOM-typed driver) owns the irreducibly
// imperative half — the robot sprite, the mouth-waveform canvas, and the
// playback-synced reply reveal; store.ts holds the reactive UI state. No
// module-level mutable state — create() builds a fresh instance per launch.

import { mountToolkitWindow } from "../../sdk/system/windows/toolkit-app.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { showWindowGroup, hideWindowGroup } from "../../sdk/system/windows.ts";
import { openMenu } from "../../sdk/gui/menu.ts";
import * as tray from "../../sdk/system/tray.ts";
import { toggleAppVisibility, quitApp, openApp, appsByKind } from "../../sdk/system/apps.ts";
import { installProactive, type ProactiveHandle } from "./proactive.ts";
import type { ProactiveMode, TipChoice, TipPresentation } from "./proactive-tips.ts";
import type { ButlerProactiveMode } from "./store.ts";
import { getAwareness, isAwarenessReported } from "../../sdk/system/awareness.ts";
import {
  languageModelsUnavailable,
  listLanguageModels,
  missingLanguageModel,
  openLanguageModel,
  type LanguageModelEnd,
  type LanguageModelInfo,
  type OpenLanguageModel,
} from "../../sdk/system/language-models.ts";
import { TOOLS, openApps } from "./tools.ts";
import { conversation, runToolTurn } from "./tool-loop.ts";
import { STANDARD_ANIMATIONS } from "./agent.ts";
import { DEFAULT_VOICE, voiceGroups } from "../../sdk/system/speech.ts";
import { now } from "../../sdk/std/time.ts";
import { createButlerStore } from "./store.ts";
import { formatSize } from "./butler-model.ts";
import { buildButlerView } from "./view.ts";
import { buildButlerSettingsView } from "./settings-view.ts";
import { createButlerDriver, type ButlerDriver } from "./butler-window.ts";
import { presentProactiveTip } from "./proactive-present.ts";
import type { MountedView } from "../../sdk/gui/view.ts";
import type { ButlerViewHandle } from "./view.ts";
import type { ButlerSettingsHandle } from "./settings-view.ts";
import { Menu, type Window } from "../../sdk/gui/toolkit.ts";
import { readLocalStorage } from "../../sdk/system/prefs/storage.ts";
import { propertyAt } from "../../sdk/std/record.ts";

// Promise rejection handlers forward the logger's opaque completion; keep
// runtime console member lookup, receiver and promise adoption unchanged.
declare const console: Omit<typeof globalThis.console, "error"> & {
  error(...args: unknown[]): unknown;
};
const TRAY_ID = "butler";
// How far back a model looks when it uses tools: their descriptions alone
// overflow the 4096 tokens that are enough for plain chat.
const TOOL_CONTEXT_TOKENS = 8192;

/** What went wrong, to go inside a sentence. */
const reasonOf = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).replace(/\.\s*$/, "");

function proactiveDebug(...args: unknown[]): void {
  if (readLocalStorage("yore.butler.proactiveDebug") === "1") {
    console.log("[butler-proactive]", ...args);
  }
}

/** What the user and the model say to each other is the user's own, and what an
 *  app prints may be kept in a log that is sent along with a problem: it is
 *  printed only when `yore.butler.debug` is set. What tools read (the text of
 *  documents and notes) is only counted, unless it is set to "tools". */
const chatDebugLevel = (): string | null => readLocalStorage("yore.butler.debug");
function chatDebug(...args: unknown[]): void {
  if (chatDebugLevel()) console.log("[butler]", ...args);
}

export function create(context: AppFactoryContext) {
  const store = createButlerStore();
  let driver: ButlerDriver | null = null;
  let viewHandle: MountedView<ButlerViewHandle> | null = null;
  let abort: AbortController | null = null;
  let model: OpenLanguageModel | null = null;
  // The last thing done to the model, so that none is opened while another
  // still closes.
  let modelWork: Promise<unknown> = Promise.resolve();
  const currentChat = () => store.chat;
  let proactive: ProactiveHandle | null = null;

  let settingsWin: Window | null = null;
  let settingsHandle: ButlerSettingsHandle | null = null;
  let settingsPromise: Promise<void> | null = null;

  const app = toolkitApp(
    context,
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
    (window) => {
      const handle = buildButlerView(window, {
        store,
        onSend: (t) => void onSendClicked(t),
        onEscape: () => {
          onEscClicked();
        },
        makeDriver: (charEl, replyEl, driverChrome) => {
          driver = createButlerDriver(charEl, replyEl, driverChrome, {
            store,
            onSettingsMenu: (x, y) => {
              openSettingsMenu(x, y);
            },
            onCharacterClick: () => {
              onCharacterClick();
            },
          });
        },
      });
      viewHandle = handle;
      return handle;
    },
    {
      onShow: () => void onShow(),
      onHide: () => driver?.stopSpeaking(),
      onQuit: (h) => {
        onQuitWindow(h);
      },
    },
  );

  // ── lifecycle ──────────────────────────────────────────────────────────
  function onShow(): Promise<void> {
    return promiseFrom(() => {
      ensureTrayIcon();
      if (!store.chat) {
        const prefs = store.loadPrefs();
        store.newChat({ model: prefs.model, voice: prefs.voice, tools: prefs.tools });
        if (prefs.engine) driver?.setEngine(prefs.engine);
      }
      ensureProactive();
      store.loaded.set(model !== null);
      // Auto-wake on launch (and on first show after a quit-induced unload),
      // but not of one that dozes: a tip shows the window too.
      if (store.chat && !model && !store.loading.get() && !store.dozing.get()) {
        loadActiveModel().catch((e: unknown) => console.error("[butler] auto-wake failed", e));
      }
    });
  }

  function onQuitWindow(h: MountedView<ButlerViewHandle>): void {
    stopSpeaking();
    proactive?.dispose();
    proactive = null;
    driver?.teardown();
    h.dispose();
    settingsHandle?.dispose();
    store.dispose();
    tray.remove(TRAY_ID);
    void closeModel();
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
      isModelLoaded: () => model !== null,
      complete: (system, user) => completeProactive(system, user),
      present: (tip, mode) => presentTip(tip, mode),
      dbg: proactiveDebug,
    });
  }

  async function completeProactive(system: string, user: string): Promise<string> {
    if (!model) return '{"action":"silent"}';
    return model.ask({
      messages: conversation(system, [{ role: "user", content: user }]),
      background: true,
    });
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
    switch (action.kind) {
      case "dismiss":
      case "dismiss_forever":
        return;
      case "wake":
        driver?.unlockVoice();
        if (!model) void loadActiveModel();
        else void greet({ poked: true });
        return;
      case "open_app":
        try {
          await openApp(action.app);
        } catch (e) {
          console.error("[butler] tip open_app failed", e);
        }
        return;
      case "open_network_status":
        try {
          // The tray owns the Status window's lazy handle.
          const net = await import("../../sdk/system/yorenet/status.ts");
          await net.openNetworkStatus();
        } catch (e) {
          console.error("[butler] tip open_network_status failed", e);
          driver?.setLoadingMessage("Couldn't open YoreNet Status.");
        }
        return;
      case "help":
        await runHelpTurn(tip, action.prompt);
        return;
    }
  }

  /** Clippy "Get help…" → a real chat turn with tools, doc context attached. */
  async function runHelpTurn(tip: TipPresentation, prompt: string): Promise<void> {
    if (!store.chat) return;
    if (!model && !(await wake())) return;
    if (store.generating.get()) return;
    if (!store.toolsOn()) {
      store.setTools(true);
      persistPrefs();
      await reloadEngine("proactive help needs tools");
      if (!model) return;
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
    });
    tray.onClick(TRAY_ID, () => {
      const environment = desktopEnvironment();
      environment.retirement.own(toggleAppVisibility("butler"));
    });
    tray.onContextMenu(TRAY_ID, (e) => {
      openSettingsMenu(e.x, e.y);
    });
  }

  // ── character / input actions ────────────────────────────────────────────
  function onCharacterClick(): void {
    if (store.loading.get()) return;
    // Tip balloon is up — choices are the links; poke doesn't auto-accept.
    if (proactive?.pending()) return;
    // Prime audio inside the click gesture — the greeting speaks much later.
    driver?.unlockVoice();
    if (!model) {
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
    const items: Menu[] = [
      new Menu("Voice").indicator("check").checked(store.voiceOn()).onClick(toggleVoice),
    ];
    if (pendingTip) {
      items.push(new Menu().separator());
      for (const c of pendingTip.choices)
        items.push(new Menu(c.label).onClick(() => void onTipChoice(pendingTip, c.id, false)));
      items.push(
        new Menu("Don't show this tip again").onClick(() => {
          proactive?.dismissPending(true);
          tray.update(TRAY_ID, { attention: false, label: "B.U.T.L.E.R." });
          driver?.clearReply();
          driver?.setTipExpanded(false);
        }),
      );
    }
    items.push(
      new Menu().separator(),
      new Menu("Reset").onClick(resetChat),
      new Menu("Settings…").onClick(() => void openSettings()),
      new Menu().separator(),
      new Menu("Quit").onClick(() => void quitApp("butler")),
    );
    openMenu(
      {
        menu: new Menu().replaceItems(items),
        x,
        y,
      },
      desktopEnvironment(),
    );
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
    viewHandle?.handle.clearInput();
    if (model && !store.generating.get()) {
      greet({ poked: false }).catch((e: unknown) =>
        console.error("[butler] reset greet failed", e),
      );
    }
  }

  // ── settings window ──────────────────────────────────────────────────────
  function modelSelectOptions(models: readonly LanguageModelInfo[]) {
    return models.map((m) => {
      const about = [formatSize(m.bytes && m.bytes / (1024 * 1024)), m.unavailable ?? m.note];
      const said = about.filter(Boolean).join(" · ");
      return {
        value: m.id,
        label: said ? `${m.label} — ${said}` : m.label,
        ...(m.unavailable ? { muted: true } : {}),
      };
    });
  }
  function engineSelectOptions() {
    return voiceGroups().flatMap(({ group, voices }) => [
      { header: group },
      ...voices.map((e) => ({
        value: e.id,
        label: e.short,
        trailingIcon: e.id === DEFAULT_VOICE ? "px-star-solid" : undefined,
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
          onClose: (window) => {
            hideWindowGroup(window);
          },
        },
        (window) =>
          buildButlerSettingsView(window, {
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
            onClose: () => {
              if (settingsWin) hideWindowGroup(settingsWin);
            },
          }),
      );
      settingsWin = win;
      if (!value) throw new Error("settings window mounted without its view");
      settingsHandle = value;
    })();
    return settingsPromise;
  }

  async function openSettings(): Promise<void> {
    if (!store.chat) return;
    // Asked each time: the models of another program come and go.
    const [listed] = await Promise.all([
      listLanguageModels().catch((error: unknown) => {
        console.warn("[butler] the models could not be listed:", error);
        return { models: [], preferred: "" };
      }),
      ensureSettings(),
    ]);
    const prefs = store.loadPrefs();
    settingsHandle?.handle.refresh({
      models: modelSelectOptions(listed.models),
      model: store.model() || listed.preferred,
      tools: store.toolsOn(),
      engine: driver?.currentEngineId() ?? DEFAULT_VOICE,
      voice: store.voiceOn(),
      // Tips come of what the user does, which not every desktop tells.
      tips: isAwarenessReported(),
      proactive: readProactiveMode(),
      proactiveVoice: prefs.proactiveVoice !== false,
    });
    if (settingsWin) showWindowGroup(settingsWin);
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

  /** Does `work` to the model once what was done before is over. */
  function afterModelWork<T>(work: () => Promise<T>): Promise<T> {
    const done = modelWork.then(work, work);
    modelWork = done.catch(() => {});
    return done;
  }

  function closeModel(): Promise<void> {
    return afterModelWork(async () => {
      const open = model;
      model = null;
      store.loaded.set(false);
      await open?.close();
    });
  }

  // Closing must finish before loadActiveModel: two models at once are more
  // than most computers have room for.
  async function reloadEngine(reason: string): Promise<void> {
    try {
      await closeModel();
      store.dozing.set(false);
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
    if (model) void reloadEngine("tools change");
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
  /** The model that was chosen, or the engine's own choice for a user who
   *  chose none (or one that is gone for good). Says why there is none. */
  async function chosenModel(): Promise<LanguageModelInfo | null> {
    const { models, preferred } = await listLanguageModels();
    const chosen = store.model();
    const missing =
      chosen && !models.some((m) => m.id === chosen) ? missingLanguageModel(chosen) : null;
    if (missing) {
      driver?.setLoadingMessage(`Can't wake up: ${missing}. Choose another model in Settings.`);
      return null;
    }
    const entry = models.find((m) => m.id === chosen) ?? models.find((m) => m.id === preferred);
    if (!entry) driver?.setLoadingMessage("Can't wake up: no model can run here.");
    else if (entry.unavailable) {
      const other = models.some((m) => !m.unavailable) ? " Choose another model in Settings." : "";
      driver?.setLoadingMessage(`Can't wake up ${entry.label}: ${entry.unavailable}.${other}`);
      return null;
    }
    return entry ?? null;
  }

  /** The model went away though nobody closed it. */
  function onModelEnd(end: LanguageModelEnd): void {
    model = null;
    store.loaded.set(false);
    store.dozing.set(end.why === "idle");
    console.log("[butler] the model ended:", end);
    if (end.why === "failed") driver?.setLoadingMessage(`I fell asleep: ${end.message}.`);
  }

  /** Opens the chosen model; false, with the reason shown, when it cannot. */
  async function wake(): Promise<boolean> {
    // A second wish for it waits for the first.
    if (store.loading.get()) return afterModelWork(() => Promise.resolve(model !== null));
    if (model) return true;
    if (!store.chat) return false;
    // Say so before downloading gigabytes.
    const unavailable = languageModelsUnavailable();
    if (unavailable) {
      driver?.setLoadingMessage(`Can't wake up: ${unavailable}.`);
      return false;
    }
    store.loading.set(true);
    store.loadProgress.set(null);
    try {
      return await afterModelWork(openChosenModel);
    } finally {
      store.loading.set(false);
      store.loadProgress.set(null);
    }
  }

  async function openChosenModel(): Promise<boolean> {
    const entry = await chosenModel();
    if (!entry) return false;
    console.log("[butler] waking up:", entry.id);
    // The model's weights are a "files"-kind package: first use runs the Setup
    // wizard; once installed this resolves at once.
    if (entry.package) {
      try {
        const { ensurePackage } = await import("../../sdk/system/packages.ts");
        await ensurePackage(entry.package);
      } catch (e) {
        const cancelled = e instanceof Error && e.name === "CancelError";
        console.warn("[butler] model install did not complete:", e);
        driver?.setLoadingMessage(
          cancelled ? "Model install cancelled." : `Couldn't install model: ${reasonOf(e)}.`,
        );
        return false;
      }
    }
    try {
      model = await openLanguageModel(entry.id, {
        ...(store.toolsOn() ? { contextTokens: TOOL_CONTEXT_TOKENS } : {}),
        onProgress: (done) => {
          store.loadProgress.set(Math.round(done * 100));
        },
        onEnd: onModelEnd,
      });
    } catch (e) {
      const msg = `Couldn't wake up: ${reasonOf(e)}.`;
      console.error("[butler] load failed —", msg, e);
      driver?.setLoadingMessage(msg);
      return false;
    }
    store.dozing.set(false);
    store.loaded.set(true);
    return true;
  }

  async function loadActiveModel(): Promise<void> {
    if (!(await wake())) return;
    viewHandle?.handle.focusInput();
    await greet({ poked: false });
  }

  // First wake-up uses *hello*; clicking pokes ("*poke*"). Both push a user
  // turn and stream a reaction so later turns can reference them.
  async function greet({ poked }: { poked: boolean }): Promise<void> {
    if (!store.chat || !model || store.generating.get()) return;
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
    // Same-turn as the Enter gesture so the speech graph is running when
    // the reply is spoken (the poke path already unlocks in onCharacterClick).
    driver?.unlockVoice();
    driver?.clearReply();
    // One that dozes is woken by what is said to it, and answers that. When it
    // cannot be, what was typed is still there.
    if (!model && !(await wake())) return;
    try {
      store.pushUser(trimmed);
      await streamReply();
    } finally {
      viewHandle?.handle.clearInput();
    }
  }

  // Plain-JSON tool specs for the prompt + grammar, derived from TOOLS. Any
  // string `app` param is constrained to the real windowed-app ids (an enum).
  function toolSpecs(): { name: string; description: string; parameters: object }[] {
    const appIds = appsByKind("app").map((a) => a.id);
    return butlerToolSpecs(TOOLS, appIds);
  }

  // The slice of listDictionaries()'s rows (sdk/system/scripting/dictionary.js) this
  // file reads — every app's declared verbs with their arg names.
  interface VerbDictEntry {
    appId: string;
    verbs: Record<string, { args?: Record<string, unknown> }>;
  }

  // Compact "appId: verb(args), …" catalog inlined into the decision prompt.
  async function appVerbCatalog(): Promise<string> {
    try {
      const { APPS } = await import("../../sdk/system/apps.ts");
      const { listDictionaries } = await import("../../sdk/system/scripting/dictionary.ts");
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
    const t = propertyAt<unknown>(TOOLS, call.name);
    if (!t) return { name: call.name, result: `Error: unknown tool "${call.name}".` };
    try {
      const out = await executeButlerTool(t, call.arguments);
      return { name: call.name, result: toolEchoText(out ?? "OK") };
    } catch (e) {
      return { name: call.name, result: `Error: ${e instanceof Error ? e.message : String(e)}` };
    }
  }

  async function toolTurn(
    asked: OpenLanguageModel,
    persona: string,
    signal: AbortSignal,
  ): Promise<{ text: string; lastToolResult: string | null }> {
    const runningApps = (await openApps()).map(({ app: id }) => id).join(", ");
    return runToolTurn(
      persona,
      store.messagesForModel(),
      {
        model: asked,
        execToolCall,
        specs: toolSpecs(),
        appVerbs: await appVerbCatalog(),
        runningApps,
        log: chatDebug,
        logResults: chatDebugLevel() === "tools",
      },
      signal,
    );
  }

  // Run a chat turn: one plain answer, or the tool loop. Either way speak the
  // final visible text.
  async function streamReply(): Promise<void> {
    if (!store.chat) return;
    store.setGenerating(true);
    const turnAbort = new AbortController();
    abort = turnAbort;
    stopSpeaking();

    let acc = "";
    let lastError: unknown = null;
    try {
      const asked = model;
      if (!asked) throw new Error("the model was closed before it answered");
      const persona = buildSystemContent();
      const history = store.messagesForModel();
      chatDebug("→ system:", persona);
      chatDebug("→ messages:", history);
      let toolResult: string | null = null;
      if (store.toolsOn()) {
        const turn = await toolTurn(asked, persona, turnAbort.signal);
        acc = turn.text;
        toolResult = turn.lastToolResult;
      } else {
        acc = await asked.ask({ messages: conversation(persona, history) }, turnAbort.signal);
      }
      chatDebug("← raw:", acc);
      // Fallback confirmation when the reply phase came back empty but a tool ran.
      if (!acc && toolResult && !turnAbort.signal.aborted) {
        acc = /^\s*[[{]/.test(toolResult) ? "Done." : toolResult.trim();
      }
    } catch (e) {
      // One that was stopped has nothing to say.
      if (!turnAbort.signal.aborted) {
        console.error("[butler] the answer failed", e);
        lastError = e;
      }
    }

    store.setGenerating(false);
    abort = null;
    if (lastError) {
      const msg = lastError instanceof Error ? lastError.message : toolEchoText(lastError);
      driver?.setError(`[error: ${msg}]`);
      return;
    }
    if (acc.trim() && currentChat()) {
      store.pushAssistant(acc);
      await driver?.revealAndSpeak(acc);
    }
  }

  // Single hard-coded system prompt (not user-editable). In a browser the
  // desktop's year is 2003 (std/time), and the model stays in that PC's frame;
  // on a computer whose own desktop Yore is, both are the real ones.
  function buildSystemContent(): string {
    const today = new Date(now());
    const date = today.toLocaleDateString(undefined, {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
    });
    const where =
      today.getFullYear() === new Date().getFullYear()
        ? "the assistant of this computer, which runs the Yore desktop"
        : "a friendly chatbot inside pc, a retro simulation of an early-2000s personal computer";
    return `You are B.U.T.L.E.R. (Basic User Tool for Lookup, Explanation & Reference), ${where}. Today is ${date}. Reply briefly, in one or two short sentences.`;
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
