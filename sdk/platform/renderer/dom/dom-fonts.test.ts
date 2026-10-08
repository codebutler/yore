import { expect, test } from "bun:test";
import { domFontFamily } from "./dom-fonts.ts";

test("core DOM stacks preserve the ui hook and put symbols before generic fallback", () => {
  expect(domFontFamily("ui")).toBe(
    "var(--font-ui, 'VT323','Noto Sans Symbols','Monaspace Krypton','Noto Sans Symbols 2',sans-serif)",
  );
  expect(domFontFamily("ui", "'Preference UI',monospace")).toBe("'Preference UI',monospace");
  expect(domFontFamily("mono")).toBe(
    "'Monaspace Krypton','Noto Sans Symbols',ui-monospace,monospace",
  );
  expect(domFontFamily("code")).toBe(domFontFamily("mono"));
  expect(domFontFamily("display")).toBe(
    "'Bitcount Single Ink','VT323','Noto Sans Symbols','Monaspace Krypton','Noto Sans Symbols 2',monospace",
  );
});
