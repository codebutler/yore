// Butler — a single PlainTalk-style overlay: butler sprite + Esc label
// on the left, reply + input on the right. Esc cancels in-flight speech
// or generation. Right-click for the mute / settings menu.
//
// Real pc-ui port: the window chrome (cb-window) is mounted via
// defineApp; the body is a declarative Solid component using VStack/
// HStack / Box / TextArea / Label / widget catalog — no more template.html, no more
// hand-wired querySelectors. The mouth canvas waveform paint, the SAM
// audio routing, the WebLLM streaming loop, and the tray icon stay
// imperative because they're not UI — they're side effects driven from
// inside the component closure with explicit onCleanup.
//
// When voice is on, replies are spoken with SAM (a retro 1982 software
// speech synth, see ./tts.js) routed through Web Audio, so the robot's
// mouth can draw the real waveform while it talks. Text is revealed in
// sync with playback.

import { createMutable, createEffect, onCleanup, onMount } from "solid-js";
import {
  defineApp,
  HStack,
  VStack,
  Box,
  Icon,
  Label,
  Canvas,
  TextArea,
  Checkbox,
  Select,
  styled,
} from "pc-ui";
import { injectGlobalCss } from "../../lib/pc-ui-dom/inject-global.js";
import { render } from "../../lib/pc-ui-dom/renderer.js";
import { activeWin } from "../../lib/pc-ui-dom/active-win.js";

import { TOPIC_BEFORE_CLOSE } from "../../window-actions.js";
import { on as busOn } from "../../bus.js";
import { openMenu } from "../../menu.js";
import { customDialog } from "../../dialog.js";
import * as tray from "../../taskbar/tray.js";
import { toggleAppVisibility, quitApp } from "../../app-registry.js";
import { MODELS, DEFAULT_MODEL_ID, modelById } from "./models.js";
import { makeFreshChat } from "./storage.js";
import { streamText, stepCountIs } from "../../../vendor/web-llm/web-llm.mjs";
import { TOOLS } from "./tools.js";
import * as llm from "./llm.js";
import { createButlerVoice } from "./tts.js";
import { VOICE_ENGINES } from "./voices/index.js";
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
  } catch {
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

// Rough "~size" download label for the model / voice pickers; switches to
// GB once past 1024 MB so multi-GB models don't read as "~2200 MB".
function formatSize(mb) {
  if (!mb) return "";
  return mb >= 1024 ? `~${(mb / 1024).toFixed(1)} GB` : `~${Math.round(mb)} MB`;
}

// Chrome rules — Butler restyles its own titlebar (hide the default
// `<cb-collapse>` button, narrow `.cb-title`'s max-width since the
// utility window only has one chrome button). The chrome elements live
// in the cb-window's LIGHT DOM, outside the shadow root, so they can't
// be reached by any shadow-adopted sheet — they have to land in the
// document head via `injectGlobalCss` at module load.
//
// The body styles (sprite + reply + input + scrollbars) all live inline
// as emotion `style: {...}` on their respective Box / TextArea call
// sites further down — no per-app `style.css` exists anymore.
injectGlobalCss(`
  cb-window[app="butler"] cb-collapse { display: none; }
  cb-window[app="butler"] .cb-title { max-width: calc(100% - 32px); }
`);

// Settings-sheet row shapes — repeat twice each in the settings form, so
// promoted to small styled() helpers rather than inlined per call.
// SettingsRow stacks a Label above the Select; SettingsCheck inlines a
// Checkbox with its caption.
const SettingsRow = styled(Box, {
  display: "flex",
  flexDirection: "column",
  gap: "2px",
});
const SettingsCheck = styled(Box, {
  display: "flex",
  alignItems: "center",
  gap: "6px",
});

function Butler() {
  // All reactive state lives in this closure-local `state` object.
  // createMutable lets Solid track property reads/writes for effects;
  // imperative code (mouth raf, abort controllers, the speak() promise)
  // mutates the same object without forcing extra reactivity wrappers.
  const state = createMutable({
    chat: /** @type {import('./storage.js').Chat | null} */ (null),
    generating: false,
    loading: false,
    loadProgress: /** @type {number | null} */ (null),
    speaking: false,
    synth: false,
    thinkingTick: 0,
    /** @type {{ text: string } | null} */
    loadingMessage: null,
  });

  // Non-reactive state. The mouth raf, intervals, and abort controller
  // get torn down in onCleanup but don't drive UI reactivity.
  const win = activeWin.current;
  let voice = /** @type {ReturnType<typeof createButlerVoice> | null} */ (null);
  let mouthRaf = 0;
  let thinkingInterval = /** @type {ReturnType<typeof setInterval> | null} */ (null);
  let abortController = /** @type {AbortController | null} */ (null);
  // Greet-once latch — auto-wake on first show should fire greet exactly
  // once even though the show() called by defineApp completes before
  // useKeyHandler / onMount.
  let autoWakeStarted = false;

  /** @type {HTMLCanvasElement | null} */
  let mouthEl = null;
  /** @type {HTMLElement | null} */
  let replyEl = null;
  /** @type {HTMLTextAreaElement | null} */
  let inputEl = null;

  // Initialise chat + voice from prefs once the component mounts. The
  // chat record is in-memory only — Butler intentionally doesn't
  // persist conversations across launches.
  onMount(() => {
    voice = createButlerVoice();
    const prefs = loadPrefs();
    const fresh = makeFreshChat({ model: prefs.model });
    if (prefs.voice === false) fresh.voice = false;
    if (prefs.tools === true) fresh.tools = true;
    if (prefs.engine) voice.setEngine(prefs.engine);
    state.chat = fresh;

    // Draw the idle mouth once the window has laid out (clientWidth is
    // 0 until then).
    requestAnimationFrame(drawMouthIdle);

    if (win) {
      win.addEventListener("contextmenu", onContextMenu);
    }

    // Auto-wake on first show. No-op if the model is already loaded —
    // subsequent hide/show cycles via the tray won't re-trigger the
    // greeting.
    if (!llm.isLoaded() && !state.loading && !autoWakeStarted) {
      autoWakeStarted = true;
      loadActiveModel().catch((e) => console.error("[butler] auto-wake failed", e));
    }

    ensureTrayIcon();
  });

  // The default × close flow hides the cluster (since the tray icon
  // keeps the app alive in the registry). We just need to stop speaking
  // before it fades out — TOPIC_BEFORE_CLOSE fires inside closeWindow
  // before the hide animation starts. quitApp goes through the
  // registry's full teardown (which triggers onQuit → onCleanup).
  const unsubClose = busOn(TOPIC_BEFORE_CLOSE, (closingWin) => {
    if (closingWin === win) stopSpeaking();
  });

  onCleanup(() => {
    stopSpeaking();
    voice?.dispose();
    voice = null;
    if (thinkingInterval) {
      clearInterval(thinkingInterval);
      thinkingInterval = null;
    }
    tray.remove(TRAY_ID);
    unsubClose?.();
    // llm.unload is async; fire-and-forget. The Solid root disposes
    // synchronously so we can't await here.
    llm.unload().catch((e) => console.warn("[butler] unload failed", e));
    if (win) {
      win.removeEventListener("contextmenu", onContextMenu);
    }
  });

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

  // ── State-driven UI ────────────────────────────────────────────────

  // The asleep / ready / busy state derives directly from chat +
  // loading + speaking flags. These are functions so Solid re-runs the
  // bindings when state changes.
  function isAsleep() {
    return !llm.isLoaded() && !state.loading;
  }
  function isReady() {
    return !!state.chat && llm.isLoaded() && !state.loading;
  }
  function isBusy() {
    return state.generating || state.speaking || state.synth;
  }
  function inputDisabled() {
    return !isReady();
  }
  function inputReadOnly() {
    return isReady() && isBusy();
  }

  // Outer-shell visual state: drives the `data-state` attribute on the
  // root Box, which a nested `&[data-state="asleep"] ...` emotion rule
  // uses to dim the sprite + mouth and (via the zZz Box's own `hidden`)
  // show the "zZz" overlay. Three states map to the original CSS class
  // modifiers: "asleep" → .is-asleep, "ready" → .is-ready, ""+ default
  // → loading / speaking / generating / synth.
  function shellState() {
    if (isAsleep()) return "asleep";
    if (isReady()) return "ready";
    return "";
  }

  function stateLabelText() {
    if (state.loading) {
      const pct = typeof state.loadProgress === "number" ? ` ${state.loadProgress}%` : "";
      return `Loading${pct}`;
    }
    if (state.generating) {
      const frames = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";
      return `${frames[state.thinkingTick % frames.length]} Thinking`;
    }
    if (state.synth) return "Synthesizing";
    if (state.speaking) return "Speaking";
    if (isReady()) return "Ready";
    return "Asleep";
  }

  // Drive the "Thinking" spinner interval from a reactive effect — only
  // alive while state.generating, gone otherwise. Solid auto-cleans the
  // effect on dispose, but we still need to tear down the interval each
  // time the dep flips false.
  createEffect(() => {
    if (state.generating && !thinkingInterval) {
      thinkingInterval = setInterval(() => {
        state.thinkingTick = state.thinkingTick + 1;
      }, 100);
    } else if (!state.generating && thinkingInterval) {
      clearInterval(thinkingInterval);
      thinkingInterval = null;
      state.thinkingTick = 0;
    }
  });

  // Render the inline "loading" message (e.g. unknown model warning,
  // GPU error) below the reply when set. Imperative DOM, so styles ride
  // inline on `node.style.X` rather than via a class.
  createEffect(() => {
    if (!replyEl) return;
    const msg = state.loadingMessage;
    let node = /** @type {HTMLElement | null} */ (
      replyEl.querySelector("[data-butler-loading]")
    );
    if (msg) {
      if (!node) {
        replyEl.textContent = "";
        node = document.createElement("div");
        node.dataset.butlerLoading = "1";
        node.style.padding = "4px 8px";
        node.style.borderRadius = "4px";
        node.style.background = "rgb(var(--c-fg) / 0.06)";
        node.style.color = "rgb(var(--c-fg) / 0.8)";
        node.style.fontStyle = "italic";
        replyEl.appendChild(node);
      }
      node.textContent = msg.text;
      scrollReplyToBottom();
    } else if (node) {
      node.remove();
    }
  });

  // Repaint the mouth in idle state whenever Butler isn't speaking — so
  // theme flips (light/dark) and load-state transitions redraw the
  // outline.
  createEffect(() => {
    void state.speaking;
    void state.synth;
    if (!state.speaking && !state.synth && mouthEl) drawMouthIdle();
  });

  function scrollReplyToBottom() {
    if (replyEl) replyEl.scrollTop = replyEl.scrollHeight;
  }

  // ── Settings menu / context menu ──────────────────────────────────

  function onContextMenu(e) {
    // The window is isolated, so e.target retargets to the shadow host
    // at the cb-window level — walk the composed path to spot a
    // right-click that landed inside the input (which keeps the native
    // context menu).
    const path = /** @type {EventTarget[]} */ (e.composedPath());
    if (
      path.some((n) => {
        const el = /** @type {HTMLElement} */ (n);
        return el?.tagName === "TEXTAREA" || el?.tagName === "INPUT";
      })
    )
      return;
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
    if (!state.chat) return;
    abortController?.abort();
    stopSpeaking();
    const { model, voice: voiceFlag, tools } = state.chat;
    const fresh = makeFreshChat({ model });
    if (voiceFlag === false) fresh.voice = false;
    if (tools === true) fresh.tools = true;
    state.chat = fresh;
    if (replyEl) replyEl.textContent = "";
    if (inputEl) inputEl.value = "";
    // Re-greet like a fresh launch so the conversation reopens with
    // Butler's hello. Only when awake — if the model is asleep the
    // greeting fires on the next wake (same as first load). The
    // generating guard mirrors onCharacterClick's poke behavior.
    if (llm.isLoaded() && !state.generating) {
      greet({ poked: false }).catch((e) => console.error("[butler] reset greet failed", e));
    }
  }

  // ── Sprite click — wake / poke ──────────────────────────────────────

  function onCharacterClick() {
    if (state.loading) return;
    // Prime audio while we're inside the click gesture — the greeting
    // that follows a wake speaks long after this, too late to unlock.
    voice?.unlock();
    if (!llm.isLoaded()) {
      loadActiveModel();
      return;
    }
    // Awake — fresh model-generated reaction on each click.
    greet({ poked: true });
  }

  // Esc — cancel speech first, then in-flight generation. Mirrors the
  // PlainTalk panel's escape behavior.
  function onEscClicked() {
    if (state.speaking) {
      stopSpeaking();
      return;
    }
    if (state.generating) {
      abortController?.abort();
      return;
    }
  }

  // ── Voice (SAM retro synth → Web Audio) ────────────────────────────

  function voiceOn() {
    return state.chat?.voice !== false;
  }

  function toggleVoice() {
    if (!state.chat) return;
    state.chat.voice = !voiceOn();
    savePrefs({ ...loadPrefs(), voice: state.chat.voice });
    if (!voiceOn()) stopSpeaking();
  }

  function stopSpeaking() {
    voice?.stop();
    cancelMouthLoop();
    state.speaking = false;
    drawMouthIdle();
  }

  // Small models echo our *poke* / *hello* convention by emitting
  // their own RP stage directions like "*displaying X*". Render paired
  // single-line *…* runs as <em>; leave orphan *s, empty **, and
  // multi-line pairs as literal text rather than mangle them. DOM
  // nodes (not innerHTML) so the model can't smuggle markup.
  // Builds the formatted DOM and returns a segment table mapping each
  // rendered text node back to its character range in the *original*
  // (asterisk-bearing) string. The playback-synced reveal in
  // revealAndSpeak uses those ranges to unveil characters as the
  // voice plays through them while keeping <em> wrappers in place so
  // stage directions arrive already italicized.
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

  // Renders the formatted reply (so <em> wrappers are in place from the
  // start), then either shows it in one shot (voice off / nothing to
  // synthesize) or unveils it in sync with SAM playback while the mouth
  // draws the waveform. Returns a Promise that resolves when speaking
  // finishes (end / stop / failure) so callers can sequence UI side-
  // effects against the voice.
  function revealAndSpeak(text) {
    return new Promise((resolve) => {
      if (!replyEl) return resolve();
      const reply = replyEl;
      const segments = renderActions(reply, text);
      scrollReplyToBottom();

      const fullValues = segments.map((s) => s.node.nodeValue ?? "");
      const revealTo = (end) => {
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

      if (!voiceOn() || !voice) return resolve();

      // Voice on: collapse to empty, then reveal progressively in step
      // with playback. The engines emit no word-boundary events, so we
      // pace the reveal by voice.progress() — the fraction actually
      // *heard* off the audio clock (latency-compensated) — so the text
      // tracks the sound rather than leading it.
      for (const s of segments) s.node.nodeValue = "";
      stopSpeaking();

      const trace = mouthTrace();
      const tick = () => {
        if (!state.speaking) return;
        drawMouth(voice.getWaveform(), trace);
        revealTo(Math.round(voice.progress() * text.length));
        mouthRaf = requestAnimationFrame(tick);
      };

      voice
        .speak(text, {
          onPrepare: () => {
            // Engine import / neural model download + inference happen
            // before audio — show "Synthesizing" so it doesn't look
            // idle.
            state.synth = true;
          },
          onStart: () => {
            state.synth = false;
            state.speaking = true;
            cancelMouthLoop();
            mouthRaf = requestAnimationFrame(tick);
          },
        })
        .then(() => {
          cancelMouthLoop();
          revealTo(text.length);
          state.synth = false;
          state.speaking = false;
          drawMouthIdle();
          resolve();
        });
    });
  }

  // ── Robot mouth (waveform) ─────────────────────────────────────────

  // Colours resolved from theme tokens at draw time so the mouth tracks
  // light/dark mode. --c-accent is an "R G B" triple; --bg-window a hex.
  function mouthTrace() {
    const triple = mouthEl
      ? getComputedStyle(mouthEl).getPropertyValue("--c-accent").trim()
      : "";
    return triple ? `rgb(${triple})` : "rgb(40 70 140)";
  }
  function mouthCutout() {
    return (
      (mouthEl && getComputedStyle(mouthEl).getPropertyValue("--bg-window").trim()) || "#f2f6fa"
    );
  }

  // Size the backing store to the CSS box × DPR so the trace stays crisp.
  function mouthCtx() {
    const canvas = mouthEl;
    if (!canvas) return null;
    const cw = canvas.clientWidth;
    const ch = canvas.clientHeight;
    if (!cw || !ch) return null;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(cw * dpr);
    const h = Math.round(ch * dpr);
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    return canvas.getContext("2d");
  }

  // Bender-style mouth: the waveform's amplitude envelope becomes the
  // top lip and its mirror the bottom lip, enclosing a --bg-window
  // opening that bulges where the voice is loud and pinches to a thin
  // slit when quiet. `data` is time-domain bytes (128 = centre); null
  // draws idle.
  function drawMouth(data, trace) {
    const ctx = mouthCtx();
    if (!ctx) return;
    const W = ctx.canvas.width;
    const H = ctx.canvas.height;
    const dpr = window.devicePixelRatio || 1;
    const cy = H / 2;
    const minHalf = 0.8 * dpr;
    const maxHalf = H / 2;
    const cols = 28;
    const TAU = 0.26;
    const top = [];
    const bot = [];
    const n = data?.length ?? 0;
    for (let c = 0; c <= cols; c++) {
      const t = c / cols;
      const x = t * W;
      let env = 0;
      if (n) {
        const a = Math.floor(t * (n - 1));
        const b = Math.min(n - 1, Math.floor((t + 1 / cols) * (n - 1)));
        for (let i = a; i <= b; i++) {
          const d = Math.abs(data[i] - 128) / 128;
          if (d > env) env = d;
        }
      }
      const open = 1 - Math.exp(-env / TAU);
      const taper = Math.min(1, Math.min(t, 1 - t) / 0.12);
      const half = minHalf + (maxHalf - minHalf) * open * taper;
      top.push([x, cy - half]);
      bot.push([x, cy + half]);
    }
    ctx.clearRect(0, 0, W, H);
    ctx.beginPath();
    ctx.moveTo(top[0][0], top[0][1]);
    for (let i = 1; i < top.length; i++) ctx.lineTo(top[i][0], top[i][1]);
    for (let i = bot.length - 1; i >= 0; i--) ctx.lineTo(bot[i][0], bot[i][1]);
    ctx.closePath();
    ctx.fillStyle = mouthCutout();
    ctx.fill();
    ctx.strokeStyle = trace ?? mouthTrace();
    ctx.lineWidth = Math.max(1, dpr);
    ctx.stroke();
  }
  function drawMouthIdle() {
    drawMouth(null, mouthTrace());
  }
  function cancelMouthLoop() {
    if (mouthRaf) {
      cancelAnimationFrame(mouthRaf);
      mouthRaf = 0;
    }
  }

  // ── Model loading + chat round ─────────────────────────────────────

  async function loadActiveModel() {
    if (!state.chat) return;
    let entry = modelById(state.chat.model);
    if (!entry) {
      state.chat.model = DEFAULT_MODEL_ID;
      entry = modelById(DEFAULT_MODEL_ID);
    }
    if (!entry) {
      state.loadingMessage = { text: `Unknown model: ${state.chat.model}` };
      return;
    }
    state.loading = true;
    state.loadProgress = null;
    state.loadingMessage = null;
    console.log("[butler] waking up:", entry.id);
    try {
      await llm.loadModel(entry.id, (data) => {
        if (typeof data?.progress === "number") {
          state.loadProgress = Math.round(data.progress * 100);
        }
      });
    } catch (e) {
      const msg = `Couldn't wake up: ${e?.message ?? e}. WebGPU required.`;
      console.error("[butler] load failed —", msg, e);
      state.loading = false;
      state.loadProgress = null;
      state.loadingMessage = { text: msg };
      return;
    }
    state.loading = false;
    state.loadProgress = null;
    state.loadingMessage = null;
    if (inputEl) inputEl.focus();
    await greet({ poked: false });
  }

  // First wake-up after the model loads uses *hello*; clicking the
  // character pokes ("*poke*"). Both are pushed into chat.messages as
  // the user turn and run through streamReply, so the reaction
  // accumulates in conversation context.
  async function greet({ poked }) {
    if (!state.chat || !llm.isLoaded() || state.generating) return;
    state.chat.messages.push({
      role: "user",
      content: poked ? "*poke*" : "*hello*",
      ts: Date.now(),
    });
    if (replyEl) replyEl.textContent = "";
    await streamReply();
  }

  async function onSendClicked() {
    if (state.generating) {
      abortController?.abort();
      return;
    }
    const text = (inputEl?.value ?? "").trim();
    if (!text || !state.chat) return;
    state.chat.messages.push({ role: "user", content: text, ts: Date.now() });
    if (replyEl) replyEl.textContent = "";
    try {
      await streamReply();
    } finally {
      if (inputEl) {
        inputEl.value = "";
        autoGrowInput();
      }
    }
  }

  function autoGrowInput() {
    if (!inputEl) return;
    inputEl.style.height = "auto";
    const maxPx = parseFloat(getComputedStyle(inputEl).maxHeight) || Infinity;
    const target = Math.min(inputEl.scrollHeight, maxPx);
    inputEl.style.height = target + "px";
    inputEl.style.overflowY = inputEl.scrollHeight > maxPx ? "auto" : "hidden";
  }

  // Provider options for the current model. enable_thinking is a
  // Qwen3-specific chat-template flag; passing it to other models
  // (Llama 3, SmolLM2, Phi) sometimes causes the chat template to emit
  // empty <think></think> blocks anyway. Gate on the model id.
  function butlerProviderOptions() {
    const id = state.chat?.model ?? "";
    if (id.startsWith("Qwen3")) {
      return { "web-llm": { extra_body: { enable_thinking: false } } };
    }
    return undefined;
  }

  // Run a chat turn via Vercel AI SDK's streamText. The SDK handles
  // the multi-step tool loop natively (stopWhen: stepCountIs(8)).
  async function streamReply() {
    if (!state.chat) return;
    state.generating = true;
    abortController = new AbortController();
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
      const toolsEnabled = !!state.chat.tools;
      const result = /** @type {any} */ (streamText)({
        model: llm.getModel(),
        system: systemForModel,
        messages: messagesForModel,
        abortSignal: abortController.signal,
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
      // disabled they come through empty, but they're still in the raw
      // output — different inference stacks handle them differently;
      // WebLLM passes them through verbatim.
      acc = acc.replace(/<think>[\s\S]*?<\/think>\s*/g, "").trim();
    } catch (e) {
      console.error("[butler] stream failed", e);
      lastError = e;
    }

    state.generating = false;
    abortController = null;
    if (lastError) {
      if (replyEl) replyEl.textContent = `[error: ${lastError?.message ?? lastError}]`;
      return;
    }
    if (acc.trim() && state.chat) {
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
  // into role conflicts, and (b) the year is pinned to 2003 via
  // time.js's now() so the model can't drift out of the 2000s-era PC
  // framing. Built fresh per request so the date stays accurate even
  // on long-running sessions.
  function buildSystemContent() {
    const date = now().toLocaleDateString(undefined, {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
    });
    return `You are B.U.T.L.E.R. (Basic User Tool for Lookup, Explanation & Reference), a friendly chatbot inside pc, a retro simulation of an early-2000s personal computer. Today is ${date}. Reply briefly, in one or two short sentences.`;
  }

  // ── Settings sheet ────────────────────────────────────────────────

  function openSettings() {
    if (!state.chat || !win) return;

    // Build the settings form as a Solid tree rendered into a
    // container div, then hand the div to customDialog. All styling
    // lives inline on the Box call sites (was: `.butler-settings*` in
    // style.css). Each control commits live; the sheet has only a
    // "Done" button (no Cancel — every change auto-applies).
    const container = document.createElement("div");
    container.style.display = "flex";
    container.style.flexDirection = "column";
    container.style.gap = "10px";

    function persist() {
      if (!state.chat || !voice) return;
      savePrefs({
        model: state.chat.model,
        voice: state.chat.voice,
        tools: state.chat.tools,
        engine: voice.currentEngineId(),
      });
    }

    function resetChatTo(model, opts) {
      abortController?.abort();
      stopSpeaking();
      const fresh = makeFreshChat({ model });
      fresh.tools = !!opts.tools;
      fresh.voice = opts.voiceOn ? undefined : false;
      state.chat = fresh;
      if (replyEl) replyEl.textContent = "";
    }

    function applyModel(newModel) {
      if (!state.chat || newModel === state.chat.model) return;
      resetChatTo(newModel, { tools: state.chat.tools, voiceOn: voiceOn() });
      persist();
      if (llm.isLoaded()) llm.unload();
      loadActiveModel().catch((e) =>
        console.error("[butler] reload after model change failed", e),
      );
    }

    function applyTools(newTools) {
      if (!state.chat || newTools === !!state.chat.tools) return;
      resetChatTo(state.chat.model, { tools: newTools, voiceOn: voiceOn() });
      persist();
    }

    function applyEngine(id) {
      voice?.setEngine(id);
      persist();
    }

    function applyVoiceOn(on) {
      if (!state.chat) return;
      state.chat.voice = on ? undefined : false;
      if (!on) stopSpeaking();
      persist();
    }

    // Reactive local mirror of the chat/voice flags so the form
    // controls update when applyModel/etc. swap the underlying chat
    // record out from under us.
    const form = createMutable({
      model: state.chat.model,
      tools: !!state.chat.tools,
      voiceOn: voiceOn(),
      engine: voice?.currentEngineId() ?? "",
    });

    // Build the cb-select dropdown for Model + Voice. The pc-ui Select
    // widget produces a native <select>; we want the OS-chrome cb-select
    // popup that matches the rest of the desktop, so we use the Select
    // widget (which wraps cb-select internally).
    function cbSelectFor({ initialValue, options, onChange }) {
      return Select({
        value: initialValue,
        options,
        onChange,
      });
    }

    const dispose = render(
      () =>
        VStack(
          { gap: 10 },
          SettingsRow(
            {},
            Label({ text: "Model" }),
            cbSelectFor({
              initialValue: form.model,
              options: MODELS.map((m) => ({
                value: m.id,
                label: `${m.label} — ${formatSize(m.sizeMb)}`,
              })),
              onChange: (v) => {
                form.model = v;
                applyModel(v);
              },
            }),
          ),
          SettingsCheck(
            {},
            Checkbox({
              checked: () => form.tools,
              onChange: (v) => {
                form.tools = v;
                applyTools(v);
              },
              label: "Enable tool calling (recommended only on 3B+ models)",
            }),
          ),
          SettingsRow(
            {},
            Label({ text: "Voice" }),
            cbSelectFor({
              initialValue: form.engine,
              options: VOICE_ENGINES.map((e) => ({ value: e.id, label: e.label })),
              onChange: (v) => {
                form.engine = v;
                applyEngine(v);
              },
            }),
          ),
          SettingsCheck(
            {},
            Checkbox({
              checked: () => form.voiceOn,
              onChange: (v) => {
                form.voiceOn = v;
                applyVoiceOn(v);
              },
              label: "Enable voice",
            }),
          ),
        ),
      container,
    );

    customDialog({
      title: "B.U.T.L.E.R. Settings",
      body: container,
      parent: win,
      okLabel: "Done",
      cancel: false,
    }).finally(() => {
      dispose();
    });
  }

  // ── Component tree ────────────────────────────────────────────────
  //
  // Phase 2 layout: zero className on per-app rules. Visual state rides
  // on a `data-state` attribute (asleep / ready / ""), which a nested
  // `&[data-state="asleep"] ...` emotion rule reaches across child
  // boundaries to dim the sprite + mouth. The "zZz" overlay is its own
  // sibling Box, reactively `hidden` rather than rendered via `::after`.

  return Box(
    {
      "data-state": () => shellState(),
      style: {
        display: "flex",
        alignItems: "stretch",
        height: "100%",
        boxSizing: "border-box",
        // Dim the sprite + mouth while asleep — emotion's descendant
        // selectors reach across child Box boundaries to do the work that
        // the old `.butler-shell.is-asleep .butler-character` cascade did.
        '&[data-state="asleep"] [data-butler="character"]': { opacity: 0.55 },
        '&[data-state="asleep"] [data-butler="mouth"]': { opacity: 0.55 },
      },
    },
    HStack(
      { style: { alignItems: "stretch", height: "100%", boxSizing: "border-box" } },
      // Left column: sprite + Esc/state label. The square holds the
      // robot face + mouth; the divider on the right runs full height.
      // `position: relative` is needed so the zZz overlay can absolute-
      // position itself against this column.
      Box(
        {
          style: {
            position: "relative",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: "4px",
            flex: "0 0 auto",
            width: "120px",
            padding: "8px",
            borderRight: "1px solid rgb(var(--c-fg) / 0.25)",
            boxSizing: "border-box",
          },
        },
        Box(
          // Sprite + mouth share this square so the canvas can be
          // positioned in the robot's face coordinate space.
          {
            style: {
              position: "relative",
              width: "64px",
              height: "64px",
              flex: "0 0 auto",
            },
          },
          Box({
            // Robot silhouette — masked SVG so it picks up `currentColor`
            // (the parent's `rgb(var(--c-fg))`). Click pokes Butler.
            "data-butler": "character",
            style: {
              width: "64px",
              height: "64px",
              backgroundColor: "rgb(var(--c-fg))",
              mask: "url(../../../img/icons/noun-project/robot.svg) center/contain no-repeat",
              WebkitMask: "url(../../../img/icons/noun-project/robot.svg) center/contain no-repeat",
              cursor: "var(--cursor-pointer)",
            },
            onClick: onCharacterClick,
          }),
          Canvas({
            // Mouth — drawMouth() paints a Bender-style waveform here.
            // Coords match robot.svg's 8.3% inset viewBox (content ~53px
            // centered in the 64px box).
            "data-butler": "mouth",
            "aria-hidden": "true",
            style: {
              position: "absolute",
              left: "20px",
              top: "22px",
              width: "23px",
              height: "13px",
              pointerEvents: "none",
            },
            ref: (el) => {
              mouthEl = /** @type {HTMLCanvasElement} */ (el);
            },
          }),
        ),
        // zZz overlay — only visible while asleep. Absolutely positioned
        // against the side column so it doesn't push the state label.
        Box(
          {
            hidden: () => !isAsleep(),
            style: {
              position: "absolute",
              left: "calc(50% + 4px)",
              top: "8px",
              fontFamily: '"VT323", monospace',
              fontSize: "13px",
              letterSpacing: "0.1em",
              color: "rgb(var(--c-fg) / 0.8)",
              pointerEvents: "none",
            },
          },
          "zZz",
        ),
        Box(
          // State label (Asleep / Ready / Loading / Speaking / …). Click
          // routes to onEscClicked so the label doubles as a stop button.
          {
            style: {
              fontFamily: '"VT323", monospace',
              fontSize: "12px",
              letterSpacing: "0.05em",
              lineHeight: "1",
              color: "rgb(var(--c-fg) / 0.6)",
              minHeight: "12px",
              textAlign: "center",
            },
            onClick: onEscClicked,
          },
          () => stateLabelText(),
        ),
      ),
      // Right column: reply on top, input row below. Padding lives on
      // children so the side-divider runs the full height of the shell.
      Box(
        {
          style: {
            flex: "1 1 auto",
            display: "flex",
            flexDirection: "column",
            minWidth: 0,
            paddingBottom: "1px",
          },
        },
        Box({
          // Reply area — accumulated assistant turns + the loading-msg
          // node injected imperatively by the createEffect above.
          // `cb-selectable` is a shared utility class from base.css that
          // re-enables user-select inside the app-wide select-none reset.
          // Nested `& em` styles the italic stage-directions emitted by
          // renderActions (`<em>` text nodes wrapped around `*…*`).
          // The custom scrollbar widths re-declare what the global
          // `:not([group-lead])` rule doesn't catch for Butler.
          className: "cb-selectable",
          style: {
            flex: "1 1 auto",
            overflowY: "auto",
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
            minHeight: 0,
            padding: "8px 8px 8px 10px",
            borderBottom: "1px solid rgb(var(--c-fg) / 0.25)",
            "& em": {
              fontStyle: "italic",
              color: "rgb(var(--c-fg) / 0.65)",
            },
            "&::-webkit-scrollbar": { width: "10px", height: "10px" },
            "&::-webkit-scrollbar-button:vertical:start:decrement": { height: "10px" },
            "&::-webkit-scrollbar-button:vertical:end:increment": { height: "10px" },
          },
          ref: (el) => {
            replyEl = el;
          },
        }),
        Box(
          // Input row — the chevron prompt is absolutely positioned over
          // the textarea's left padding so the user keyboard input still
          // lands inside the visible chevron-prefixed line. The
          // `:focus-within` / `:has(textarea:disabled)` selectors tint
          // the chevron; the `& textarea` nested rule styles the actual
          // input (TextArea widget doesn't accept a `style` prop, so we
          // reach into the descendant rather than wrapping the textarea
          // in another Box).
          {
            style: {
              flex: "0 0 auto",
              position: "relative",
              padding: "0 4px",
              background: "var(--bg-input)",
              "&:focus-within [data-butler='prompt']": {
                color: "rgb(var(--c-accent))",
              },
              "&:has(textarea:disabled) [data-butler='prompt']": {
                opacity: 0.55,
              },
              "&:has(textarea:read-only) [data-butler='prompt']": {
                opacity: 0.55,
              },
              // Textarea body — match the original `.butler-input` rules
              // so the textarea is borderless transparent (the chevron
              // prompt sits on top of its left padding), auto-grows up
              // to 5 lines (height managed by autoGrowInput's imperative
              // height writes; max-height caps so taller content scrolls).
              "& textarea": {
                display: "block",
                width: "100%",
                resize: "none",
                background: "transparent",
                border: "none",
                padding: "4px 0 4px calc(1em + 4px)",
                lineHeight: "1.3",
                boxSizing: "border-box",
                maxHeight: "calc(1.3em * 5 + 8px)",
                overflowY: "hidden",
              },
              "& textarea:focus": { outline: "none" },
              "& textarea:read-only": { color: "rgb(var(--c-fg) / 0.55)" },
              "& textarea::-webkit-scrollbar": { width: "10px", height: "10px" },
            },
          },
          // Chevron prompt — absolutely positioned over the textarea's
          // left padding so the user keyboard input lands inside the
          // visible chevron-prefixed line. Icon renders a px-mask span
          // tinted with currentColor; the wrapping Box positions it and
          // carries the `data-butler="prompt"` hook the input-row's
          // `:focus-within` / `:has(:disabled)` selectors above use to
          // tint the chevron when the field is focused or disabled.
          Box(
            {
              "data-butler": "prompt",
              style: {
                position: "absolute",
                left: "4px",
                top: "4px",
                height: "1.3em",
                display: "flex",
                alignItems: "center",
                color: "rgb(var(--c-fg) / 0.7)",
                pointerEvents: "none",
                transition: "color 80ms linear",
              },
            },
            Icon({ name: "chevron-right" }),
          ),
          TextArea({
            // The actual input. Styling lives in the parent Box's
            // `& textarea` nested rule above (TextArea widget doesn't
            // pass through inline `style:` yet). Auto-grows up to 5
            // lines via autoGrowInput's imperative height writes.
            placeholder: "Enter query…",
            rows: 1,
            disabled: () => inputDisabled(),
            readOnly: () => inputReadOnly(),
            ref: (el) => {
              inputEl = /** @type {HTMLTextAreaElement} */ (el);
            },
            onInput: () => autoGrowInput(),
            onKeyDown: (e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                if (inputEl?.readOnly) return;
                onSendClicked();
              } else if (e.key === "Escape") {
                e.preventDefault();
                onEscClicked();
              }
            },
          }),
        ),
      ),
    ),
  );
}

export const { create } = defineApp({
  id: "butler",
  title: "B.U.T.L.E.R.",
  size: [360, 120],
  minWidth: 360,
  minHeight: 120,
  // Pixel-perfect chrome. Butler is a small utility companion: fixed
  // size, no minimise/maximise, no taskbar button (the tray icon owns
  // the running state), always-on-top so it overlays running apps,
  // start visible (the auto-wake in onMount fires the greeting), and
  // drag-anywhere because there's no big titlebar to grab.
  noResize: true,
  noMaximize: true,
  noMinimize: true,
  utility: true,
  alwaysOnTop: true,
  noTaskButton: true,
  dragAnywhere: true,
  center: true,
  minimized: false,
  component: Butler,
});
