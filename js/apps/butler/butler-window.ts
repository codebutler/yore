// butler-window.ts — the DOM-free driver for Butler. The toolkit view
// (view.ts) builds the left/right chrome (status label, input, statusbar) and
// hands this file the two empty host boxes — the 64×64 character face and the
// reply area — via Widget.hostEl. Everything that is genuinely imperative
// (the masked robot sprite, the Bender-style mouth <canvas> that draws the
// live TTS waveform, the thought/asleep chrome, the SAM→WebAudio voice with
// its playback-synced text reveal, and the Microsoft Agent character
// controller from agent.ts) lives here, but reaches the DOM only through
// sdk/platform/dom.ts's `El` handles and sdk/platform/canvas.ts's `CanvasEl`
// — this file names no lib-dom type of its own, and is listed in
// tsconfig.nodom.json next to agent.ts/models.ts (#627 Phase 3). The pure
// agent helpers + STANDARD_ANIMATIONS stay in agent.ts (with agent.test.ts);
// the pure reply/label helpers in butler-model.ts.

import { createVoice } from "../../tts/index.ts";
import { createAgent, STANDARD_ANIMATIONS } from "./agent.ts";
import { splitStageDirections } from "./butler-model.ts";
import { effect } from "../../../sdk/gui/reactive.ts";
import type { ButlerStore } from "./store.ts";
import { createEl, elFromHost, type El } from "../../../sdk/platform/dom.ts";
import { attachCanvas } from "../../../sdk/platform/canvas.ts";

// The character surface CSS the toolkit can't express: the mask sprite, the
// mouth cut-out geometry, the asleep/thought chrome, and the gesture keyframes
// (MS Agent's ~60 Standard Animations map onto this small vocabulary — see
// agent.ts#resolveAnimation). Adopted into the window's shadow root once via
// `El.adopt` (de-duped per root by sdk/platform/dom.ts's `adoptMicroSheet`),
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
  node: El;
  start: number;
  end: number;
  full: string;
  // Mirrors the write-skip a `Text.nodeValue !== next` guard gave — avoids a
  // redundant DOM write on every rAF reveal tick when the visible slice
  // hasn't changed since the last one.
  last: string;
}

export function createButlerDriver(
  charHostEl: unknown,
  replyHostEl: unknown,
  opts: ButlerDriverOpts,
): ButlerDriver {
  const { store } = opts;
  const face = elFromHost(charHostEl);
  const reply = elFromHost(replyHostEl);

  face.addClass("butler-face");
  reply.addClass("butler-reply");
  reply.addClass("yore-selectable");
  face.adopt(CHARACTER_CSS);

  const character = createEl("div");
  character.addClass("butler-character");
  const zzz = createEl("div");
  zzz.addClass("butler-zzz");
  zzz.text("zZz");

  face.append(character);
  // attachCanvas appends the canvas straight onto charHostEl (the same host
  // `face` wraps) — call it between the character/zzz appends so the child
  // order comes out character → mouth → zzz without a redundant re-append.
  const mouth = attachCanvas(charHostEl);
  mouth.addClass("butler-mouth");
  mouth.attr("aria-hidden", "true");
  face.append(zzz);

  const voice = createVoice();
  let mouthRaf = 0;
  let speaking = false;

  // The yore-window element (light DOM) — reached across the shadow boundary for
  // MoveTo's window glide. `closestWindow()` walks getRootNode()/host/closest
  // for us; wrap its (possibly-null) result back into a full `El` since
  // agent.ts's moveTo/gestureAt read the window's measure()/style().
  function getWindow(): El | null {
    const win = face.closestWindow();
    return win ? elFromHost(win) : null;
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
    reply.setScrollTop(reply.scrollHeight());
  }
  function clearReply(): void {
    reply.text("");
  }

  const NORMAL_H = 120;
  const TIP_H = 260;
  function setTipExpanded(expanded: boolean): void {
    const win = getWindow();
    if (!win) return;
    // wrapEl's style is (prop, value) — not CSSStyleDeclaration.
    win.style("height", `${expanded ? TIP_H : NORMAL_H}px`);
  }

  function showTipBalloon(opts: TipBalloonOpts): void {
    stopSpeaking();
    reply.text("");
    const root = createEl("div");
    root.addClass("butler-tip");

    const prompt = createEl("div");
    prompt.addClass("butler-tip-prompt");
    prompt.text(opts.prompt);
    root.append(prompt);

    // Built BEFORE the choice list so each button's handler closes over an
    // already-initialized binding — the previous shape declared it after the
    // loop and relied on the handler never running before the declaration
    // was reached.
    const againBox = createEl("input");
    againBox.attr("type", "checkbox");

    const list = createEl("ul");
    list.addClass("butler-tip-choices");
    for (const c of opts.choices) {
      const li = createEl("li");
      const btn = createEl("button");
      btn.attr("type", "button");
      btn.addClass("butler-tip-choice");
      btn.setData("choice", c.id);
      const bullet = createEl("span");
      bullet.addClass("butler-tip-bullet");
      bullet.attr("aria-hidden", "true");
      const label = createEl("span");
      label.text(c.label);
      btn.append(bullet);
      btn.append(label);
      btn.on("click", () => {
        opts.onChoice(c.id, againBox.getChecked());
      });
      li.append(btn);
      list.append(li);
    }
    root.append(list);

    const againLabel = createEl("label");
    againLabel.addClass("butler-tip-again");
    againLabel.append(againBox);
    againLabel.appendText("Don't show me this tip again");
    root.append(againLabel);

    reply.append(root);
    setTipExpanded(true);
    scrollReplyToBottom();
  }
  function renderSegments(text: string): RenderSegment[] {
    reply.text("");
    const out: RenderSegment[] = [];
    for (const s of splitStageDirections(text)) {
      const seg = s.em ? createEl("em") : createEl("span");
      seg.text(s.text);
      reply.append(seg);
      out.push({ node: seg, start: s.start, end: s.end, full: s.text, last: s.text });
    }
    return out;
  }

  function renderThought(text: string): void {
    stopSpeaking();
    reply.text("");
    const em = createEl("em");
    em.addClass("butler-thought");
    em.text(String(text ?? ""));
    reply.append(em);
    scrollReplyToBottom();
  }

  function setLoadingMessage(msg: string | null): void {
    if (msg) {
      let node = reply.query(".butler-message.is-loading");
      if (!node) {
        reply.text("");
        node = createEl("div");
        node.addClass("butler-message");
        node.addClass("is-loading");
        reply.append(node);
      }
      node.text(msg);
    } else {
      const old = reply.query(".butler-message.is-loading");
      if (old) old.remove();
    }
    scrollReplyToBottom();
  }
  function setError(msg: string): void {
    reply.text(msg);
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
            s.node.text(next);
            s.last = next;
          }
        }
        scrollReplyToBottom();
      };

      if (!store.voiceOn()) return resolve();

      for (const s of segments) {
        s.node.text("");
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
  character.on("click", () => opts.onCharacterClick());
  const disposeCharFaceContextMenu = face.onDelegated("contextmenu", (_t, e) => {
    e.preventDefault();
    opts.onSettingsMenu(e.x, e.y);
  });
  const disposeReplyContextMenu = reply.onDelegated("contextmenu", (_t, e) => {
    e.preventDefault();
    opts.onSettingsMenu(e.x, e.y);
  });

  // Asleep chrome (dim sprite + zZz) tracks store.asleep. Owned by the view's
  // reactive root (this driver is built inside mountView's setup).
  const disposeAsleep = effect(() => {
    face.toggleClass("is-asleep", store.asleep.get());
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
