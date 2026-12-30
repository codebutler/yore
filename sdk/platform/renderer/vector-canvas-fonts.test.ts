import { expect, test } from "bun:test";
import { vectorFontRole } from "./vector-canvas-fonts.ts";

test("a CSS family list draws in the first bundled face the host has", () => {
  const has =
    (...roles: string[]) =>
    (role: string) =>
      roles.includes(role);
  expect(vectorFontRole("VT323, monospace", has("ui", "mono"))).toBe("ui");
  expect(vectorFontRole("'Share Tech Mono', monospace", has("ui", "mono"))).toBe("mono");
  expect(vectorFontRole("Georgia, serif", has("ui", "serif"))).toBe("serif");
  expect(vectorFontRole("Georgia, serif", has("ui"))).toBe("ui");
  expect(vectorFontRole("sans-serif", has("ui", "prose"))).toBe("prose");
  expect(vectorFontRole("Cairo", has("ui", "prose"))).toBe("prose");
  expect(vectorFontRole("'Comic Neue', cursive", has("ui"))).toBe("ui");
  expect(vectorFontRole("'Comic Neue', cursive", has("ui", "handwriting"))).toBe("handwriting");
  expect(vectorFontRole("'Instrument Serif'", has("ui", "serif"))).toBe("serif");
  expect(vectorFontRole("'Chakra Petch', sans-serif", has("ui", "mono", "heading"))).toBe(
    "heading",
  );
});
