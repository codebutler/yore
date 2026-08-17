// butler-window.ts — the DOM-free driver for Butler. The toolkit view
// (view.ts) builds the left/right chrome (status label, input, statusbar) and
// hands this file the two empty host boxes — the 64×64 character face and the
// reply area — via Widget.hostEl. Everything that is genuinely imperative
// (the masked robot sprite, the Bender-style mouth <canvas> that draws the
// live TTS waveform, the thought/asleep chrome, the SAM→WebAudio voice with
// its playback-synced text reveal, and the Microsoft Agent character
// controller from agent.ts) lives here, but reaches the DOM only through
// sdk/platform/dom.ts's `HTMLElement` handles and sdk/platform/canvas.ts's `CanvasEl`
// — this file names no lib-dom type of its own, and is listed in
// tsconfig.nodom.json next to agent.ts/models.ts (#627 Phase 3). The pure
// agent helpers + STANDARD_ANIMATIONS stay in agent.ts (with agent.test.ts);
// the pure reply/label helpers in butler-model.ts.

import { createVoice } from "../../tts/index.ts";
import { createAgent, STANDARD_ANIMATIONS } from "./agent.ts";
import { splitStageDirections } from "./butler-model.ts";
import { effect } from "../../../sdk/gui/reactive.ts";
import type { ButlerStore } from "./store.ts";
import {
  type Host,
  adoptMicroSheet,
  elementWindow,
  onElementDelegated,
} from "../../../sdk/platform/dom.ts";

// The character surface CSS the toolkit can't express: the mask sprite, the
// mouth cut-out geometry, the asleep/thought chrome, and the gesture keyframes
// (MS Agent's ~60 Standard Animations map onto this small vocabulary — see
// agent.ts#resolveAnimation). Adopted into the window's shadow root once via
// `native stylesheet adoption` (de-duped per root by sdk/platform/dom.ts's `adoptMicroSheet`),
// the classic style.css character block ported verbatim.
const CHARACTER_CSS = `
.butler-face {
  position: relative; width: 64px; height: 64px; flex: 0 0 auto;
  transform-origin: 50% 90%;
}
.butler-character {
  width: 64px; height: 64px;
  background-color: rgb(var(--c-fg));
  mask: url(img/icons/noun-project/robot.svg) center/contain no-repeat;
  -webkit-mask: url(img/icons/noun-project/robot.svg) center/contain no-repeat;
  cursor: var(--cursor-pointer);
}
.butler-mouth {
  position: absolute; left: 20px; top: 22px; width: 23px; height: 13px;
  pointer-events: none;
}
.butler-face.is-asleep .butler-character { opacity: 0.55; }
.butler-face.is-asleep .butler-mouth { opacity: 0.55; }
.butler-zzz {
  display: none; position: absolute; left: 46px; top: 2px;
  font-family: 'VT323', monospace; font-size: 13px; letter-spacing: 0.1em;
  color: rgb(var(--c-fg) / 0.8); pointer-events: none;
}
.butler-face.is-asleep .butler-zzz { display: block; }

.butler-reply em { font-style: italic; color: rgb(var(--c-fg) / 0.65); }
.butler-reply em.butler-thought { display: block; font-style: italic; color: rgb(var(--c-fg) / 0.6); }
.butler-message {
  padding: 4px 8px; border-radius: 4px;
  background: rgb(var(--c-fg) / 0.06); color: rgb(var(--c-fg) / 0.8);
}
.butler-message.is-loading { font-style: italic; }

/* Clippy-style tip balloon inside the reply pane */
.butler-tip { display: flex; flex-direction: column; gap: 8px; font-size: 13px; line-height: 1.35; }
.butler-tip-prompt { color: rgb(var(--c-fg) / 0.9); }
.butler-tip-choices { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
.butler-tip-choices li { margin: 0; padding: 0; }
.butler-tip-choice {
  display: inline-flex; align-items: center; gap: 8px;
  color: rgb(var(--c-accent)); text-decoration: underline;
  cursor: var(--cursor-pointer); background: none; border: 0; padding: 0;
  font: inherit; text-align: left;
}
.butler-tip-choice:hover { color: rgb(var(--c-accent) / 0.85); }
.butler-tip-bullet {
  width: 8px; height: 8px; border-radius: 50%; flex: 0 0 auto;
  background: rgb(var(--c-accent)); box-shadow: inset 0 0 0 1px rgb(var(--c-fg) / 0.25);
}
.butler-tip-again {
  display: inline-flex; align-items: center; gap: 6px;
  margin-top: 2px; font-size: 12px; color: rgb(var(--c-fg) / 0.7);
  cursor: var(--cursor-pointer); user-select: none;
}
.butler-tip-again input { margin: 0; cursor: var(--cursor-pointer); }

@media (prefers-reduced-motion: no-preference) {
  .butler-face.is-nod { animation: butler-nod 0.7s ease-in-out; }
  .butler-face.is-shake { animation: butler-shake 0.7s ease-in-out; }
  .butler-face.is-wave { animation: butler-wave 1.2s ease-in-out; }
  .butler-face.is-celebrate { animation: butler-celebrate 1.4s ease-in-out; }
  .butler-face.is-sad { animation: butler-sad 1.4s ease-in-out; }
  .butler-face.is-surprised { animation: butler-surprised 0.9s ease-out; }
  .butler-face.is-confused { animation: butler-confused 1.1s ease-in-out; }
  .butler-face.is-think { animation: butler-think 1.6s ease-in-out; }
  .butler-face.is-listen { animation: butler-listen 1.2s ease-in-out; }
  .butler-face.is-process { animation: butler-process 1.6s ease-in-out; }
  .butler-face.is-announce { animation: butler-announce 0.9s ease-in-out; }
  .butler-face.is-magic { animation: butler-celebrate 1.2s ease-in-out; }
  .butler-face.is-blink { animation: butler-process 0.6s ease-in-out; }
  .butler-face.is-idle { animation: butler-process 1.2s ease-in-out; }
  .butler-face.is-show { animation: butler-show 0.7s ease-out; }
  .butler-face.is-hide { animation: butler-hide 0.7s ease-in; }
  .butler-face.is-gesture-left { animation: butler-gesture-left 0.9s ease-in-out; }
  .butler-face.is-gesture-right { animation: butler-gesture-right 0.9s ease-in-out; }
  .butler-face.is-gesture-up { animation: butler-gesture-up 0.9s ease-in-out; }
  .butler-face.is-gesture-down { animation: butler-gesture-down 0.9s ease-in-out; }
}
@keyframes butler-nod { 0%,100% { transform: translateY(0); } 35% { transform: translateY(4px) scaleY(0.96); } 70% { transform: translateY(-1px); } }
@keyframes butler-shake { 0%,100% { transform: rotate(0); } 20% { transform: rotate(-8deg); } 50% { transform: rotate(8deg); } 80% { transform: rotate(-5deg); } }
@keyframes butler-wave { 0%,100% { transform: rotate(0); } 20% { transform: rotate(-9deg); } 40% { transform: rotate(7deg); } 60% { transform: rotate(-7deg); } 80% { transform: rotate(5deg); } }
@keyframes butler-celebrate { 0%,100% { transform: translateY(0) scale(1); } 25% { transform: translateY(-8px) scale(1.04); } 50% { transform: translateY(0) scale(1); } 75% { transform: translateY(-5px) scale(1.03); } }
@keyframes butler-sad { 0% { transform: translateY(0) rotate(0); } 100% { transform: translateY(4px) rotate(-3deg); filter: saturate(0.7); } }
@keyframes butler-surprised { 0% { transform: scale(1); } 30% { transform: scale(1.12) translateY(-3px); } 100% { transform: scale(1); } }
@keyframes butler-confused { 0%,100% { transform: rotate(0); } 25% { transform: rotate(6deg); } 50% { transform: rotate(-6deg); } 75% { transform: rotate(3deg); } }
@keyframes butler-think { 0%,100% { transform: rotate(0); } 40%,70% { transform: rotate(-7deg); } }
@keyframes butler-listen { 0%,100% { transform: rotate(0); } 50% { transform: rotate(7deg) translateY(-1px); } }
@keyframes butler-process { 0%,100% { transform: scale(1); opacity: 1; } 50% { transform: scale(0.97); opacity: 0.8; } }
@keyframes butler-announce { 0%,100% { transform: translateY(0); } 50% { transform: translateY(-4px) scale(1.03); } }
@keyframes butler-show { 0% { transform: scale(0.4); opacity: 0; } 100% { transform: scale(1); opacity: 1; } }
@keyframes butler-hide { 0% { transform: scale(1); opacity: 1; } 100% { transform: scale(0.4); opacity: 0; } }
@keyframes butler-gesture-left { 0%,100% { transform: translateX(0) rotate(0); } 50% { transform: translateX(-6px) rotate(-6deg); } }
@keyframes butler-gesture-right { 0%,100% { transform: translateX(0) rotate(0); } 50% { transform: translateX(6px) rotate(6deg); } }
@keyframes butler-gesture-up { 0%,100% { transform: translateY(0); } 50% { transform: translateY(-7px) scale(1.03); } }
@keyframes butler-gesture-down { 0%,100% { transform: translateY(0); } 50% { transform: translateY(5px) scaleY(0.95); } }
`;

export interface ButlerDriverOpts {
  store: ButlerStore;
  // Right-click on the character / reply → open the settings menu here.
  onSettingsMenu: (x: number, y: number) => void;
  // The user clicked the sprite (wake / poke) — index decides what to do.
  onCharacterClick: () => void;
}

export type TipBalloonChoice = { id: string; label: string };

export type TipBalloonOpts = {
  prompt: string;
  choices: TipBalloonChoice[];
  onChoice: (choiceId: string, dontShowAgain: boolean) => void;
};

export interface ButlerDriver {
  // MS Agent verbs (drive the sprite; none consult the LLM).
  play(animation?: string): Promise<unknown>;
  speak(text?: string): Promise<unknown>;
  think(text?: string): Promise<unknown>;
  moveTo(x?: number, y?: number, speed?: number): Promise<unknown>;
  gestureAt(x?: number, y?: number): Promise<unknown>;
  stopAgent(): void;
  animations(): string[];
  // Used by the LLM orchestration in index.ts.
  revealAndSpeak(text: string): Promise<void>;
  stopSpeaking(): void;
  clearReply(): void;
  setLoadingMessage(msg: string | null): void;
  setError(msg: string): void;
  /** Clippy-style multi-choice tip balloon in the reply pane. */
  showTipBalloon(opts: TipBalloonOpts): void;
  /** Grow/shrink the utility window while a tip balloon is up. */
  setTipExpanded(expanded: boolean): void;
  // Voice.
  unlockVoice(): void;
  setEngine(id: string): void;
  currentEngineId(): string;
  teardown(): void;
}

interface RenderSegment {
  node: HTMLElement;
  start: number;
  end: number;
  full: string;
  // Mirrors the write-skip a `Text.nodeValue !== next` guard gave — avoids a
  // redundant DOM write on every rAF reveal tick when the visible slice
  // hasn't changed since the last one.
  last: string;
}

export function createButlerDriver(
  charHostEl: Host,
  replyHostEl: Host,
  opts: ButlerDriverOpts,
): ButlerDriver {
  const { store } = opts;
  const face = charHostEl.node();
  const reply = replyHostEl.node();

  face.classList.add("butler-face");
  reply.classList.add("butler-reply");
  reply.classList.add("yore-selectable");
  adoptMicroSheet(face, CHARACTER_CSS);

  const character = document.createElement("div");
  character.classList.add("butler-character");
  const zzz = document.createElement("div");
  zzz.classList.add("butler-zzz");
  zzz.textContent = "zZz";

  face.append(character);
  // Host.canvas() appends the canvas straight onto charHostEl (the same
  // host `face` wraps) — call it between the character/zzz appends so the
  // child order comes out character → mouth → zzz without a redundant
  // re-append.
  const mouth = charHostEl.canvas();
  mouth.addClass("butler-mouth");
  mouth.attr("aria-hidden", "true");
  face.append(zzz);

  const voice = createVoice();
  let mouthRaf = 0;
  let speaking = false;

  // The owning window — reached across the shadow boundary for MoveTo's window
  // glide. `closestWindow()` walks getRootNode()/host/closest for us and hands
  // back the interned `WindowHandle`; `node()` is that handle's `HTMLElement`, which is
  // what agent.ts's moveTo/gestureAt need (they read measure()/style()).
  function getWindow(): HTMLElement | null {
    return elementWindow(face)?.node() ?? null;
  }

  // ── robot mouth (waveform) ──────────────────────────────────────────────
  function mouthTrace(): string {
    const triple = mouth.computedStyle("--c-accent").trim();
    return triple ? `rgb(${triple})` : "rgb(40 70 140)";
  }
  function mouthCutout(): string {
    return mouth.computedStyle("--bg-window").trim() || "#f2f6fa";
  }
  function mouthCtx(): OffscreenCanvasRenderingContext2D | null {
    const box = mouth.fitBackingToClientBox();
    if (!box.width || !box.height) return null;
    return mouth.ctx();
  }
  function drawMouth(data: Uint8Array | number[] | null, trace?: string): void {
    const ctx = mouthCtx();
    if (!ctx) return;
    const W = ctx.canvas.width;
    const H = ctx.canvas.height;
    const dpr = mouth.dpr();
    const cy = H / 2;
    const minHalf = 0.8 * dpr;
    const maxHalf = H / 2;
    const cols = 28;
    const TAU = 0.26;
    const top: number[][] = [];
    const bot: number[][] = [];
    const n = data?.length ?? 0;
    for (let c = 0; c <= cols; c++) {
      const t = c / cols;
      const x = t * W;
      let env = 0;
      if (n) {
        const a = Math.floor(t * (n - 1));
        const b = Math.min(n - 1, Math.floor((t + 1 / cols) * (n - 1)));
        for (let i = a; i <= b; i++) {
          // n > 0 implies data is non-null (n = data?.length ?? 0).
          const d = Math.abs(data![i] - 128) / 128;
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
  function drawMouthIdle(): void {
    drawMouth(null, mouthTrace());
  }
  function cancelMouthLoop(): void {
    if (mouthRaf) {
      cancelAnimationFrame(mouthRaf);
      mouthRaf = 0;
    }
  }

  // ── reply rendering ──────────────────────────────────────────────────────
  function scrollReplyToBottom(): void {
    reply.scrollTop = reply.scrollHeight;
  }
  function clearReply(): void {
    reply.textContent = "";
  }

  const NORMAL_H = 120;
  const TIP_H = 260;
  function setTipExpanded(expanded: boolean): void {
    const win = getWindow();
    if (!win) return;
    // direct native element's style is (prop, value) — not CSSStyleDeclaration.
    win.style.setProperty("height", `${expanded ? TIP_H : NORMAL_H}px`);
  }

  function showTipBalloon(opts: TipBalloonOpts): void {
    stopSpeaking();
    reply.textContent = "";
    const root = document.createElement("div");
    root.classList.add("butler-tip");

    const prompt = document.createElement("div");
    prompt.classList.add("butler-tip-prompt");
    prompt.textContent = opts.prompt;
    root.append(prompt);

    // Built BEFORE the choice list so each button's handler closes over an
    // already-initialized binding — the previous shape declared it after the
    // loop and relied on the handler never running before the declaration
    // was reached.
    const againBox = document.createElement("input");
    againBox.setAttribute("type", "checkbox");

    const list = document.createElement("ul");
    list.classList.add("butler-tip-choices");
    for (const c of opts.choices) {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.setAttribute("type", "button");
      btn.classList.add("butler-tip-choice");
      btn.dataset["choice"] = c.id;
      const bullet = document.createElement("span");
      bullet.classList.add("butler-tip-bullet");
      bullet.setAttribute("aria-hidden", "true");
      const label = document.createElement("span");
      label.textContent = c.label;
      btn.append(bullet);
      btn.append(label);
      (() => {
        const controller = new AbortController();
        btn.addEventListener(
          "click",
          () => {
            opts.onChoice(c.id, againBox.checked);
          },
          { signal: controller.signal },
        );
        return () => controller.abort();
      })();
      li.append(btn);
      list.append(li);
    }
    root.append(list);

    const againLabel = document.createElement("label");
    againLabel.classList.add("butler-tip-again");
    againLabel.append(againBox);
    againLabel.append(document.createTextNode("Don't show me this tip again"));
    root.append(againLabel);

    reply.append(root);
    setTipExpanded(true);
    scrollReplyToBottom();
  }
  function renderSegments(text: string): RenderSegment[] {
    reply.textContent = "";
    const out: RenderSegment[] = [];
    for (const s of splitStageDirections(text)) {
      const seg = s.em ? document.createElement("em") : document.createElement("span");
      seg.textContent = s.text;
      reply.append(seg);
      out.push({ node: seg, start: s.start, end: s.end, full: s.text, last: s.text });
    }
    return out;
  }

  function renderThought(text: string): void {
    stopSpeaking();
    reply.textContent = "";
    const em = document.createElement("em");
    em.classList.add("butler-thought");
    em.textContent = String(text ?? "");
    reply.append(em);
    scrollReplyToBottom();
  }

  function setLoadingMessage(msg: string | null): void {
    if (msg) {
      let node = reply.querySelector(".butler-message.is-loading");
      if (!node) {
        reply.textContent = "";
        node = document.createElement("div");
        node.classList.add("butler-message");
        node.classList.add("is-loading");
        reply.append(node);
      }
      node.textContent = msg;
    } else {
      const old = reply.querySelector(".butler-message.is-loading");
      if (old) old.remove();
    }
    scrollReplyToBottom();
  }
  function setError(msg: string): void {
    reply.textContent = msg;
  }

  function stopSpeaking(): void {
    voice.stop();
    cancelMouthLoop();
    speaking = false;
    store.speaking.set(false);
    store.synth.set(false);
    drawMouthIdle();
  }

  // Render the formatted reply, then reveal it in sync with SAM playback while
  // the mouth draws the waveform (voice off → show it in one shot). Resolves
  // when speaking finishes (end / stop / failure).
  function revealAndSpeak(text: string): Promise<void> {
    return new Promise<void>((resolve) => {
      const segments = renderSegments(text);
      scrollReplyToBottom();

      const revealTo = (end: number) => {
        for (const s of segments) {
          let next: string;
          if (end >= s.end) next = s.full;
          else if (end <= s.start) next = "";
          else next = s.full.slice(0, end - s.start);
          if (s.last !== next) {
            s.node.textContent = next;
            s.last = next;
          }
        }
        scrollReplyToBottom();
      };

      if (!store.voiceOn()) return resolve();

      for (const s of segments) {
        s.node.textContent = "";
        s.last = "";
      }
      stopSpeaking();

      const trace = mouthTrace();
      const tick = () => {
        if (!speaking) return;
        drawMouth(voice.getWaveform() as Uint8Array | number[] | null, trace);
        revealTo(Math.round(voice.progress() * text.length));
        mouthRaf = requestAnimationFrame(tick);
      };

      voice
        .speak(text, {
          onPrepare: () => {
            store.synth.set(true);
          },
          onStart: () => {
            store.synth.set(false);
            speaking = true;
            store.speaking.set(true);
            cancelMouthLoop();
            mouthRaf = requestAnimationFrame(tick);
          },
        })
        .then(() => {
          cancelMouthLoop();
          revealTo(text.length);
          store.synth.set(false);
          speaking = false;
          store.speaking.set(false);
          drawMouthIdle();
          resolve();
        });
    });
  }

  // ── Microsoft Agent character controller ─────────────────────────────────
  const agent = createAgent({
    face,
    getWindow,
    speak: (t: string) => revealAndSpeak(t),
    think: (t: string) => renderThought(t),
    stopSpeak: stopSpeaking,
  });

  // ── wiring ────────────────────────────────────────────────────────────────
  (() => {
    const controller = new AbortController();
    character.addEventListener("click", () => opts.onCharacterClick(), {
      signal: controller.signal,
    });
    return () => controller.abort();
  })();
  const disposeCharFaceContextMenu = onElementDelegated(face, "contextmenu", (_t, e) => {
    e.preventDefault();
    opts.onSettingsMenu(e.x, e.y);
  });
  const disposeReplyContextMenu = onElementDelegated(reply, "contextmenu", (_t, e) => {
    e.preventDefault();
    opts.onSettingsMenu(e.x, e.y);
  });

  // Asleep chrome (dim sprite + zZz) tracks store.asleep. Owned by the view's
  // reactive root (this driver is built inside mountView's setup).
  const disposeAsleep = effect(() => {
    face.classList.toggle("is-asleep", store.asleep.get());
  });

  // Draw the idle mouth once the window has laid out (clientWidth is 0 until).
  requestAnimationFrame(drawMouthIdle);

  return {
    play: (animation) => agent.play(animation),
    speak: (text) => agent.speak(text),
    think: (text) => agent.think(text),
    moveTo: (x, y, speed) => agent.moveTo(x, y, speed),
    gestureAt: (x, y) => agent.gestureAt(x, y),
    stopAgent: () => agent.stop(),
    animations: () => STANDARD_ANIMATIONS.slice(),
    revealAndSpeak,
    stopSpeaking,
    clearReply,
    setLoadingMessage,
    setError,
    showTipBalloon,
    setTipExpanded,
    unlockVoice: () => voice.unlock(),
    setEngine: (id) => voice.setEngine(id),
    currentEngineId: () => voice.currentEngineId(),
    teardown() {
      stopSpeaking();
      disposeAsleep();
      disposeCharFaceContextMenu();
      disposeReplyContextMenu();
      voice.dispose();
    },
  };
}
