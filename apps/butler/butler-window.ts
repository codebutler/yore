// butler-window.ts — Butler's voice/reply driver. The assistant character is a
// first-class retained widget and the reply pane is a retained subtree. The
// pure agent helpers + STANDARD_ANIMATIONS stay in agent.ts; reply/label
// helpers stay in butler-model.ts.

import { createVoice } from "../../sdk/system/speech.ts";
import { nextFrame } from "../../sdk/gui/environment.ts";
import { createAgent, STANDARD_ANIMATIONS } from "./agent.ts";
import { splitStageDirections } from "./butler-model.ts";
import { effect } from "../../sdk/std/signal.ts";
import {
  accentColor as accent,
  AssistantCharacter,
  Box,
  Button,
  Checkbox,
  foregroundColor as fg,
  transparentColor as transparent,
  type Widget,
  Style,
  Text,
} from "../../sdk/gui/toolkit.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import type { ButlerStore } from "./store.ts";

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
  node: Text;
  start: number;
  end: number;
  full: string;
  // Mirrors the write-skip a `Text.nodeValue !== next` guard gave — avoids a
  // redundant retained content patch on every rAF reveal tick when the visible
  // slice hasn't changed since the last one.
  last: string;
}

export function createButlerDriver(
  character: AssistantCharacter,
  replyHost: Box,
  window: Window,
  opts: ButlerDriverOpts,
): ButlerDriver {
  const { store } = opts;

  const voice = createVoice();
  // The utterance now being revealed hears its voice start (revealAndSpeak).
  let onUtteranceStart: (() => void) | null = null;
  voice.onPrepare(() => {
    store.synth.set(true);
  });
  voice.onStart(() => onUtteranceStart?.());
  let cancelMouth: (() => void) | null = null;
  let speaking = false;
  let speechGeneration = 0;
  let replyWidgets: Widget[] = [];
  let loadingMessage: Box | null = null;

  // ── robot mouth (waveform) ──────────────────────────────────────────────
  function drawMouthIdle(): void {
    character.waveform(null);
  }
  function cancelMouthLoop(): void {
    cancelMouth?.();
    cancelMouth = null;
  }

  // ── reply rendering ──────────────────────────────────────────────────────
  function scrollReplyToBottom(): void {
    replyHost.scrollToEnd();
  }
  function replaceReply(...widgets: Widget[]): void {
    for (const widget of replyWidgets) widget.dispose();
    replyWidgets = widgets;
    loadingMessage = null;
    replyHost.replaceChildren(widgets);
  }
  function clearReply(): void {
    replaceReply();
  }

  const NORMAL_H = 120;
  const TIP_H = 260;
  function setTipExpanded(expanded: boolean): void {
    window.setHeight(expanded ? TIP_H : NORMAL_H);
  }

  function showTipBalloon(opts: TipBalloonOpts): void {
    stopSpeaking();
    const root = new Box().flexCol().gap(8).size(13).lineHeight(1.35);
    root.child(new Text(opts.prompt).style("inline").foreground(fg(0.9)));

    // Built BEFORE the choice list so each button's handler closes over an
    // already-initialized binding — the previous shape declared it after the
    // loop and relied on the handler never running before the declaration
    // was reached.
    const againBox = new Checkbox("Don't show me this tip again")
      .inlineFlex()
      .items("center")
      .mT(2)
      .size(12)
      .foreground(fg(0.7))
      .noSelect();

    const list = new Box().flexCol().gap(4).m(0).p(0);
    for (const c of opts.choices) {
      const bullet = new Box()
        .w(8)
        .h(8)
        .rounded(999)
        .flexNone()
        .background(accent())
        .shadow(fg(0.25), 0, 0, 0, 1, true);
      list.child(
        new Button()
          .inlineFlex()
          .items("center")
          .gap(8)
          .foreground(accent())
          .underline()
          .cursor("pointer")
          .background(transparent())
          .noBorder()
          .p(0)
          .align("left")
          .hover(new Style().foreground(accent(0.85)))
          .children([bullet, new Text(c.label).style("inline")])
          .onClick(() => {
            opts.onChoice(c.id, againBox.isChecked());
          }),
      );
    }
    root.children([list, againBox]);
    replaceReply(root);
    setTipExpanded(true);
    scrollReplyToBottom();
  }
  function renderSegments(text: string): RenderSegment[] {
    const out: RenderSegment[] = [];
    for (const s of splitStageDirections(text)) {
      const seg = new Text(s.text).style("inline");
      if (s.em) seg.italic().foreground(fg(0.65));
      out.push({ node: seg, start: s.start, end: s.end, full: s.text, last: s.text });
    }
    replaceReply(...out.map((segment) => segment.node));
    return out;
  }

  function renderThought(text: string): void {
    stopSpeaking();
    replaceReply(new Box().italic().foreground(fg(0.6)).text(text));
    scrollReplyToBottom();
  }

  function setLoadingMessage(msg: string | null): void {
    if (msg) {
      if (loadingMessage) {
        loadingMessage.text(msg);
      } else {
        const node = new Box()
          .padY(4)
          .padX(8)
          .rounded(4)
          .background(fg(0.06))
          .foreground(fg(0.8))
          .italic()
          .text(msg);
        replaceReply(node);
        loadingMessage = node;
      }
    } else if (loadingMessage) {
      clearReply();
    }
    scrollReplyToBottom();
  }
  function setError(msg: string): void {
    replaceReply(new Text(msg).style("inline"));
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
    const generation = ++speechGeneration;
    return new Promise<void>((resolve, reject) => {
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

      if (!store.voiceOn()) {
        resolve();
        return;
      }

      // Re-assert the speech graph. Enter-to-send unlocks in the same turn
      // as the key (onSendClicked); a poke unlocks in onCharacterClick.
      // This call is after TTS render, so it only helps a context that is
      // already allowed to run.
      voice.unlock();

      for (const s of segments) {
        s.node.text("");
        s.last = "";
      }
      stopSpeaking();

      const tick = () => {
        if (!speaking) return;
        const wave = voice.waveform();
        character.waveform(wave.length ? wave : null);
        revealTo(Math.round(voice.progress() * text.length));
        cancelMouth = nextFrame(character, tick);
      };

      onUtteranceStart = () => {
        store.synth.set(false);
        speaking = true;
        store.speaking.set(true);
        cancelMouthLoop();
        cancelMouth = nextFrame(character, tick);
      };
      voice
        .speak(text)
        .catch((error: unknown) => {
          console.error("[butler] speech failed", error);
        })
        .then(() => {
          if (generation !== speechGeneration) {
            resolve();
            return;
          }
          cancelMouthLoop();
          revealTo(text.length);
          store.synth.set(false);
          speaking = false;
          store.speaking.set(false);
          drawMouthIdle();
          resolve();
        })
        .catch(reject);
    });
  }

  // ── Microsoft Agent character controller ─────────────────────────────────
  const agent = createAgent({
    setGesture: (gesture) => character.gesture(gesture),
    windowRect: () => window.rect(),
    moveWindow: (left, top, durationMs) => window.moveTo(left, top, durationMs),
    speak: (t: string) => revealAndSpeak(t),
    think: (t: string) => {
      renderThought(t);
    },
    stopSpeak: stopSpeaking,
  });

  // ── wiring ────────────────────────────────────────────────────────────────
  character.onClick(() => {
    opts.onCharacterClick();
  });
  character.onRightClick((event) => {
    opts.onSettingsMenu(event.x, event.y);
  });
  replyHost.onRightClick((event) => {
    opts.onSettingsMenu(event.x, event.y);
  });

  // Asleep window (dim sprite + zZz) tracks store.asleep. Owned by the view's
  // reactive root (this driver is built inside mountView's setup).
  const disposeAsleep = effect(() => {
    const asleep = store.asleep.get();
    character.asleep(asleep);
  });

  return {
    play: (animation) => agent.play(animation),
    speak: (text) => agent.speak(text),
    think: (text) => agent.think(text),
    moveTo: (x, y, speed) => agent.moveTo(x, y, speed),
    gestureAt: (x, y) => agent.gestureAt(x, y),
    stopAgent: () => {
      agent.stop();
    },
    animations: () => STANDARD_ANIMATIONS.slice(),
    revealAndSpeak,
    stopSpeaking,
    clearReply,
    setLoadingMessage,
    setError,
    showTipBalloon,
    setTipExpanded,
    unlockVoice: () => {
      voice.unlock();
    },
    setEngine: (id) => void (voice.voice = id),
    currentEngineId: () => voice.voice,
    teardown() {
      stopSpeaking();
      disposeAsleep();
      speechGeneration++;
      voice.dispose();
    },
  };
}
