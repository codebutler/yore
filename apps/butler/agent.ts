import type { AssistantGesture } from "../../sdk/gui/pictures.ts";
import { propertyAt } from "../../sdk/std/record.ts";
// Microsoft Agent-compatible character controller for Butler.
//
// This recreates the scripting surface of the classic Microsoft Agent
// Character object (the technology behind Clippy, Merlin, Genie, Peedy,
// Bonzi, et al.) on top of Butler's robot sprite. The host application —
// or a Wren script, or Butler's own LLM via tell_app — drives the
// character with the same verbs MS Agent exposed:
//
//   Play(animation)   — play a named animation from the Standard Set
//   Speak(text)       — speak text (TTS + lip-sync, via Butler's voice)
//   Think(text)       — show text in a thought balloon (no audio)
//   MoveTo(x, y, spd) — glide the character to a screen location
//   GestureAt(x, y)   — point toward a screen location
//   Show() / Hide()   — appear / depart  (handled by the app shell)
//   Stop()            — cancel queued + in-flight requests
//
// Note on Think: the real MS Agent drew a cartoon thought balloon. In
// Butler's small PlainTalk-style window that reads as out of place, so
// Think instead writes a silent (no-audio) line into the reply area — the
// same surface Speak uses. The distinction MS Agent cared about (Speak =
// text + voice, Think = text only) is preserved; the balloon chrome isn't.
//
// MS Agent processed all animation requests ASYNCHRONOUSLY through a
// per-character queue (see "Animating a Character" on Microsoft Learn:
// https://learn.microsoft.com/en-us/windows/win32/lwef/animating-a-character
// and "Agent States":
// https://learn.microsoft.com/en-us/windows/win32/lwef/agent-states ).
// We mirror that: every verb enqueues onto a single promise chain and
// resolves when its turn finishes, so a script can fire several in a row
// and have them play in order. Stop() empties the queue.
//
// Butler's robot is a single silhouette (no per-frame sprite sheet), so
// each of MS Agent's ~60 Standard Animations is mapped to one of a small
// set of CSS gesture categories applied to the sprite (resolveAnimation).
// The full set of names is still accepted verbatim, so scripts written
// against the real MS Agent vocabulary ("Greet", "Congratulate",
// "GestureLeft", …) just work.
//
// This whole module is value-driven and DOM-free, so the helpers and controller
// import cleanly under `bun test` — see agent.test.ts.

// The Microsoft Agent Standard Animation Set. A character that conforms
// to this set could be selected as the default character. Reproduced from
// the "Agent States" reference (Standard Animation Set table).
export const STANDARD_ANIMATIONS = [
  "Acknowledge",
  "Alert",
  "Announce",
  "Blink",
  "Confused",
  "Congratulate",
  "Decline",
  "DoMagic1",
  "DoMagic2",
  "DontRecognize",
  "Explain",
  "GestureDown",
  "GestureLeft",
  "GestureRight",
  "GestureUp",
  "GetAttention",
  "GetAttentionContinued",
  "GetAttentionReturn",
  "Greet",
  "Hearing1",
  "Hearing2",
  "Hide",
  "Idle1_1",
  "Idle1_2",
  "Idle2_1",
  "Idle2_2",
  "Idle3_1",
  "Idle3_2",
  "LookDown",
  "LookLeft",
  "LookRight",
  "LookUp",
  "MoveDown",
  "MoveLeft",
  "MoveRight",
  "MoveUp",
  "Pleased",
  "Process",
  "Processing",
  "Read",
  "ReadContinued",
  "ReadReturn",
  "Reading",
  "RestPose",
  "Sad",
  "Search",
  "Searching",
  "Show",
  "StartListening",
  "StopListening",
  "Suggest",
  "Surprised",
  "Think",
  "Uncertain",
  "Wave",
  "Write",
  "WriteContinued",
  "WriteReturn",
  "Writing",
];

// Gesture categories — the visual vocabulary the robot silhouette can
// actually perform. Durations bound the controller queue; the toolkit owns the poses.
export const GESTURES: Record<AssistantGesture, number> = {
  idle: 1200,
  blink: 600,
  nod: 700,
  shake: 700,
  wave: 1200,
  celebrate: 1400,
  sad: 1400,
  surprised: 900,
  confused: 1100,
  think: 1600,
  listen: 1200,
  process: 1600,
  announce: 900,
  magic: 1200,
  "gesture-left": 900,
  "gesture-right": 900,
  "gesture-up": 900,
  "gesture-down": 900,
  show: 700,
  hide: 700,
};

// Map every Standard Animation name → a gesture category. Names not in the
// standard set still resolve if they contain a direction or a known word;
// otherwise resolveAnimation() returns null and the caller can decide.
const ANIMATION_MAP: Record<string, AssistantGesture> = {
  acknowledge: "nod",
  pleased: "nod",
  alert: "surprised",
  getattention: "surprised",
  getattentioncontinued: "surprised",
  getattentionreturn: "idle",
  surprised: "surprised",
  announce: "announce",
  suggest: "announce",
  explain: "announce",
  blink: "blink",
  idle1_1: "blink",
  idle1_2: "blink",
  idle2_1: "idle",
  idle2_2: "idle",
  idle3_1: "idle",
  idle3_2: "idle",
  restpose: "idle",
  stoplistening: "idle",
  readreturn: "idle",
  writereturn: "idle",
  confused: "confused",
  uncertain: "confused",
  congratulate: "celebrate",
  decline: "shake",
  dontrecognize: "shake",
  domagic1: "magic",
  domagic2: "magic",
  gesturedown: "gesture-down",
  gestureleft: "gesture-left",
  gestureright: "gesture-right",
  gestureup: "gesture-up",
  lookdown: "gesture-down",
  lookleft: "gesture-left",
  lookright: "gesture-right",
  lookup: "gesture-up",
  movedown: "gesture-down",
  moveleft: "gesture-left",
  moveright: "gesture-right",
  moveup: "gesture-up",
  greet: "wave",
  wave: "wave",
  hearing1: "listen",
  hearing2: "listen",
  startlistening: "listen",
  hide: "hide",
  show: "show",
  process: "process",
  processing: "process",
  read: "process",
  readcontinued: "process",
  reading: "process",
  search: "process",
  searching: "process",
  write: "process",
  writecontinued: "process",
  writing: "process",
  sad: "sad",
  think: "think",
};

/**
 * Resolve an MS Agent animation name to a gesture category. Case- and
 * whitespace-insensitive. Returns the category string, or null if the
 * name maps to nothing we can render. Pure.
 * @param {string} name
 * @returns {string|null}
 */
export function resolveAnimation(name?: unknown): AssistantGesture | null {
  if (typeof name !== "string") return null;
  const key = name.trim().toLowerCase();
  if (!key) return null;
  const animation = propertyAt(ANIMATION_MAP, key);
  if (animation) return animation;
  // Fall back to a trailing/embedded direction word for non-standard names
  // ("PointLeft", "glance_up", …).
  if (/left/.test(key)) return "gesture-left";
  if (/right/.test(key)) return "gesture-right";
  if (/up/.test(key)) return "gesture-up";
  if (/down/.test(key)) return "gesture-down";
  return null;
}

/**
 * Pick a gesture direction from the character's centre toward a target
 * point — used by GestureAt and to choose a Moving animation. Returns one
 * of "gesture-left" | "gesture-right" | "gesture-up" | "gesture-down".
 * Pure.
 */
export function directionFromTo(cx: number, cy: number, x: number, y: number) {
  const dx = x - cx;
  const dy = y - cy;
  if (Math.abs(dx) >= Math.abs(dy)) return dx < 0 ? "gesture-left" : "gesture-right";
  return dy < 0 ? "gesture-up" : "gesture-down";
}

/**
 * Normalise an MS Agent MoveTo speed into a millisecond glide duration.
 * The classic default is 1000; 0 (or anything non-positive) means jump
 * instantly. Pure.
 */
export function durationForSpeed(speed?: unknown) {
  if (speed == null) return 1000;
  const n = Number(speed);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n;
}

/**
 * Build the value-driven character controller. Rendering and window mechanics
 * are injected as typed commands so this queue owns no native node or event.
 */
export function createAgent(deps: {
  setGesture: (gesture: AssistantGesture | null) => void;
  windowRect: () => { left: number; top: number; width: number; height: number } | null;
  moveWindow: (left: number, top: number, durationMs: number) => Promise<void>;
  speak: (text: string) => Promise<unknown>; // Butler's revealAndSpeak
  think: (text: string) => void; // render a silent line into the reply
  stopSpeak: () => void;
}) {
  const { setGesture, windowRect, moveWindow, speak, think: renderThought, stopSpeak } = deps;

  let chain: Promise<unknown> = Promise.resolve();
  // Cleanup for the currently-playing gesture (class removal + timer), so
  // Stop() can cut it short.
  let cancelCurrent: (() => void) | null = null;

  // Enqueue work onto the single request queue. Each returns a promise that
  // resolves when its turn completes (MS Agent's async request model).
  function enqueue(fn: () => Promise<unknown>) {
    const run = chain.then(() => fn());
    chain = run.catch(() => {});
    return run;
  }

  // Apply one semantic gesture for its declared cycle. The renderer decides
  // how that state is painted (including reduced-motion behavior).
  function playGesture(category: AssistantGesture) {
    return new Promise<void>((resolve) => {
      const dur = GESTURES[category];
      let done = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const finish = () => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        setGesture(null);
        cancelCurrent = null;
        resolve();
      };
      setGesture(null);
      setGesture(category);
      timer = setTimeout(finish, dur + 50);
      cancelCurrent = finish;
    });
  }

  // ── Public verbs ──────────────────────────────────────────────────────

  function play(animation?: string) {
    const category = resolveAnimation(animation) ?? "idle";
    return enqueue(() => playGesture(category));
  }

  // Think — render a silent line of text into the reply area, paired with a
  // brief "Think" pose. No audio (that's what Speak is for).
  function think(text: unknown) {
    // MS Agent accepts foreign values; keep native coercion and thrown identity.
    // oxlint-disable-next-line typescript/no-base-to-string
    const msg = String(text ?? "");
    return enqueue(() => {
      renderThought(msg);
      playGesture("think").catch((error: unknown) => {
        console.error("[butler] gesture failed:", error);
      });
      return Promise.resolve();
    });
  }

  function speakText(text: unknown) {
    // MS Agent accepts foreign values; keep native coercion and thrown identity.
    // oxlint-disable-next-line typescript/no-base-to-string
    const msg = String(text ?? "");
    if (!msg.trim()) return enqueue(() => Promise.resolve());
    // Play a small "announce" gesture as speech begins, then let Butler's
    // voice pipeline (TTS + mouth waveform) carry the utterance.
    return enqueue(async () => {
      playGesture("announce").catch((error: unknown) => {
        console.error("[butler] gesture failed:", error);
      });
      await speak(msg);
    });
  }

  function moveTo(x?: number, y?: number, speed?: number | null) {
    const rect = windowRect();
    if (!rect) return enqueue(() => Promise.resolve());
    const dur = durationForSpeed(speed);
    return enqueue(async () => {
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      playGesture(directionFromTo(cx, cy, Number(x), Number(y))).catch((error: unknown) => {
        console.error("[butler] gesture failed:", error);
      });
      await moveWindow(Math.round(Number(x)), Math.round(Number(y)), dur);
    });
  }

  function gestureAt(x?: number, y?: number) {
    const rect = windowRect();
    if (!rect) return play("Gesture");
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    return enqueue(() => playGesture(directionFromTo(cx, cy, Number(x), Number(y))));
  }

  // Empty the queue, cancel any in-flight gesture, drop the balloon, and
  // stop speech — MS Agent's Stop / StopAll.
  function stop() {
    chain = Promise.resolve();
    if (cancelCurrent) cancelCurrent();
    stopSpeak();
  }

  return { play, speak: speakText, think, moveTo, gestureAt, stop };
}
