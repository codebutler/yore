import { describe, expect, test } from "bun:test";
import { createGeckoImeBridge, isImeProcessKey } from "./ime-input.ts";

describe("Gecko IME text-input bridge", () => {
  test("deduplicates single-character physical keystrokes while forwarding IME commits", () => {
    const committed: string[] = [];
    const ime = createGeckoImeBridge((text) => committed.push(text));

    // Ordinary ASCII keydown followed by Skia/SDL text event -> deduplicated.
    ime.noteKey({ kind: "down", key: "a", keyCode: 65, ctrl: false, alt: false, meta: false });
    ime.onTextInput({ type: "text", text: "a" });
    expect(committed).toEqual([]);

    // IME composition lifecycle -> preedit then CJK commit is forwarded once.
    ime.noteKey({
      kind: "down",
      key: "Process",
      keyCode: 229,
      ctrl: false,
      alt: false,
      meta: false,
    });
    ime.onTextInput({ type: "preedit", text: "にほ", start: 2, length: 0 });
    expect(ime.isComposing()).toBe(true);
    ime.onTextInput({ type: "text", text: "日本" });
    expect(ime.isComposing()).toBe(false);
    expect(committed).toEqual(["日本"]);
  });

  test("forwards dead-key accented characters and resets cleanly on cancel or blur", () => {
    const committed: string[] = [];
    const ime = createGeckoImeBridge((text) => committed.push(text));

    ime.noteKey({ kind: "down", key: "Dead", keyCode: 229, ctrl: false, alt: false, meta: false });
    ime.onTextInput({ type: "text", text: "é" });
    expect(committed).toEqual(["é"]);

    ime.onTextInput({ type: "preedit", text: "kanji", start: 5, length: 0 });
    expect(ime.isComposing()).toBe(true);
    ime.onTextInput({ type: "cancel-composition" });
    expect(ime.isComposing()).toBe(false);

    ime.onTextInput({ type: "preedit", text: "temp", start: 4, length: 0 });
    ime.onBlur();
    expect(ime.isComposing()).toBe(false);
    expect(committed).toEqual(["é"]);
  });

  test("identifies IME Process keys", () => {
    expect(isImeProcessKey("Process", 229)).toBe(true);
    expect(isImeProcessKey("a", 229)).toBe(true);
    expect(isImeProcessKey("a", 65)).toBe(false);
  });
});
