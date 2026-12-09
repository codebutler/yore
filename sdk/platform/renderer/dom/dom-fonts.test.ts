import { expect, test } from "bun:test";
import { domFontFamily } from "./dom-fonts.ts";

test("core DOM stacks preserve the ui hook and put symbols before generic fallback", () => {
  expect(domFontFamily("ui")).toBe(
    "var(--font-ui, 'VT323','Dotto Emoji','Noto Sans Symbols','Monaspace Krypton','Noto Sans Symbols 2',sans-serif)",
  );
  expect(domFontFamily("ui", "'Preference UI',monospace")).toBe("'Preference UI',monospace");
  // Through the variable, so styled text follows a live face change.
  expect(domFontFamily("mono")).toBe(
    "var(--font-mono, 'Spleen 8x16','Noto Sans Symbols',ui-monospace,monospace)",
  );
  expect(domFontFamily("code")).toBe(
    "var(--font-code, 'Departure Mono','Dotto Emoji','Noto Sans Symbols',ui-monospace,monospace)",
  );
  expect(domFontFamily("display")).toBe(
    "'Bitcount Single Ink','Dotto Emoji','VT323','Noto Sans Symbols','Monaspace Krypton','Noto Sans Symbols 2',monospace",
  );
});
