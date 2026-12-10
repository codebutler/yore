// Bridges Canvas IME/text input (`CanvasTextInput`) to Gecko's worker input
// channel without double-inserting ordinary physical keystrokes that already
// crossed `onKeyStroke`.
import type { CanvasTextInput } from "../../../platform/renderer/types.ts";

export interface GeckoKeySample {
  readonly kind: "down" | "up";
  readonly key: string;
  readonly keyCode: number;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
}

export interface GeckoImeBridge {
  /** Observe a physical keystroke on the canvas. */
  noteKey(sample: GeckoKeySample): void;
  /** Handle a CanvasTextInput sample (preedit, commit, cancel). */
  onTextInput(input: CanvasTextInput): void;
  /** Reset composition state when focus leaves the canvas. */
  onBlur(): void;
  /** Whether an IME composition is currently active. */
  isComposing(): boolean;
}

/** Whether a physical key sample is an IME placeholder that should not reach Gecko. */
export function isImeProcessKey(key: string, keyCode: number): boolean {
  return key === "Process" || keyCode === 229;
}

export function createGeckoImeBridge(onCommit: (text: string) => void): GeckoImeBridge {
  let composing = false;
  let lastPhysicalText: string | null = null;

  return {
    noteKey(sample) {
      if (sample.kind !== "down") return;
      if (isImeProcessKey(sample.key, sample.keyCode) || sample.key === "Dead") {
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
        composing = input.text.length > 0;
        lastPhysicalText = null;
        return;
      }
      if (input.type === "cancel-composition") {
        composing = false;
        lastPhysicalText = null;
        return;
      }
      const committed = input.text;
      if (!committed) {
        composing = false;
        lastPhysicalText = null;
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
      onCommit(committed);
    },
    onBlur() {
      composing = false;
      lastPhysicalText = null;
    },
    isComposing() {
      return composing;
    },
  };
}
