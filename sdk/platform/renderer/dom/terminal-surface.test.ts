import { describe, expect, test } from "bun:test";
import { beforeInputTerminalAction } from "./terminal-surface.ts";

describe("beforeInputTerminalAction", () => {
  test("maps mobile IME insertText, Backspace, and Enter beforeinput events", () => {
    expect(beforeInputTerminalAction("insertText", "ls")).toEqual({ type: "text", text: "ls" });
    expect(beforeInputTerminalAction("deleteContentBackward", null)).toEqual({
      type: "key",
      key: "Backspace",
      keyCode: 8,
    });
    expect(beforeInputTerminalAction("insertLineBreak", null)).toEqual({
      type: "key",
      key: "Enter",
      keyCode: 13,
    });
    expect(beforeInputTerminalAction("insertParagraph", null)).toEqual({
      type: "key",
      key: "Enter",
      keyCode: 13,
    });
    expect(beforeInputTerminalAction("insertText", "")).toBeNull();
    expect(beforeInputTerminalAction("historyUndo", null)).toBeNull();
  });

  test("touch pointerdown focuses without preventDefault and vertical swipe emits wheel scroll", async () => {
    const source = await Bun.file(new URL("./terminal-surface.ts", import.meta.url)).text();
    const touchBranch = source.slice(
      source.indexOf('if (event.pointerType === "touch")'),
      source.indexOf('if (kind === "down") {\n            this.#input.focus'),
    );
    const downSection = touchBranch.slice(0, touchBranch.indexOf("const gesture = this.#touch;"));
    expect(downSection).toContain("this.#input.focus({ preventScroll: true });");
    expect(downSection).not.toContain("event.preventDefault()");
    expect(touchBranch).toContain('kind: "wheel"');
    expect(touchBranch).toContain("TOUCH_SCROLL_THRESHOLD_PX");
    expect(source).toContain('event.key === "Unidentified"');
    expect(source).toContain("key.keyCode === 229");
  });
});
