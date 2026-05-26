// Butler — a single PlainTalk-style overlay: butler sprite + Esc label
// on the left, reply + input on the right. One persisted conversation
// at /Home/Library/Butler/chat.json; only the latest assistant reply
// is rendered (history persists invisibly for model context).
//
// When voice is on, replies are spoken via the browser's Web Speech
// API with word-by-word text reveal synced to the spoken voice.
//
// Click the sprite to wake Butler up when asleep. Esc cancels in-
// flight speech or generation. Right-click anywhere on the window or
// on the tray icon for the mute / settings menu.

import { importCss } from "../../css-import.js";
// Adopted into the window's shadow root by mountWindow (manifest `styles`),
// not the global document — the window is isolated.
const styleSheet = importCss(import.meta.url, "./style.css");

import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { loadTemplate } from "../../template-loader.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { openMenu } from "../../menu.js";
import * as tray from "../../taskbar/tray.js";
import { toggleAppVisibility, quitApp } from "../../app-registry.js";
import {
  MODELS,
  DEFAULT_MODEL_ID,
  modelById,
} from "./models.js";
import { makeFreshChat } from "./storage.js";
import { streamText, stepCountIs } from "../../../vendor/web-llm/web-llm.mjs";
import { TOOLS } from "./tools.js";
import * as llm from "./llm.js";
import { now } from "../../time.js";

const TRAY_ID = "butler";

// User preferences (model / voice / tools) persist across launches
// via localStorage. Conversation messages do not. The system prompt
// is hard-coded in buildSystemContent and intentionally not user-
// editable — see the comment there.
const PREFS_KEY = "butler:prefs";
function loadPrefs() {
  try {
    return JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}");
  } catch (e) {
    return {};
  }
}
function savePrefs(prefs) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch (e) {
    console.warn("[butler] prefs save failed", e);
  }
}

export function create() {
  /** @type {any} */
  let state = null;

  function butlerWin() {
    return getSingletonWindow("butler");
  }

  function isVisible() {
    const w = butlerWin();
    return !!(w && !w.classList.contains("minimized") && !w.dataset.closed);
  }

  async function show() {
    const win = await mountWindow({
      app: "butler",
      title: "B.U.T.L.E.R.",
      singleton: true,
      utility: true,
      alwaysOnTop: true,
      noTaskButton: true,
      noMinimize: true,
      noMaximize: true,
      width: 360,
      height: 120,
      minWidth: 360,
      minHeight: 120,
      center: true,
      isolated: true,
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/butler/template.html", "tpl-butler"),
      setup: wireUp,
    });
    showWindowGroup(win);
    if (state && !state.chat) {
      const prefs = loadPrefs();
      state.chat = makeFreshChat({ model: prefs.model });
      if (prefs.voiceName) state.chat.voiceName = prefs.voiceName;
      if (prefs.voice === false) state.chat.voice = false;
      if (prefs.tools === true) state.chat.tools = true;
    }
    ensureTrayIcon();
    applyBubbleState();
    // Auto-wake on launch (and on first show after a quit-induced
    // unload). No-op if the model is already loaded — subsequent
    // hide/show cycles via the tray won't re-trigger the greeting.
    if (state?.chat && !llm.isLoaded() && !state.loading) {
      loadActiveModel().catch((e) =>
        console.error("[butler] auto-wake failed", e),
      );
    }
  }

  function hide() {
    stopSpeaking();
    const w = butlerWin();
    if (w) hideWindowGroup(w);
  }

  async function onQuit() {
    stopSpeaking();
    tray.remove(TRAY_ID);
    await llm.unload();
    state = null;
  }

  function ensureTrayIcon() {
    tray.add({
      id: TRAY_ID,
      label: "B.U.T.L.E.R.",
      icon: "px-robot",
      onClick: () => toggleAppVisibility("butler"),
      onContextMenu: (e) => {
        e.preventDefault();
        openSettingsMenu(e.clientX, e.clientY);
      },
    });
  }

  // ── wire-up ────────────────────────────────────────────────────────

  function wireUp(win, root) {
    state = {
      win,
      root,
      chat: /** @type {import('./storage.js').Chat|null} */ (null),
      generating: false,
      loading: false,
      currentUtterance: /** @type {SpeechSynthesisUtterance|null} */ (null),
      els: {
        shell: /** @type {HTMLElement}         */ (
          root.querySelector(".butler-shell")
        ),
        side: /** @type {HTMLElement}         */ (
          root.querySelector(".butler-side")
        ),
        char: /** @type {HTMLElement}         */ (
          root.querySelector(".butler-character")
        ),
        label: /** @type {HTMLElement}         */ (
          root.querySelector("#butler-state-label")
        ),
        reply: /** @type {HTMLElement}         */ (
          root.querySelector("#butler-reply")
        ),
        input: /** @type {HTMLTextAreaElement} */ (
          root.querySelector("#butler-input")
        ),
      },
      speaking: false,
    };

    state.els.char.addEventListener("click", onCharacterClick);
    state.els.input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        // Read-only means a turn is in flight; don't resend.
        if (state.els.input.readOnly) return;
        onSendClicked();
      } else if (e.key === "Escape") {
        e.preventDefault();
        onEscClicked();
      }
    });
    state.els.input.addEventListener("input", autoGrowInput);
    win.addEventListener("contextmenu", onContextMenu);
  }

  // Provider options for the current model. enable_thinking is a
  // Qwen3-specific chat-template flag; passing it to other models
  // (Llama 3, SmolLM2, Phi) sometimes causes the chat template to
  // emit empty <think></think> blocks anyway. Gate on the model id.
  function butlerProviderOptions() {
    const id = state?.chat?.model ?? "";
    if (id.startsWith("Qwen3")) {
      return { "web-llm": { extra_body: { enable_thinking: false } } };
    }
    return undefined;
  }

  function autoGrowInput() {
    const input = state?.els?.input;
    if (!input) return;
    input.style.height = "auto";
    const maxPx = parseFloat(getComputedStyle(input).maxHeight) || Infinity;
    const target = Math.min(input.scrollHeight, maxPx);
    input.style.height = target + "px";
    input.style.overflowY = input.scrollHeight > maxPx ? "auto" : "hidden";
  }

  function onContextMenu(e) {
    // The window is isolated, so e.target retargets to the shadow host at
    // the cb-window level — walk the composed path to spot a right-click
    // that landed inside the input (which keeps the native context menu).
    const path = /** @type {EventTarget[]} */ (e.composedPath());
    if (path.some((n) => {
      const el = /** @type {HTMLElement} */ (n);
      return el?.tagName === "TEXTAREA" || el?.tagName === "INPUT";
    })) return;
    e.preventDefault();
    openSettingsMenu(e.clientX, e.clientY);
  }

  function openSettingsMenu(x, y) {
    openMenu({
      x,
      y,
      items: [
        {
          label: "Voice",
          indicator: "check",
          current: voiceOn(),
          action: toggleVoice,
        },
        { separator: true },
        { label: "Reset", action: resetChat },
        { label: "Settings…", action: openSettings },
        { separator: true },
        { label: "Quit", action: () => quitApp("butler") },
      ],
    });
  }

  function resetChat() {
    if (!state?.chat) return;
    state.abort?.abort();
    stopSpeaking();
    const { model, voice, voiceName, tools } = state.chat;
    state.chat = makeFreshChat({ model });
    if (voiceName) state.chat.voiceName = voiceName;
    if (voice === false) state.chat.voice = false;
    if (tools === true) state.chat.tools = true;
    if (state.els?.reply) state.els.reply.textContent = "";
    if (state.els?.input) state.els.input.value = "";
    updateStatus();
    // Re-greet like a fresh launch so the conversation reopens with
    // Butler's hello. Only when awake — if the model is asleep the
    // greeting fires on the next wake (same as first load). The
    // generating guard mirrors onCharacterClick's poke behavior.
    if (llm.isLoaded() && !state.generating) {
      greet({ poked: false }).catch((e) =>
        console.error("[butler] reset greet failed", e),
      );
    }
  }

  function onCharacterClick() {
    if (state?.loading) return;
    if (!llm.isLoaded()) {
      loadActiveModel();
      return;
    }
    // Awake — fresh model-generated reaction on each click.
    greet({ poked: true });
  }

  // Esc — cancel speech first, then in-flight generation. Mirrors the
  // PlainTalk panel's escape behavior. Listening for both Escape on
  // the input and click on the Esc box.
  function onEscClicked() {
    if (state?.currentUtterance) {
      stopSpeaking();
      return;
    }
    if (state?.generating) {
      state.abort?.abort();
      return;
    }
  }

  // ── voice (Web Speech API) ────────────────────────────────────────

  function voiceOn() {
    return state?.chat?.voice !== false;
  }

  function toggleVoice() {
    if (!state?.chat) return;
    state.chat.voice = !voiceOn();
    savePrefs({ ...loadPrefs(), voice: state.chat.voice });
    if (!voiceOn()) stopSpeaking();
  }

  function stopSpeaking() {
    if (typeof speechSynthesis === "undefined") return;
    speechSynthesis.cancel();
    if (state) {
      state.currentUtterance = null;
      state.speaking = false;
      updateStatus();
    }
  }

  function getVoices() {
    if (typeof speechSynthesis === "undefined") return [];
    return speechSynthesis.getVoices().filter((v) => v.lang.startsWith("en"));
  }
  function pickVoice() {
    const want = state?.chat?.voiceName;
    if (!want) return null;
    return getVoices().find((v) => v.name === want) || null;
  }

  // Small models echo our *poke* / *hello* convention by emitting
  // their own RP stage directions like "*displaying X*". Render paired
  // single-line *…* runs as <em>; leave orphan *s, empty **, and
  // multi-line pairs as literal text rather than mangle them. DOM
  // nodes (not innerHTML) so the model can't smuggle markup.
  // Builds the formatted DOM and returns a segment table mapping each
  // rendered text node back to its character range in the *original*
  // (asterisk-bearing) string. The boundary-synced reveal in
  // revealAndSpeak uses those ranges to unveil characters as the
  // voice reaches them while keeping <em> wrappers in place so stage
  // directions arrive already italicized.
  function renderActions(reply, text) {
    reply.textContent = "";
    const segments = [];
    let last = 0;
    for (const m of text.matchAll(/\*([^*\n]+)\*/g)) {
      const start = m.index ?? 0;
      if (start > last) {
        const node = document.createTextNode(text.slice(last, start));
        reply.appendChild(node);
        segments.push({ node, originalStart: last, originalEnd: start });
      }
      const em = document.createElement("em");
      const node = document.createTextNode(m[1]);
      em.appendChild(node);
      reply.appendChild(em);
      segments.push({
        node,
        originalStart: start + 1,
        originalEnd: start + m[0].length - 1,
      });
      last = start + m[0].length;
    }
    if (last < text.length) {
      const node = document.createTextNode(text.slice(last));
      reply.appendChild(node);
      segments.push({ node, originalStart: last, originalEnd: text.length });
    }
    return segments;
  }

  // Renders the formatted reply (so <em> wrappers are in place from
  // the start), then either shows it in one shot (voice off) or
  // unveils it character-by-character in sync with the spoken voice
  // via boundary events. Returns a Promise that resolves when
  // speaking finishes (end / error / cancel) so callers can sequence
  // UI side-effects against the voice.
  function revealAndSpeak(text) {
    return new Promise((resolve) => {
      const reply = state?.els?.reply;
      if (!reply) return resolve();
      const segments = renderActions(reply, text);
      scrollReplyToBottom();
      if (!voiceOn() || typeof speechSynthesis === "undefined") {
        return resolve();
      }
      // Voice on: collapse each segment to empty up front, then unveil
      // them progressively from onboundary. The <em> wrappers stay in
      // place so italics appear together with their text.
      const fullValues = segments.map((s) => s.node.nodeValue);
      for (const s of segments) s.node.nodeValue = "";
      stopSpeaking();
      const u = new SpeechSynthesisUtterance(text);
      u.rate = 1.25;
      const picked = pickVoice();
      if (picked) u.voice = picked;
      let resolved = false;
      const revealAll = () => {
        for (let i = 0; i < segments.length; i++) {
          segments[i].node.nodeValue = fullValues[i];
        }
        scrollReplyToBottom();
      };
      const finish = () => {
        if (resolved) return;
        resolved = true;
        revealAll();
        if (state) {
          state.currentUtterance = null;
          state.speaking = false;
          updateStatus();
        }
        resolve();
      };
      u.onstart = () => {
        if (!state) return;
        state.speaking = true;
        updateStatus();
      };
      u.onboundary = (e) => {
        if (e.name !== "word" && e.name !== "sentence") return;
        const end = (e.charIndex ?? 0) + (e.charLength ?? 0);
        for (let i = 0; i < segments.length; i++) {
          const s = segments[i];
          const full = fullValues[i];
          let next;
          if (end >= s.originalEnd) next = full;
          else if (end <= s.originalStart) next = "";
          else next = full.slice(0, end - s.originalStart);
          if (s.node.nodeValue !== next) s.node.nodeValue = next;
        }
        scrollReplyToBottom();
      };
      u.onend = finish;
      u.onerror = finish;
      if (state) {
        state.currentUtterance = u;
        state.speaking = true;
        updateStatus();
      }
      speechSynthesis.speak(u);
    });
  }

  // ── state-driven UI ────────────────────────────────────────────────

  function applyBubbleState({ loadingMessage } = {}) {
    if (!state?.els) return;
    const { shell, reply, input, label } = state.els;
    const asleep = !llm.isLoaded() && !state.loading;
    const ready = !!state.chat && llm.isLoaded() && !state.loading;
    shell.classList.toggle("is-asleep", asleep);
    shell.classList.toggle("is-ready", ready);
    // Input is always visible. Disabled while not ready (model loading
    // or no chat yet). Read-only while a generation is in flight or
    // Butler is speaking — so the user's submitted text stays visible
    // until the round is done, but the textarea keeps focus styling
    // and doesn't go grey like a disabled control.
    const busy = state.generating || state.speaking;
    input.disabled = !ready;
    input.readOnly = ready && busy;
    const loadPct =
      typeof state.loadProgress === "number"
        ? ` ${Math.round(state.loadProgress)}%`
        : "";
    // Animate a braille spinner next to "Thinking" so the user knows
    // generation is still alive while generateText runs silently in
    // the worker. state.thinkingTick advances on a setInterval (set
    // up below) and indexes into the 10-frame spinner.
    const spinnerFrames = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";
    const spinner = spinnerFrames[(state.thinkingTick ?? 0) % spinnerFrames.length];
    label.textContent = state.loading
      ? `Loading${loadPct}`
      : state.generating
        ? `${spinner} Thinking`
        : state.speaking
          ? "Speaking"
          : ready
            ? "Ready"
            : "Asleep";
    // Tick the "Thinking" dots every 400ms while generating; stop when
    // we transition out of generating to avoid a leaked interval.
    if (state.generating && !state._thinkingInterval) {
      state._thinkingInterval = setInterval(() => {
        if (!state) return;
        state.thinkingTick = (state.thinkingTick ?? 0) + 1;
        applyBubbleState();
      }, 100);
    } else if (!state.generating && state._thinkingInterval) {
      clearInterval(state._thinkingInterval);
      state._thinkingInterval = null;
      state.thinkingTick = 0;
    }
    if (loadingMessage) {
      let node = reply.querySelector(".butler-message.is-loading");
      if (!node) {
        reply.textContent = "";
        node = document.createElement("div");
        node.className = "butler-message is-loading";
        reply.appendChild(node);
      }
      node.textContent = loadingMessage;
    } else {
      const old = reply.querySelector(".butler-message.is-loading");
      if (old) old.remove();
    }
    scrollReplyToBottom();
  }

  function scrollReplyToBottom() {
    const reply = state?.els?.reply;
    if (reply) reply.scrollTop = reply.scrollHeight;
  }

  function updateStatus(textOverride) {
    applyBubbleState(
      typeof textOverride === "string" ? { loadingMessage: textOverride } : {},
    );
  }

  async function loadActiveModel() {
    if (!state?.chat) return;
    let entry = modelById(state.chat.model);
    if (!entry) {
      state.chat.model = DEFAULT_MODEL_ID;
      entry = modelById(DEFAULT_MODEL_ID);
    }
    if (!entry) {
      updateStatus(`Unknown model: ${state.chat.model}`);
      return;
    }
    state.loading = true;
    state.loadProgress = null;
    updateStatus();
    console.log("[butler] waking up:", entry.id);
    try {
      // WebLLM's initProgressCallback fires with { progress: 0..1, text,
      // timeElapsed }. We use it just to drive the UI label — the
      // per-file status text floods the console, so it's not logged.
      // The user-visible "Loading NN%" indicator is enough.
      await llm.loadModel(entry.id, (data) => {
        if (typeof data?.progress === "number") {
          state.loadProgress = Math.round(data.progress * 100);
          updateStatus();
        }
      });
    } catch (e) {
      const msg = `Couldn't wake up: ${e?.message ?? e}. WebGPU required.`;
      console.error("[butler] load failed —", msg, e);
      state.loading = false;
      state.loadProgress = null;
      updateStatus(msg);
      return;
    }
    state.loading = false;
    state.loadProgress = null;
    updateStatus();
    state.els.input.focus();
    await greet({ poked: false });
  }

  // First wake-up after the model loads uses *hello*; clicking the
  // character pokes ("*poke*"). Both are pushed into chat.messages as
  // the user turn and run through streamReply, so the reaction
  // accumulates in conversation context — later turns can reference
  // the greeting / pokes the user gave.
  async function greet({ poked }) {
    if (!state?.chat || !llm.isLoaded() || state.generating) return;
    state.chat.messages.push({
      role: "user",
      content: poked ? "*poke*" : "*hello*",
      ts: Date.now(),
    });
    state.els.reply.textContent = "";
    await streamReply();
  }

  // ── send / stream ─────────────────────────────────────────────────

  async function onSendClicked() {
    if (!state) return;
    if (state.generating) {
      state.abort?.abort();
      return;
    }
    const text = state.els.input.value.trim();
    if (!text || !state.chat) return;
    // Keep the user's text in the (now-disabled) input until streamReply
    // has finished generating, dispatching tools, AND speaking the reply.
    // applyBubbleState pulls the disabled state from state.generating/
    // state.speaking, both flipped inside streamReply.
    state.chat.messages.push({ role: "user", content: text, ts: Date.now() });
    state.els.reply.textContent = "";
    try {
      await streamReply();
    } finally {
      if (state) {
        state.els.input.value = "";
        autoGrowInput();
        updateStatus();
      }
    }
  }

  // Run a chat turn via Vercel AI SDK's streamText. The SDK handles
  // the multi-step tool loop natively (stopWhen: stepCountIs(8)):
  // each step generates → may emit tool calls → SDK dispatches via
  // each tool's execute() → result fed back as 'tool' message → next
  // step generates. We just collect the final visible text and speak.
  async function streamReply() {
    if (!state?.chat) return;
    state.generating = true;
    state.abort = new AbortController();
    updateStatus();
    stopSpeaking();

    let acc = "";
    let lastError = null;
    try {
      const messagesForModel = state.chat.messages.map((m) => ({
        role: m.role,
        content: m.content,
      }));
      const systemForModel = buildSystemContent();
      console.log("[butler] → system:", systemForModel);
      console.log("[butler] → messages:", messagesForModel);
      // Plain streaming chat — no tools. Without tools the AI SDK's
      // per-chunk processToolCallStream / detectStreamingFence
      // overhead is skipped, so the for-await on textStream doesn't
      // hammer the main thread the way it did when tools were live.
      const toolsEnabled = !!state.chat.tools;
      const result = streamText({
        model: llm.getModel(),
        system: systemForModel,
        messages: messagesForModel,
        abortSignal: state.abort.signal,
        providerOptions: butlerProviderOptions(),
        ...(toolsEnabled && {
          tools: TOOLS,
          stopWhen: stepCountIs(8),
          onStepFinish: ({ toolCalls, toolResults, text }) => {
            if (text) console.log("[butler] step text:", text);
            for (let i = 0; i < (toolCalls?.length ?? 0); i++) {
              console.log(
                "[butler] tool:",
                toolCalls[i].toolName,
                toolCalls[i].input,
                "→",
                toolResults?.[i]?.output,
              );
            }
          },
        }),
      });
      for await (const delta of result.textStream) acc += delta;
      console.log("[butler] ← raw:", acc);
      // Strip Qwen3's <think>…</think> blocks. With enable_thinking
      // disabled they come through empty, but they're still in the
      // raw output — different inference stacks handle them
      // differently; WebLLM passes them through verbatim.
      acc = acc.replace(/<think>[\s\S]*?<\/think>\s*/g, "").trim();
    } catch (e) {
      console.error("[butler] stream failed", e);
      lastError = e;
    }

    if (state) {
      state.generating = false;
      state.abort = null;
      updateStatus();
    }
    if (lastError && state) {
      state.els.reply.textContent = `[error: ${lastError?.message ?? lastError}]`;
      return;
    }
    if (acc.trim() && state?.chat) {
      state.chat.messages.push({
        role: "assistant",
        content: acc,
        ts: Date.now(),
      });
      await revealAndSpeak(acc);
    }
  }

  // Single hard-coded system prompt. Kept here (not user-editable in
  // Settings) because (a) running two prompts in sequence — a fixed
  // intro + a free-form persona — repeatedly confused smaller models
  // into role conflicts (waiter, hotel concierge, etc.), and (b) the
  // year is pinned to 2003 via time.js's now() so the model can't drift
  // out of the 2000s-era PC framing. Built fresh per request so the
  // date stays accurate even on long-running sessions.
  //
  // Tools are injected into the chat template by AI SDK using the
  // model's native function-calling format — no explicit prompt about
  // them needed here.
  function buildSystemContent() {
    const date = now().toLocaleDateString(undefined, {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
    });
    // Keep this short and POSITIVE — sub-3B models attend to whatever
    // you mention, including forbidden things, so negative lists
    // ("don't say coffee") prime the bad behavior instead of
    // preventing it. The name "Butler" is intentionally absent here:
    // the word alone reliably triggers valet/concierge roleplay.
    return `You are B.U.T.L.E.R. (Basic User Tool for Lookup, Explanation & Reference), a friendly chatbot inside pc, a retro simulation of an early-2000s personal computer. Today is ${date}. Reply briefly, in one or two short sentences.`;
  }

  // ── settings ──────────────────────────────────────────────────────

  // Opens Butler's Settings as a real (non-modal, utility-chrome)
  // cb-window rather than a modal cb-dialog. Reasons: the user wants
  // to see and interact with the Butler character while tweaking
  // settings (no full-screen backdrop), the titlebar × is the natural
  // dismissal affordance, and cb-select's popup menu plays nicer in
  // regular window flow than inside the dialog backdrop's z-stack.
  function openSettings() {
    if (!state?.chat) return;

    let sel, voiceSel, toolsBox, voiceOnBox;
    // Captured from mountWindow below. The form lives in the settings
    // window's shadow root, so a button's closest('cb-window') can't reach
    // the host across the boundary — hold the window ref directly instead.
    let settingsWin = null;

    function buildBody() {
      const root = document.createElement("div");
      root.className = "butler-settings";

      const modelLabel = document.createElement("label");
      modelLabel.className = "butler-settings-row";
      const modelLabelText = document.createElement("span");
      modelLabelText.textContent = "Model";
      sel = document.createElement("cb-select");
      sel.options = MODELS.map((m) => ({
        value: m.id,
        label: `${m.label} — ~${m.sizeMb} MB`,
      }));
      sel.value = state.chat.model;
      modelLabel.append(modelLabelText, sel);

      // Tool-calling checkbox — sub-3B models don't reliably emit
      // function calls and adding the schemas balloons the prompt; off
      // by default. Best paired with Llama 3.2 3B or larger.
      const toolsLabel = document.createElement("label");
      toolsLabel.className = "butler-settings-check";
      toolsBox = document.createElement("input");
      toolsBox.type = "checkbox";
      toolsBox.checked = !!state.chat.tools;
      const toolsLabelText = document.createElement("span");
      toolsLabelText.textContent = "Enable tool calling (recommended only on 3B+ models)";
      toolsLabel.append(toolsBox, toolsLabelText);

      const voiceLabel = document.createElement("label");
      voiceLabel.className = "butler-settings-row";
      const voiceLabelText = document.createElement("span");
      voiceLabelText.textContent = "Voice";
      voiceSel = document.createElement("cb-select");
      // speechSynthesis.getVoices() returns [] on the first call in
      // Chrome — voices populate asynchronously, signalled via the
      // `voiceschanged` event. Set whatever's available right now, then
      // re-populate once if voices weren't ready (one-shot listener so
      // it cleans itself up). Same pattern would have helped the old
      // native <select>; we just never noticed.
      const populateVoices = () => {
        voiceSel.options = [
          { value: "", label: "— Browser default —" },
          ...getVoices().map((v) => ({
            value: v.name,
            label: `${v.name} (${v.lang})${v.localService ? "" : " — network"}`,
          })),
        ];
        voiceSel.value = state.chat.voiceName ?? "";
      };
      populateVoices();
      if (typeof speechSynthesis !== "undefined" && getVoices().length === 0) {
        speechSynthesis.addEventListener("voiceschanged", populateVoices, { once: true });
      }
      voiceLabel.append(voiceLabelText, voiceSel);

      // "Enable voice" mirrors the tray/context-menu Voice toggle —
      // both write to state.chat.voice and voiceOn() reads it.
      const voiceOnLabel = document.createElement("label");
      voiceOnLabel.className = "butler-settings-check";
      voiceOnBox = document.createElement("input");
      voiceOnBox.type = "checkbox";
      voiceOnBox.checked = voiceOn();
      const voiceOnLabelText = document.createElement("span");
      voiceOnLabelText.textContent = "Enable voice";
      voiceOnLabel.append(voiceOnBox, voiceOnLabelText);

      const buttons = document.createElement("div");
      buttons.className = "butler-settings-buttons";
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.textContent = "Cancel";
      cancel.addEventListener("click", (e) => closeFromButton(e));
      const save = document.createElement("button");
      save.type = "button";
      save.textContent = "Save";
      save.classList.add("primary");
      save.addEventListener("click", (e) => {
        applySettings();
        closeFromButton(e);
      });
      buttons.append(cancel, save);

      root.append(modelLabel, toolsLabel, voiceLabel, voiceOnLabel, buttons);
      return root;
    }

    // Settings window is throwaway — fully detach it so the next open
    // re-runs body() and re-populates the form from current state.
    // The instanceKey cache only short-circuits when the cached
    // window is still connected; once removed, mountWindow re-mounts.
    function closeFromButton(e) {
      // Prefer the captured window ref (the form is inside its shadow root,
      // so closest() from the button can't cross to the host). Fall back to
      // the shadow host → cb-window walk if the ref isn't set yet.
      let w = settingsWin;
      if (!w) {
        const btn = /** @type {any} */ (e.currentTarget);
        const rootNode = btn?.getRootNode?.();
        w = rootNode?.host?.closest?.("cb-window") || btn?.closest?.("cb-window");
      }
      if (w) w.remove();
    }

    function applySettings() {
      const newModel = sel.value;
      const newTools = toolsBox.checked;
      const newVoiceOn = voiceOnBox.checked;
      const modelChanged = newModel !== state.chat.model;
      const toolsChanged = newTools !== !!state.chat.tools;
      // Either of these changes the model's behavior enough that mid-
      // conversation continuity stops making sense — the assistant
      // history was produced by a different model or under different
      // tool affordances. Reset the chat (in-memory only — there's no
      // persistence) so the next turn starts clean.
      const resetChat = modelChanged || toolsChanged;

      // Cancel anything in flight first so we don't try to push an
      // assistant message into a chat we're about to replace.
      if (state.abort) state.abort.abort();
      stopSpeaking();

      if (resetChat) {
        state.chat = makeFreshChat({ model: newModel });
        state.chat.voiceName = voiceSel.value || undefined;
        state.chat.tools = newTools;
        state.els.reply.textContent = "";
      } else {
        state.chat.voiceName = voiceSel.value || undefined;
        state.chat.model = newModel;
        state.chat.tools = newTools;
      }
      // voice is on by default — only set the field when the user has
      // turned it OFF, matching toggleVoice() and the loadPrefs check.
      state.chat.voice = newVoiceOn ? undefined : false;
      if (!newVoiceOn) stopSpeaking();
      savePrefs({
        model: state.chat.model,
        voice: state.chat.voice,
        voiceName: state.chat.voiceName,
        tools: state.chat.tools,
      });

      if (modelChanged) {
        if (llm.isLoaded()) llm.unload();
        loadActiveModel().catch((e) =>
          console.error("[butler] reload after settings failed", e),
        );
      } else {
        updateStatus();
      }
    }

    const winPromise = mountWindow({
      app: "butler",
      title: "B.U.T.L.E.R. Settings",
      instanceKey: "settings",
      noMinimize: true,
      noMaximize: true,
      noResize: true,
      width: 420,
      center: true,
      isolated: true,
      styles: [styleSheet],
      body: buildBody,
      // Same throwaway semantics as the Save/Cancel buttons — × fully
      // detaches the window so the next open rebuilds the form.
      onClose: (w) => w.remove(),
    });
    winPromise.then((w) => {
      settingsWin = w;
    });
    return winPromise;
  }

  return { show, hide, isVisible, onQuit };
}
