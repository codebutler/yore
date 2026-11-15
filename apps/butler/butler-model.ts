// butler-model.ts — pure, DOM-free helpers for Butler (bun-testable). The
// animation-name → gesture-category logic + the MS Agent Standard Set live in
// agent.js (with agent.test.js); this file holds the small view-agnostic bits
// the toolkit port needs: the download-size label, the state-line text (spinner
// + "Loading NN%"), and the stage-direction segmentation that the reply reveal
// is built from. Keeping the *…* parse here (as plain ranges, no DOM) lets the
// driver map segments to text nodes while the segmentation stays unit-tested.

// Rough "~size" label for the model picker; switches to GB past 1024 MB so
// multi-GB models don't read as "~2200 MB".
export function formatSize(mb: number | undefined): string {
  if (!mb) return "";
  return mb >= 1024 ? `~${(mb / 1024).toFixed(1)} GB` : `~${String(Math.round(mb))} MB`;
}

// The 10-frame braille spinner shown next to "Thinking" while generateText
// runs silently in the worker.
const SPINNER_FRAMES = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";
export function spinnerFrame(tick: number): string {
  const frame = SPINNER_FRAMES[(tick || 0) % SPINNER_FRAMES.length];
  if (!frame) throw new Error("Spinner frame table is empty");
  return frame;
}

export interface StatusState {
  loading: boolean;
  loadProgress: number | null;
  generating: boolean;
  synth: boolean;
  speaking: boolean;
  ready: boolean;
  thinkingTick: number;
}

// The left-column state label. Mirrors the classic applyBubbleState ladder:
// Loading NN% → ⠋ Thinking → Synthesizing → Speaking → Ready → Asleep.
export function statusLabelText(s: StatusState): string {
  if (s.loading) {
    const pct = typeof s.loadProgress === "number" ? ` ${String(Math.round(s.loadProgress))}%` : "";
    return `Loading${pct}`;
  }
  if (s.generating) return `${spinnerFrame(s.thinkingTick)} Thinking`;
  if (s.synth) return "Synthesizing";
  if (s.speaking) return "Speaking";
  return s.ready ? "Ready" : "Asleep";
}

// One rendered run of the reply. `em` runs are the *stage directions* the small
// models emit; `start`/`end` are the run's character range in the ORIGINAL
// (asterisk-bearing) string, so the playback-synced reveal can unveil by the
// fraction of the whole string heard while keeping the <em> wrappers in place.
export interface ReplySegment {
  text: string;
  em: boolean;
  start: number;
  end: number;
}

// Split a reply into plain + emphasized (*…*) segments. Paired single-line
// *…* runs become <em>; orphan *s, empty **, and multi-line pairs stay literal
// text (never mangled). Pure — the driver turns each segment into a text node.
export function splitStageDirections(text: string): ReplySegment[] {
  const segments: ReplySegment[] = [];
  let last = 0;
  for (const m of text.matchAll(/\*([^*\n]+)\*/g)) {
    const start = m.index;
    if (start > last) {
      segments.push({ text: text.slice(last, start), em: false, start: last, end: start });
    }
    const [full, emphasized] = m;
    if (!full || !emphasized) continue;
    segments.push({ text: emphasized, em: true, start: start + 1, end: start + full.length - 1 });
    last = start + full.length;
  }
  if (last < text.length) {
    segments.push({ text: text.slice(last), em: false, start: last, end: text.length });
  }
  return segments;
}
