// Butler — a single PlainTalk-style overlay: butler sprite + Esc label
// on the left, reply + input on the right. One persisted conversation
// at /Home/Library/Butler/chat.json; only the latest assistant reply
// is rendered (history persists invisibly for model context).
//
// When voice is on, replies are spoken with SAM (a retro 1982 software
// speech synth, see js/tts/) routed through Web Audio, so the robot's
// mouth can draw the real waveform while it talks. Text is revealed in
// sync with playback.
//
// Click the sprite to wake Butler up when asleep. Esc cancels in-
// flight speech or generation. Right-click anywhere on the window or
// on the tray icon for the mute / settings menu.

import { importCss } from "../../css-import.js";
// Adopted into the window's shadow root via mountWindow's `styles` (the
// isolated body) AND into the global document. The two top-level chrome
// rules — hide cb-collapse, narrow the .cb-title reserve — target the
// light-DOM titlebar, which a shadow-only copy can't reach (that's why they
// were silently dead). Same dual-adopt as stickies/amp; the body rules in
// the global copy match nothing (the body lives in the shadow), so nothing
// leaks.
const styleSheet = importCss(import.meta.url, "./style.css");
styleSheet
  .then((sheet) => {
    if (!document.adoptedStyleSheets.includes(sheet)) {
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    }
  })
  .catch((e) => console.error("[butler] chrome stylesheet adopt failed:", e));

import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { loadTemplate } from "../../template-loader.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { openMenu } from "../../menu.js";
import { customDialog } from "../../dialog.js";
import * as tray from "../../taskbar/tray.js";
import {
  toggleAppVisibility,
  quitApp,
  appsByKind,
  listRunningProcesses,
} from "../../app-registry.js";
import {
  MODELS,
  DEFAULT_MODEL_ID,
  TOOL_CONTEXT_WINDOW,
  modelById,
  modelSupportsNativeTools,
} from "./models.js";
import { makeFreshChat } from "./storage.js";
import { streamText, z } from "../../../vendor/web-llm/web-llm.mjs";
import { TOOLS } from "./tools.js";
import {
  buildReplyPrompt,
  buildToolCallSchema,
  buildToolDecisionPrompt,
  formatToolResults,
  parseToolCalls,
} from "./tool-protocol.js";
import * as llm from "./llm.js";
import { createVoice } from "../../tts/index.js";
import { createAgent, STANDARD_ANIMATIONS } from "./agent.js";
import { groupedEngines, DEFAULT_ENGINE } from "../../tts/voices/index.js";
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
      // Tray-resident companion: × hides (stops speaking) so it stays
      // available from the tray (issue #90).
      onClose: hide,
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/butler/template.html", "tpl-butler"),
      setup: wireUp,
    });
    showWindowGroup(win);
    if (state && !state.chat) {
      const prefs = loadPrefs();
      state.chat = makeFreshChat({ model: prefs.model });
      if (prefs.voice === false) state.chat.voice = false;
      if (prefs.tools === true) state.chat.tools = true;
      if (prefs.engine) state.voice.setEngine(prefs.engine);
    }
    ensureTrayIcon();
    applyBubbleState();
    // Auto-wake on launch (and on first show after a quit-induced
    // unload). No-op if the model is already loaded — subsequent
    // hide/show cycles via the tray won't re-trigger the greeting.
    if (state?.chat && !llm.isLoaded() && !state.loading) {
      loadActiveModel().catch((e) => console.error("[butler] auto-wake failed", e));
    }
  }

  function hide() {
    stopSpeaking();
    const w = butlerWin();
    if (w) hideWindowGroup(w);
  }

  async function onQuit() {
    stopSpeaking();
    state?.voice?.dispose();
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
      voice: createVoice(),
      mouthRaf: 0,
      synth: false,
      els: {
        shell: /** @type {HTMLElement}         */ (root.querySelector(".butler-shell")),
        side: /** @type {HTMLElement}         */ (root.querySelector(".butler-side")),
        char: /** @type {HTMLElement}         */ (root.querySelector(".butler-character")),
        mouth: /** @type {HTMLCanvasElement}   */ (root.querySelector("#butler-mouth")),
        label: /** @type {HTMLElement}         */ (root.querySelector("#butler-state-label")),
        reply: /** @type {HTMLElement}         */ (root.querySelector("#butler-reply")),
        input: /** @type {HTMLTextAreaElement} */ (root.querySelector("#butler-input")),
      },
      speaking: false,
    };

    // Microsoft Agent-compatible character controller (Play / Speak /
    // Think / MoveTo / GestureAt / Stop), driving the robot sprite. See
    // ./agent.js. Verbs are exposed on the app instance below so scripts
    // and the LLM (tell_app) can drive Butler like a classic MS Agent.
    state.agent = createAgent({
      face: state.els.char.parentElement,
      getWindow: () => butlerWin(),
      speak: (text) => revealAndSpeak(text),
      think: (text) => renderThought(text),
      stopSpeak: stopSpeaking,
    });

    // Draw the idle mouth once the window has laid out (clientWidth is 0
    // until then).
    requestAnimationFrame(drawMouthIdle);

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
    if (!state?.chat) return;
    state.abort?.abort();
    stopSpeaking();
    const { model, voice, tools } = state.chat;
    state.chat = makeFreshChat({ model });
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
      greet({ poked: false }).catch((e) => console.error("[butler] reset greet failed", e));
    }
  }

  function onCharacterClick() {
    if (state?.loading) return;
    // Prime audio while we're inside the click gesture — the greeting
    // that follows a wake speaks long after this, too late to unlock.
    state?.voice?.unlock();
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
    if (state?.speaking) {
      stopSpeaking();
      return;
    }
    if (state?.generating) {
      state.abort?.abort();
      return;
    }
  }

  // ── voice (SAM retro synth → Web Audio) ───────────────────────────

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
    state?.voice?.stop();
    cancelMouthLoop();
    if (state) {
      state.speaking = false;
      updateStatus();
    }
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

  // Think — render a silent line into the reply area, styled as a muted
  // italic "thought" (distinct from a spoken reply). No audio. Used by the
  // MS Agent `think` verb.
  function renderThought(text) {
    const reply = state?.els?.reply;
    if (!reply) return;
    stopSpeaking();
    reply.textContent = "";
    const em = document.createElement("em");
    em.className = "butler-thought";
    em.textContent = String(text ?? "");
    reply.appendChild(em);
    scrollReplyToBottom();
  }

  // Renders the formatted reply (so <em> wrappers are in place from the
  // start), then either shows it in one shot (voice off / nothing to
  // synthesize) or unveils it in sync with SAM playback while the mouth
  // draws the waveform. Returns a Promise that resolves when speaking
  // finishes (end / stop / failure) so callers can sequence UI
  // side-effects against the voice.
  function revealAndSpeak(text) {
    return new Promise((resolve) => {
      const reply = state?.els?.reply;
      if (!reply) return resolve();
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

      if (!voiceOn() || !state?.voice) return resolve();

      // Voice on: collapse to empty, then reveal progressively in step with
      // playback. The engines emit no word-boundary events, so we pace the
      // reveal by voice.progress() — the fraction actually *heard* off the
      // audio clock (latency-compensated) — so the text tracks the sound
      // rather than leading it.
      for (const s of segments) s.node.nodeValue = "";
      stopSpeaking();

      const trace = mouthTrace();
      const tick = () => {
        if (!state?.speaking) return;
        drawMouth(state.voice.getWaveform(), trace);
        revealTo(Math.round(state.voice.progress() * text.length));
        state.mouthRaf = requestAnimationFrame(tick);
      };

      state.voice
        .speak(text, {
          onPrepare: () => {
            // Engine import / neural model download + inference happen
            // before audio — show "Synthesizing" so it doesn't look idle.
            if (state) {
              state.synth = true;
              updateStatus();
            }
          },
          onStart: () => {
            if (!state) return;
            state.synth = false;
            state.speaking = true;
            updateStatus();
            cancelMouthLoop();
            state.mouthRaf = requestAnimationFrame(tick);
          },
        })
        .then(() => {
          cancelMouthLoop();
          revealTo(text.length);
          if (state) {
            state.synth = false;
            state.speaking = false;
            updateStatus();
          }
          drawMouthIdle();
          resolve();
        });
    });
  }

  // ── robot mouth (waveform) ────────────────────────────────────────

  // Colours resolved from theme tokens at draw time so the mouth tracks
  // light/dark mode. --c-accent is an "R G B" triple; --bg-window a hex.
  // The mouth opening is filled with --bg-window so it reads as a cut-out
  // in the silhouette (matching the eyes); the lips are stroked in accent.
  function mouthTrace() {
    const el = state?.els?.mouth;
    const triple = el ? getComputedStyle(el).getPropertyValue("--c-accent").trim() : "";
    return triple ? `rgb(${triple})` : "rgb(40 70 140)";
  }
  function mouthCutout() {
    const el = state?.els?.mouth;
    return (el && getComputedStyle(el).getPropertyValue("--bg-window").trim()) || "#f2f6fa";
  }

  // Size the backing store to the CSS box × DPR so the trace stays crisp.
  // Returns the 2d context, or null until the canvas has laid out.
  function mouthCtx() {
    const canvas = state?.els?.mouth;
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

  // Bender-style mouth: the waveform's amplitude envelope becomes the top
  // lip and its mirror the bottom lip, enclosing a --bg-window opening
  // that bulges where the voice is loud and pinches to a thin slit when
  // quiet. `data` is time-domain bytes (128 = centre); null draws idle.
  function drawMouth(data, trace) {
    const ctx = mouthCtx();
    if (!ctx) return;
    const W = ctx.canvas.width;
    const H = ctx.canvas.height;
    const dpr = window.devicePixelRatio || 1;
    const cy = H / 2;
    const minHalf = 0.8 * dpr; // closed-mouth half-thickness (the idle slit)
    const maxHalf = H / 2; // fully-open half-height
    const cols = 28; // downsample so the lips read as a waveform, not noise
    // Soft-saturating openness: 1 - e^(-env/TAU) rises quickly for quiet
    // speech but asymptotically approaches (never reaches) 1, so loud
    // syllables open the lips wide WITHOUT slamming flat against the
    // canvas edge — no clipped, maxed-out look. SAM's per-column peaks run
    // ~0.19 (typical) to ~0.5 (loudest), mapping to ~0.5–0.85 here, which
    // leaves headroom so the waveform shape survives at the top.
    const TAU = 0.26;
    const top = [];
    const bot = [];
    const n = data?.length ?? 0;
    for (let c = 0; c <= cols; c++) {
      const t = c / cols;
      const x = t * W;
      // Peak |deviation| across this column's slice of the buffer — fuller
      // and steadier than a single sample.
      let env = 0;
      if (n) {
        const a = Math.floor(t * (n - 1));
        const b = Math.min(n - 1, Math.floor((t + 1 / cols) * (n - 1)));
        for (let i = a; i <= b; i++) {
          const d = Math.abs(data[i] - 128) / 128;
          if (d > env) env = d;
        }
      }
      // Taper the outer columns to 0 so the lips meet at the corners — a
      // natural mouth shape, and no stray spike or vertical wall at the
      // canvas edges.
      const open = 1 - Math.exp(-env / TAU);
      const taper = Math.min(1, Math.min(t, 1 - t) / 0.12);
      const half = minHalf + (maxHalf - minHalf) * open * taper;
      top.push([x, cy - half]);
      bot.push([x, cy + half]);
    }
    ctx.clearRect(0, 0, W, H); // transparent outside the mouth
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
    if (state?.mouthRaf) {
      cancelAnimationFrame(state.mouthRaf);
      state.mouthRaf = 0;
    }
  }

  // ── state-driven UI ────────────────────────────────────────────────

  /** @param {{ loadingMessage?: string }} [opts] */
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
    const busy = state.generating || state.speaking || state.synth;
    input.disabled = !ready;
    input.readOnly = ready && busy;
    const loadPct =
      typeof state.loadProgress === "number" ? ` ${Math.round(state.loadProgress)}%` : "";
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
        : state.synth
          ? "Synthesizing"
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
    applyBubbleState(typeof textOverride === "string" ? { loadingMessage: textOverride } : {});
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
    // The model's weights are a "files"-kind package: first use runs the
    // Setup wizard (per-file download from the pinned upstream manifest,
    // sha256-verified, into WebLLM's own Cache API scopes); once installed
    // this resolves instantly and the loadModel below is 100% cache hits —
    // no network. See js/packages/files-install.js.
    if (entry.pkgId) {
      try {
        const { ensurePackage } = await import("../../packages/install.js");
        await ensurePackage(entry.pkgId);
      } catch (e) {
        const cancelled = e?.name === "CancelError";
        console.warn("[butler] model install did not complete:", e);
        state.loading = false;
        state.loadProgress = null;
        updateStatus(
          cancelled ? "Model install cancelled." : `Couldn't install model: ${e?.message ?? e}`,
        );
        return;
      }
    }
    try {
      // WebLLM's initProgressCallback fires with { progress: 0..1, text,
      // timeElapsed }. We use it just to drive the UI label — the
      // per-file status text floods the console, so it's not logged.
      // The user-visible "Loading NN%" indicator is enough.
      // Tool calling injects the tool schemas into every prompt, overflowing
      // the model's default 4096-token window — request a larger context
      // when tools are on (costs extra KV-cache VRAM, so only then).
      await llm.loadModel(
        entry.id,
        (data) => {
          if (typeof data?.progress === "number") {
            state.loadProgress = Math.round(data.progress * 100);
            updateStatus();
          }
        },
        { contextWindowSize: state.chat.tools ? TOOL_CONTEXT_WINDOW : undefined },
      );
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

  // ── native tool loop ──────────────────────────────────────────────
  // Multi-step cap. Each step is a full generation; 4 covers the deepest
  // real chain (list_apps → open_app → confirmation) with one to spare.
  const MAX_TOOL_STEPS = 4;

  // Plain-JSON tool specs for the system prompt + grammar, derived from TOOLS.
  // zod 4's own JSON-schema export keeps tools.js the single source of truth;
  // the $schema banner is stripped as prompt noise. Any string `app` param is
  // constrained to the real windowed-app ids (an enum), so the grammar makes
  // it impossible for the model to invent one (e.g. "calculator" for "calc").
  function toolSpecs() {
    const appIds = appsByKind("app").map((a) => a.id);
    return Object.entries(TOOLS).map(([name, t]) => {
      const parameters = /** @type {any} */ (z).toJSONSchema(t.inputSchema);
      delete parameters.$schema;
      const appProp = parameters?.properties?.app;
      if (appProp && appProp.type === "string" && appIds.length) {
        appProp.enum = appIds;
      }
      return { name, description: t.description ?? "", parameters };
    });
  }

  // Compact "appId: verb(args), …" catalog of every app's real scriptable
  // surface, inlined into the decision prompt so the model uses real verbs
  // (calc: press/display/clear) instead of inventing them and never has to
  // spend a discovery step calling list_app_dictionary. Same data that tool
  // returns, placed where a weak model can't skip it.
  async function appVerbCatalog() {
    try {
      const { APPS } = await import("../../app-registry.js");
      const { listDictionaries } = await import("../../scripting/dictionary.js");
      return listDictionaries(APPS)
        .filter((d) => Object.keys(d.verbs).length)
        .map((d) => {
          const verbs = Object.entries(d.verbs).map(([n, decl]) => {
            const args = Object.keys(/** @type {any} */ (decl).args || {});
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

  // Execute one parsed tool call, zod-validating args first. Never throws —
  // errors come back as result strings so the model can react in-context.
  async function execToolCall(/** @type {{name: string, arguments: object}} */ call) {
    const t = /** @type {any} */ (TOOLS)[call.name];
    if (!t) return { name: call.name, result: `Error: unknown tool "${call.name}".` };
    try {
      const args = t.inputSchema?.parse
        ? t.inputSchema.parse(call.arguments ?? {})
        : call.arguments;
      const out = await t.execute(args);
      return { name: call.name, result: String(out ?? "OK") };
    } catch (e) {
      return { name: call.name, result: `Error: ${e?.message ?? e}` };
    }
  }

  // Merge consecutive same-role turns into `into` — the engine's conversation
  // builder is strict about ordering (a failed generation can leave two user
  // turns back to back, and two-phase tool turns append results as a user
  // turn after the user's question).
  function appendMerged(into, role, content) {
    const prev = into[into.length - 1];
    if (prev && prev.role === role) prev.content += `\n\n${content}`;
    else into.push({ role, content });
  }

  // ── Tool-calling strategy seam ──────────────────────────────────────
  // Butler gets tool calls from the model ONE of two ways; runToolTurn picks:
  //
  //   • GRAMMAR (runGrammarToolTurn) — the DEFAULT today. Sub-7B models don't
  //     reliably emit function calls, so we CONSTRAIN the output with WebLLM's
  //     XGrammar (response_format json_object + schema) and parse the
  //     guaranteed-valid JSON ourselves. This is bespoke decoding
  //     (tool-protocol.js) — the state of the art for this model tier (see
  //     PR #432 / the session blog post), but code WE maintain.
  //
  //   • NATIVE (runNativeToolTurn) — the DROP-IN for when models catch up.
  //     Passes `tools` to the engine and reads structured `message.tool_calls`
  //     back (WebLLM's OpenAI-compatible function-calling). No schema, no
  //     prompt engineering, no custom parser — the model does it.
  //
  // A model routes to NATIVE when its models.js entry sets `nativeTools:true`
  // (none do today — WebLLM's native FC is WIP + whitelisted to 8B Hermes).
  // ►► TO DROP THE CUSTOM DECODER once every supported model is native: flip
  // those flags, then delete runGrammarToolTurn + tool-protocol.js + the
  // schema/verb-catalog plumbing in toolSpecs/appVerbCatalog. runNativeToolTurn
  // and this dispatcher are all that need to remain. ◄◄
  function runToolTurn(persona, history, signal) {
    return modelSupportsNativeTools(state.chat.model)
      ? runNativeToolTurn(persona, history, signal)
      : runGrammarToolTurn(persona, history, signal);
  }

  // GRAMMAR strategy — the two-phase tool turn (see tool-protocol.js header):
  //   1. DECISION — generate under a JSON-array schema (grammar-constrained
  //      via WebLLM's Structured JSON Generation), so the output is valid by
  //      construction; parseToolCalls is just JSON.parse. Execute, feed
  //      results back, repeat until the model returns [] (or the cap/abort).
  //   2. REPLY — one UNCONSTRAINED generation for the natural-language answer.
  // Non-streaming create() is fine: Butler never paints deltas — the reply is
  // accumulated in full and then revealed by revealAndSpeak.
  async function runGrammarToolTurn(persona, history, signal) {
    const engine = llm.getRawEngine();
    if (!engine) throw new Error("model not loaded");
    const specs = toolSpecs();
    // WebLLM's grammar compiler (compileJSONSchema) takes the schema as a
    // JSON *string*, not an object (its native path stores the schema as a
    // string too) — passing an object throws "Cannot pass non-string to
    // std::string".
    const schema = JSON.stringify(buildToolCallSchema(specs));
    // Qwen3's thinking mode off, matching butlerProviderOptions.
    const extra = state.chat.model.startsWith("Qwen3")
      ? { extra_body: { enable_thinking: false } }
      : {};
    const onAbort = () => engine.interruptGenerate?.();
    signal.addEventListener("abort", onAbort);
    try {
      // ── Phase 1: decision loop (grammar-constrained JSON) ──────────────
      const appVerbs = await appVerbCatalog();
      // Apps with a window already open (excluding Butler itself) — so the
      // model controls them instead of re-opening (calc is multi-window).
      const runningApps = listRunningProcesses()
        .filter((p) => p.id !== "butler" && p.windowCount > 0)
        .map((p) => p.id)
        .join(", ");
      const decision = [
        { role: "system", content: buildToolDecisionPrompt(specs, { appVerbs, runningApps }) },
      ];
      for (const m of history) appendMerged(decision, m.role, m.content);
      const allResults = [];
      let lastToolResult = /** @type {string|null} */ (null);
      // Stop only when the model repeats the EXACT SAME whole plan two steps
      // running (a genuine stuck loop). We do NOT dedupe individual calls —
      // legitimate sequences repeat a call (calc 1+1 presses "1" twice), and
      // an earlier per-call dedupe silently dropped the second press.
      let lastPlan = "";
      for (let step = 0; step < MAX_TOOL_STEPS; step++) {
        if (signal.aborted) break;
        const res = await engine.chat.completions.create({
          messages: decision,
          response_format: { type: "json_object", schema },
          ...extra,
        });
        // Strip Qwen3/3.5 <think>…</think> (present even with enable_thinking
        // off) before parsing — otherwise the leading think block makes
        // JSON.parse fail and every decision reads as [].
        const text = (res?.choices?.[0]?.message?.content ?? "")
          .replace(/<think>[\s\S]*?<\/think>\s*/g, "")
          .trim();
        console.log(`[butler] tool decision ${step}:`, text);
        const calls = parseToolCalls(text);
        if (!calls.length) break;
        const plan = JSON.stringify(calls);
        if (plan === lastPlan) break; // identical plan again → stuck, stop
        lastPlan = plan;
        decision.push({ role: "assistant", content: text });
        const results = [];
        for (const call of calls) {
          const r = await execToolCall(call);
          console.log("[butler] tool:", call.name, call.arguments, "→", r.result);
          results.push(r);
          lastToolResult = r.result;
        }
        allResults.push(...results);
        appendMerged(decision, "user", formatToolResults(results));
      }
      if (signal.aborted) return { text: "", lastToolResult };

      // ── Phase 2: natural-language reply (unconstrained) ───────────────
      const usedTools = allResults.length > 0;
      const reply = [{ role: "system", content: buildReplyPrompt(persona, usedTools) }];
      for (const m of history) appendMerged(reply, m.role, m.content);
      if (usedTools) {
        appendMerged(reply, "user", `[Tool results]\n${formatToolResults(allResults)}`);
      }
      const res = await engine.chat.completions.create({ messages: reply, ...extra });
      let text = res?.choices?.[0]?.message?.content ?? "";
      text = text.replace(/<think>[\s\S]*?<\/think>\s*/g, "").trim();
      return { text, lastToolResult };
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }

  // NATIVE strategy — pass `tools` to the engine and drive the standard
  // OpenAI function-calling loop off `message.tool_calls`. No schema, no
  // decision prompt, no custom parser: the model emits calls, we execute and
  // feed results back as role:"tool" messages (per tool_call_id), repeat until
  // it answers in prose. This is deliberately minimal — it's the path that
  // SURVIVES when the custom grammar decoder is dropped. Unreached until a
  // model sets `nativeTools:true` (see the strategy-seam note above).
  async function runNativeToolTurn(persona, history, signal) {
    const engine = llm.getRawEngine();
    if (!engine) throw new Error("model not loaded");
    const tools = toolSpecs().map((s) => ({
      type: "function",
      function: { name: s.name, description: s.description, parameters: s.parameters },
    }));
    const extra = state.chat.model.startsWith("Qwen3")
      ? { extra_body: { enable_thinking: false } }
      : {};
    const messages = [{ role: "system", content: persona }];
    for (const m of history) appendMerged(messages, m.role, m.content);
    let lastToolResult = /** @type {string|null} */ (null);
    const onAbort = () => engine.interruptGenerate?.();
    signal.addEventListener("abort", onAbort);
    try {
      for (let step = 0; step < MAX_TOOL_STEPS; step++) {
        if (signal.aborted) break;
        const res = await engine.chat.completions.create({
          messages,
          tools,
          tool_choice: "auto",
          ...extra,
        });
        const msg = res?.choices?.[0]?.message ?? {};
        const toolCalls = msg.tool_calls ?? [];
        if (!toolCalls.length) {
          const text = (msg.content ?? "").replace(/<think>[\s\S]*?<\/think>\s*/g, "").trim();
          return { text, lastToolResult };
        }
        messages.push({ role: "assistant", content: msg.content ?? "", tool_calls: toolCalls });
        for (const tc of toolCalls) {
          let args = {};
          try {
            args = JSON.parse(tc.function?.arguments ?? "{}");
          } catch {
            args = {};
          }
          const r = await execToolCall({ name: tc.function?.name, arguments: args });
          console.log("[butler] tool (native):", tc.function?.name, args, "→", r.result);
          lastToolResult = r.result;
          messages.push({ role: "tool", tool_call_id: tc.id, content: r.result });
        }
      }
      return { text: "", lastToolResult };
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }

  // Run a chat turn. Plain chat goes through Vercel AI SDK's streamText;
  // tool-enabled turns go through runToolTurn (the strategy dispatcher —
  // grammar-constrained today, native function-calling when a model supports
  // it). Either way we collect the final visible text and speak it.
  async function streamReply() {
    if (!state?.chat) return;
    state.generating = true;
    state.abort = new AbortController();
    updateStatus();
    stopSpeaking();

    let acc = "";
    let lastError = null;
    // Fallback confirmation when the reply phase comes back empty but a tool
    // ran (see below).
    let lastToolResult = /** @type {string|null} */ (null);
    // WebLLM's inference worker can throw on an internal promise we don't hold
    // (e.g. a grammar-compile error), which escapes as an unhandledrejection
    // instead of rejecting the create() we await — the turn would otherwise
    // hang with the error only in the console. Race the work against this
    // guard so any escaped engine failure surfaces in the Butler window.
    let onRejection = /** @type {((e: any) => void) | null} */ (null);
    const engineFailed = new Promise((_, reject) => {
      onRejection = (ev) => reject(ev?.reason ?? new Error("inference engine error"));
      globalThis.addEventListener?.("unhandledrejection", onRejection);
    });
    try {
      const messagesForModel = state.chat.messages.map((m) => ({
        role: m.role,
        content: m.content,
      }));
      const systemForModel = buildSystemContent();
      console.log("[butler] → system:", systemForModel);
      console.log("[butler] → messages:", messagesForModel);
      const toolsEnabled = !!state.chat.tools;
      const generate = async () => {
        if (toolsEnabled) {
          // Grammar-constrained two-phase tool turn (tool-protocol.js): a
          // JSON-schema-constrained decision loop, then an unconstrained
          // prose reply. Replaces the AI-SDK provider's text-fence tool
          // protocol, which injected a competing persona + fence examples
          // small models parroted and role-played against.
          const turn = await runToolTurn(systemForModel, messagesForModel, state.abort.signal);
          lastToolResult = turn.lastToolResult;
          return turn.text;
        }
        // Plain streaming chat — no tools. Without tools the AI SDK's
        // per-chunk processToolCallStream / detectStreamingFence overhead is
        // skipped, so the for-await on textStream doesn't hammer the main
        // thread the way it did when tools were live.
        const result = /** @type {any} */ (streamText)({
          model: llm.getModel(),
          system: systemForModel,
          messages: messagesForModel,
          abortSignal: state.abort.signal,
          providerOptions: butlerProviderOptions(),
        });
        let out = "";
        for await (const delta of result.textStream) out += delta;
        return out;
      };
      acc = await Promise.race([generate(), engineFailed]);
      console.log("[butler] ← raw:", acc);
      // Strip Qwen3's <think>…</think> blocks. With enable_thinking
      // disabled they come through empty, but they're still in the
      // raw output — different inference stacks handle them
      // differently; WebLLM passes them through verbatim.
      acc = acc.replace(/<think>[\s\S]*?<\/think>\s*/g, "").trim();
      // The tool reply phase is an unconstrained prose generation, so it no
      // longer emits tool-fence envelopes — the old ```tool_result strip is
      // gone. Keep a minimal safety net: if the reply came back empty but a
      // tool ran, surface the last tool result as the confirmation.
      if (!acc && lastToolResult) {
        acc = /^\s*[[{]/.test(lastToolResult) ? "Done." : lastToolResult.trim();
      }
    } catch (e) {
      console.error("[butler] stream failed", e);
      lastError = e;
    } finally {
      if (onRejection) globalThis.removeEventListener?.("unhandledrejection", onRejection);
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
  // Tool instructions are NOT here: when tools are on, runToolTurn's decision
  // phase wraps this persona with the tool catalog + a JSON-array instruction
  // (grammar-constrained), and the reply phase uses it plain (see
  // tool-protocol.js). Plain chat never mentions tools it doesn't have.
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

  // Opens Butler's Settings as a sheet attached to the main window (via
  // customDialog's parent mode): it slides out of the titlebar, dims the chat
  // body behind it, and follows the window as it moves. There's no Save/Cancel
  // row — every control auto-applies on change and persists immediately; the
  // titlebar × (or Esc / click-away) dismisses the sheet. The sheet's body
  // lives in its own shadow root, so butler's stylesheet is adopted there via
  // customDialog's `styles` — the same way the file picker passes its CSS.
  function openSettings() {
    if (!state?.chat) return;
    const win = butlerWin();
    if (!win) return;

    const root = document.createElement("div");
    root.className = "butler-settings";

    const modelLabel = document.createElement("label");
    modelLabel.className = "butler-settings-row";
    const modelLabelText = document.createElement("span");
    modelLabelText.textContent = "Model";
    const sel = /** @type {any} */ (document.createElement("cb-select"));
    sel.options = MODELS.map((m) => ({
      value: m.id,
      // Show the GPU-memory need for the heavy models. WebGPU deliberately
      // doesn't expose total VRAM (so we can't auto-gate), so surface the
      // requirement and let the user judge against their hardware.
      label:
        m.vramMb && m.vramMb >= 4000
          ? `${m.label} — ${formatSize(m.sizeMb)} · needs ~${(m.vramMb / 1024).toFixed(1)} GB GPU`
          : `${m.label} — ${formatSize(m.sizeMb)}`,
    }));
    sel.value = state.chat.model;
    sel.addEventListener("change", () => applyModel(sel.value));
    modelLabel.append(modelLabelText, sel);

    // Tool-calling checkbox — sub-3B models don't reliably emit function
    // calls and adding the schemas balloons the prompt; off by default.
    // Best paired with Llama 3.2 3B or larger.
    const toolsLabel = document.createElement("label");
    toolsLabel.className = "butler-settings-check";
    const toolsBox = document.createElement("input");
    toolsBox.type = "checkbox";
    toolsBox.checked = !!state.chat.tools;
    toolsBox.addEventListener("change", () => applyTools(toolsBox.checked));
    const toolsLabelText = document.createElement("span");
    toolsLabelText.textContent = "Enable tool calling (recommended only on 3B+ models)";
    toolsLabel.append(toolsBox, toolsLabelText);

    // Voice engine picker — populated from the voices registry. The engine
    // renders to PCM that drives both the audio and the mouth waveform;
    // neural engines (Piper/Kokoro) download a model on first use.
    const engineLabel = document.createElement("label");
    engineLabel.className = "butler-settings-row";
    const engineLabelText = document.createElement("span");
    engineLabelText.textContent = "Voice";
    const engineSel = /** @type {any} */ (document.createElement("cb-select"));
    engineSel.options = groupedEngines().flatMap(({ group, engines }) => [
      { header: group },
      ...engines.map((e) => ({
        value: e.id,
        label: e.short,
        trailingIcon: e.id === DEFAULT_ENGINE ? "px-star-solid" : undefined,
      })),
    ]);
    engineSel.value = state.voice.currentEngineId();
    engineSel.addEventListener("change", () => applyEngine(engineSel.value));
    engineLabel.append(engineLabelText, engineSel);

    // "Enable voice" mirrors the tray/context-menu Voice toggle — both write
    // to state.chat.voice and voiceOn() reads it.
    const voiceOnLabel = document.createElement("label");
    voiceOnLabel.className = "butler-settings-check";
    const voiceOnBox = document.createElement("input");
    voiceOnBox.type = "checkbox";
    voiceOnBox.checked = voiceOn();
    voiceOnBox.addEventListener("change", () => applyVoiceOn(voiceOnBox.checked));
    const voiceOnLabelText = document.createElement("span");
    voiceOnLabelText.textContent = "Enable voice";
    voiceOnLabel.append(voiceOnBox, voiceOnLabelText);

    root.append(modelLabel, toolsLabel, engineLabel, voiceOnLabel);

    // Persist the current model/voice/tools/engine state in one shot.
    function persist() {
      savePrefs({
        model: state.chat.model,
        voice: state.chat.voice,
        tools: state.chat.tools,
        engine: state.voice.currentEngineId(),
      });
    }

    // Changing model or tool affordances makes mid-conversation continuity
    // meaningless (the history was produced under a different model / tool
    // setup), so swap in a fresh chat. Carry over the live voice + tools
    // toggle state since makeFreshChat resets to defaults.
    function resetChatTo(model) {
      if (state.abort) state.abort.abort();
      stopSpeaking();
      state.chat = makeFreshChat({ model });
      state.chat.tools = toolsBox.checked;
      // voice is on by default — only pin the field when turned OFF.
      state.chat.voice = voiceOnBox.checked ? undefined : false;
      state.els.reply.textContent = "";
    }

    function applyModel(newModel) {
      if (newModel === state.chat.model) return;
      console.log(
        `[butler] model changed: ${state.chat.model} → ${newModel}` +
          ` (native tools: ${modelSupportsNativeTools(newModel) ? "yes" : "no, grammar-constrained"})`,
      );
      resetChatTo(newModel);
      persist();
      // Reload under the new model; loadActiveModel re-greets on success.
      if (llm.isLoaded()) llm.unload();
      loadActiveModel().catch((e) => console.error("[butler] reload after model change failed", e));
    }

    function applyTools(newTools) {
      if (newTools === !!state.chat.tools) return;
      console.log(
        `[butler] tool calling ${newTools ? "enabled" : "disabled"} (model ${state.chat.model})`,
      );
      resetChatTo(state.chat.model);
      persist();
      // The context window is chosen at load time from the tools flag (tools
      // need a bigger KV cache — see loadActiveModel), so toggling tools must
      // reload the engine, not just refresh the status line. If asleep, the
      // next wake picks up the new flag on its own.
      if (llm.isLoaded()) {
        llm.unload();
        loadActiveModel().catch((e) =>
          console.error("[butler] reload after tools change failed", e),
        );
      } else {
        updateStatus();
      }
    }

    function applyEngine(id) {
      // Loads lazily on the next utterance — the engines are small.
      state.voice.setEngine(id);
      persist();
    }

    function applyVoiceOn(on) {
      state.chat.voice = on ? undefined : false;
      if (!on) stopSpeaking();
      persist();
    }

    // Auto-apply: a single "Done" button (no Cancel — every change commits
    // live as it's made). Done / Esc / click-away all just dismiss. butler's
    // stylesheet is adopted into the sheet's shadow root via `styles`.
    customDialog({
      title: "B.U.T.L.E.R. Settings",
      body: root,
      parent: win,
      okLabel: "Done",
      cancel: false,
      styles: [styleSheet],
    });
  }

  // ── Microsoft Agent scripting surface ─────────────────────────────────
  // Verbs modeled on the classic MS Agent Character object, declared in
  // manifest.js and dispatched via the cross-app scripting bridge (Wren
  // scripts + Butler's own tell_app tool). Each ensures the character is
  // shown first (MS Agent required Show before animating) so the verbs work
  // standalone, then delegates to the agent controller. None of these
  // touch the LLM — they drive the sprite directly.

  /** @param {{ animation?: string }} [args] */
  async function play({ animation } = {}) {
    await show();
    return state?.agent?.play(animation);
  }

  /** @param {{ text?: string }} [args] */
  async function speak({ text } = {}) {
    await show();
    return state?.agent?.speak(text);
  }

  /** @param {{ text?: string }} [args] */
  async function think({ text } = {}) {
    await show();
    return state?.agent?.think(text);
  }

  /** @param {{ x?: number, y?: number, speed?: number }} [args] */
  async function moveTo({ x, y, speed } = {}) {
    await show();
    return state?.agent?.moveTo(x, y, speed);
  }

  /** @param {{ x?: number, y?: number }} [args] */
  async function gestureAt({ x, y } = {}) {
    await show();
    return state?.agent?.gestureAt(x, y);
  }

  function stopAgent() {
    state?.agent?.stop();
  }

  // The list of animation names Play accepts (the MS Agent Standard Set).
  function animations() {
    return STANDARD_ANIMATIONS;
  }

  return {
    show,
    hide,
    isVisible,
    onQuit,
    play,
    speak,
    think,
    moveTo,
    gestureAt,
    stop: stopAgent,
    animations,
  };
}
