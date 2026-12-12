// Bridges Canvas IME/text input (`CanvasTextInput`) to Gecko's inline `OP_IME`
// lifecycle (`start` -> `update` -> `commit` / `cancel`) while deduplicating
// ordinary physical keystrokes that already crossed `onKeyStroke` (`OP_KEY`).
import type { CanvasTextInput } from "../../../platform/renderer/types.ts";
import type {
  GeckoImeCaretRect,
  GeckoImeClause,
  GeckoImeEditable,
  GeckoImeState,
  GeckoImeUpdateOptions,
} from "./protocol.ts";

export interface GeckoKeySample {
  readonly kind: "down" | "up";
  readonly key: string;
  readonly keyCode: number;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
  readonly composing?: boolean;
}

/** Full inline IME composition lifecycle sink targeting the Gecko worker. */
export interface GeckoImeSink {
  start(): void;
  update(text: string, options?: GeckoImeUpdateOptions): void;
  commit(text: string): void;
  commitAsIs?(): void;
  cancel(): void;
}

export interface GeckoImeBridge {
  /** Observe a physical keystroke on the canvas. */
  noteKey(sample: GeckoKeySample): void;
  /** Handle a CanvasTextInput sample (preedit, commit, cancel). */
  onTextInput(input: CanvasTextInput): void;
  /** Reset composition state when focus leaves the canvas. */
  onBlur(): void;
  /** Reconcile host state when Gecko requests commit/cancel via `onImeState`. */
  handleEngineRequest(request: "commit" | "cancel"): void;
  /** Whether an IME composition is currently active. */
  isComposing(): boolean;
}

/** Whether a physical key sample is an IME placeholder that should not reach Gecko. */
export function isImeProcessKey(key: string, keyCode: number): boolean {
  return key === "Process" || keyCode === 229;
}

/** Translate a Canvas preedit sample (`text`, UTF-16 `start`, UTF-16 `length`)
 *  into `firefox-wasm` `GeckoImeUpdateOptions` (clauses + caret offset). */
export function buildGeckoImeUpdateOptions(
  text: string,
  rawStart: number,
  rawLength: number,
): GeckoImeUpdateOptions {
  const textLen = text.length;
  const start = Number.isFinite(rawStart)
    ? Math.max(0, Math.min(textLen, Math.trunc(rawStart)))
    : textLen;
  const length = Number.isFinite(rawLength)
    ? Math.max(0, Math.min(textLen - start, Math.trunc(rawLength)))
    : 0;
  const clauses: GeckoImeClause[] = [];
  if (textLen > 0) {
    if (length > 0) {
      const end = start + length;
      if (start > 0) clauses.push({ start: 0, end: start, type: "converted" });
      clauses.push({ start, end, type: "selected-raw" });
      if (end < textLen) clauses.push({ start: end, end: textLen, type: "raw" });
      return { clauses, caret: end };
    }
    clauses.push({ start: 0, end: textLen, type: "raw" });
  }
  return { clauses, caret: start };
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Normalize an `onImeState` payload from Gecko (accepting both the canonical
 *  `firefox-wasm#33` `GeckoImeState` shape and flat `caretValid`/`caretX`...
 *  snapshots) into a validated `GeckoImeState`. */
export function normalizeGeckoImeState(raw: unknown): GeckoImeState | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  const editable = Boolean(rec.editable);
  const editableKind: GeckoImeEditable =
    rec.editableKind === "password" || rec.editableKind === "text" || rec.editableKind === "none"
      ? rec.editableKind
      : editable
        ? "text"
        : "none";
  const composing = Boolean(rec.composing);

  let rect: GeckoImeCaretRect | null = null;
  if (rec.rect && typeof rec.rect === "object") {
    const r = rec.rect as Record<string, unknown>;
    const x = finiteNumber(r.x);
    const y = finiteNumber(r.y);
    const width = finiteNumber(r.width);
    const height = finiteNumber(r.height);
    if (x !== null && y !== null && width !== null && height !== null) {
      rect = { x, y, width: Math.max(0, width), height: Math.max(0, height) };
    }
  } else if (rec.caretValid) {
    const x = finiteNumber(rec.caretX);
    const y = finiteNumber(rec.caretY);
    const width = finiteNumber(rec.caretW);
    const height = finiteNumber(rec.caretH);
    if (x !== null && y !== null && width !== null && height !== null) {
      rect = { x, y, width: Math.max(0, width), height: Math.max(0, height) };
    }
  }

  const request = rec.request === "commit" || rec.request === "cancel" ? rec.request : undefined;

  return {
    editable,
    editableKind,
    composing,
    rect,
    ...(request ? { request } : {}),
  };
}

export function createGeckoImeBridge(
  sinkOrOnCommit: GeckoImeSink | ((text: string) => void),
): GeckoImeBridge {
  const sink: GeckoImeSink =
    typeof sinkOrOnCommit === "function"
      ? {
          start() {},
          update() {},
          commit: sinkOrOnCommit,
          cancel() {},
        }
      : sinkOrOnCommit;

  let composing = false;
  let lastPhysicalText: string | null = null;

  return {
    noteKey(sample) {
      if (sample.kind !== "down") return;
      if (
        composing ||
        sample.composing ||
        isImeProcessKey(sample.key, sample.keyCode) ||
        sample.key === "Dead"
      ) {
        lastPhysicalText = null;
        return;
      }
      if (!sample.ctrl && !sample.alt && !sample.meta && Array.from(sample.key).length === 1) {
        lastPhysicalText = sample.key;
      } else {
        lastPhysicalText = null;
      }
    },
    onTextInput(input) {
      if (input.type === "preedit") {
        lastPhysicalText = null;
        if (input.text.length === 0) {
          if (composing) {
            composing = false;
            sink.cancel();
          }
          return;
        }
        if (!composing) {
          composing = true;
          sink.start();
        }
        sink.update(input.text, buildGeckoImeUpdateOptions(input.text, input.start, input.length));
        return;
      }
      if (input.type === "cancel-composition") {
        lastPhysicalText = null;
        if (composing) {
          composing = false;
          sink.cancel();
        }
        return;
      }
      const committed = input.text;
      if (!committed) {
        lastPhysicalText = null;
        if (composing) {
          composing = false;
          sink.cancel();
        }
        return;
      }
      // On Skia/SDL hosts, ordinary ASCII typing emits both onKeyStroke("a")
      // and onTextInput({ type: "text", text: "a" }). Deduplicate that pair so
      // Gecko never inserts the character twice.
      if (!composing && lastPhysicalText !== null && committed === lastPhysicalText) {
        lastPhysicalText = null;
        return;
      }
      composing = false;
      lastPhysicalText = null;
      sink.commit(committed);
    },
    onBlur() {
      lastPhysicalText = null;
      if (composing) {
        composing = false;
        sink.cancel();
      }
    },
    handleEngineRequest(_request) {
      // Gecko's EmbedTextEventDispatcherListener already committed or cancelled
      // its internal composition before emitting `request`; clear host tracking
      // so the next preedit begins a fresh composition with `imeStart()`.
      composing = false;
      lastPhysicalText = null;
    },
    isComposing() {
      return composing;
    },
  };
}
