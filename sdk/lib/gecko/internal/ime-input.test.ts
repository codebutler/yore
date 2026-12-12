import { describe, expect, test } from "bun:test";
import {
  buildGeckoImeUpdateOptions,
  createGeckoImeBridge,
  isImeProcessKey,
  normalizeGeckoImeState,
} from "./ime-input.ts";
import type { GeckoImeUpdateOptions } from "./protocol.ts";

describe("Gecko IME text-input bridge", () => {
  test("drives full OP_IME lifecycle with CJK preedit, clauses, and caret while deduplicating ASCII keys", () => {
    const events: unknown[] = [];
    const ime = createGeckoImeBridge({
      start: () => events.push(["start"]),
      update: (text: string, options?: GeckoImeUpdateOptions) =>
        events.push(["update", text, options]),
      commit: (text: string) => events.push(["commit", text]),
      cancel: () => events.push(["cancel"]),
    });

    // Ordinary ASCII keydown followed by Skia/SDL text event -> deduplicated.
    ime.noteKey({ kind: "down", key: "a", keyCode: 65, ctrl: false, alt: false, meta: false });
    ime.onTextInput({ type: "text", text: "a" });
    expect(events).toEqual([]);

    // IME composition lifecycle -> start once, update with clauses/caret, then commit once.
    ime.noteKey({
      kind: "down",
      key: "Process",
      keyCode: 229,
      ctrl: false,
      alt: false,
      meta: false,
    });
    ime.onTextInput({ type: "preedit", text: "にほんご", start: 4, length: 0 });
    expect(ime.isComposing()).toBe(true);
    ime.onTextInput({ type: "preedit", text: "日本語", start: 0, length: 2 });
    expect(ime.isComposing()).toBe(true);
    // Physical key arriving while composing must not deduplicate a 1-char commit.
    ime.noteKey({
      kind: "down",
      key: "Enter",
      keyCode: 13,
      ctrl: false,
      alt: false,
      meta: false,
      composing: true,
    });
    ime.onTextInput({ type: "text", text: "日本語" });
    expect(ime.isComposing()).toBe(false);

    expect(events).toEqual([
      ["start"],
      ["update", "にほんご", { clauses: [{ start: 0, end: 4, type: "raw" }], caret: 4 }],
      [
        "update",
        "日本語",
        {
          clauses: [
            { start: 0, end: 2, type: "selected-raw" },
            { start: 2, end: 3, type: "raw" },
          ],
          caret: 2,
        },
      ],
      ["commit", "日本語"],
    ]);
  });

  test("handles cancel-composition, empty preedit cancellation, blur, and engine requests cleanly", () => {
    const events: unknown[] = [];
    const ime = createGeckoImeBridge({
      start: () => events.push(["start"]),
      update: (text: string, options?: GeckoImeUpdateOptions) =>
        events.push(["update", text, options]),
      commit: (text: string) => events.push(["commit", text]),
      cancel: () => events.push(["cancel"]),
    });

    // Dead-key accented character without preedit -> direct commit.
    ime.noteKey({ kind: "down", key: "Dead", keyCode: 229, ctrl: false, alt: false, meta: false });
    ime.onTextInput({ type: "text", text: "é" });

    // Cancel via explicit cancel-composition.
    ime.onTextInput({ type: "preedit", text: "kanji", start: 5, length: 0 });
    expect(ime.isComposing()).toBe(true);
    ime.onTextInput({ type: "cancel-composition" });
    expect(ime.isComposing()).toBe(false);
    // Redundant cancel while not composing does not emit a second cancel.
    ime.onTextInput({ type: "cancel-composition" });

    // Cancel via empty preedit (Browser Skia / SDL3 preedit clear) followed by commit.
    ime.onTextInput({ type: "preedit", text: "か", start: 1, length: 0 });
    ime.onTextInput({ type: "preedit", text: "", start: 0, length: 0 });
    expect(ime.isComposing()).toBe(false);
    ime.onTextInput({ type: "text", text: "火" });

    // Blur while composing cancels active composition.
    ime.onTextInput({ type: "preedit", text: "temp", start: 4, length: 0 });
    ime.onBlur();
    expect(ime.isComposing()).toBe(false);

    // Engine-initiated commit/cancel request clears composing so next preedit starts fresh.
    ime.onTextInput({ type: "preedit", text: "あ", start: 1, length: 0 });
    expect(ime.isComposing()).toBe(true);
    ime.handleEngineRequest("commit");
    expect(ime.isComposing()).toBe(false);
    ime.onTextInput({ type: "preedit", text: "い", start: 1, length: 0 });

    expect(events).toEqual([
      ["commit", "é"],
      ["start"],
      ["update", "kanji", { clauses: [{ start: 0, end: 5, type: "raw" }], caret: 5 }],
      ["cancel"],
      ["start"],
      ["update", "か", { clauses: [{ start: 0, end: 1, type: "raw" }], caret: 1 }],
      ["cancel"],
      ["commit", "火"],
      ["start"],
      ["update", "temp", { clauses: [{ start: 0, end: 4, type: "raw" }], caret: 4 }],
      ["cancel"],
      ["start"],
      ["update", "あ", { clauses: [{ start: 0, end: 1, type: "raw" }], caret: 1 }],
      ["start"],
      ["update", "い", { clauses: [{ start: 0, end: 1, type: "raw" }], caret: 1 }],
    ]);
  });

  test("preserves legacy single-callback signature for commit-only callers", () => {
    const committed: string[] = [];
    const ime = createGeckoImeBridge((text) => committed.push(text));

    ime.noteKey({ kind: "down", key: "a", keyCode: 65, ctrl: false, alt: false, meta: false });
    ime.onTextInput({ type: "text", text: "a" });
    ime.onTextInput({ type: "preedit", text: "にほ", start: 2, length: 0 });
    ime.onTextInput({ type: "text", text: "日本" });
    expect(committed).toEqual(["日本"]);
  });

  test("builds multi-clause preedit options with converted, selected-raw, and raw segments", () => {
    expect(buildGeckoImeUpdateOptions("今日は晴れ", 2, 1)).toEqual({
      clauses: [
        { start: 0, end: 2, type: "converted" },
        { start: 2, end: 3, type: "selected-raw" },
        { start: 3, end: 5, type: "raw" },
      ],
      caret: 3,
    });
  });

  test("normalizes both canonical firefox-wasm GeckoImeState and flat caret-rect snapshots", () => {
    expect(
      normalizeGeckoImeState({
        editable: true,
        editableKind: "text",
        composing: true,
        rect: { x: 120.5, y: 240, width: 18, height: 22 },
      }),
    ).toEqual({
      editable: true,
      editableKind: "text",
      composing: true,
      rect: { x: 120.5, y: 240, width: 18, height: 22 },
    });

    expect(
      normalizeGeckoImeState({
        editable: true,
        composing: false,
        caretValid: true,
        caretX: 40,
        caretY: 80,
        caretW: 2,
        caretH: 16,
        request: "cancel",
      }),
    ).toEqual({
      editable: true,
      editableKind: "text",
      composing: false,
      rect: { x: 40, y: 80, width: 2, height: 16 },
      request: "cancel",
    });

    expect(normalizeGeckoImeState(null)).toBeNull();
  });

  test("identifies IME Process keys", () => {
    expect(isImeProcessKey("Process", 229)).toBe(true);
    expect(isImeProcessKey("a", 229)).toBe(true);
    expect(isImeProcessKey("a", 65)).toBe(false);
  });
});
