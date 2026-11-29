import { required as requireFixture } from "../../std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { Ghostty } from "../../../vendor/ghostty/ghostty.mjs";

const wasm = await WebAssembly.compile(
  await Bun.file(new URL("../../../vendor/ghostty/ghostty-vt.wasm", import.meta.url)).arrayBuffer(),
);
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR4nGP4z8DwHwgbGIA0EDD8BwBC1Ah5anaOXwAAAABJRU5ErkJggg==";
const command = (control: string, data = "") => `\x1b_G${control};${data}\x1b\\`;
const create = async () => {
  const term = new Ghostty(await WebAssembly.instantiate(wasm, {})).createTerminal(40, 12, {
    scrollbackLimit: 2000,
  });
  term.setCellPixelSize(8, 16);
  return term;
};

function isCellArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

describe("source-built libghostty-vt", () => {
  test("decodes chunked PNG in WASM, reports placements, replaces and deletes images", async () => {
    const term = await create();
    try {
      term.write(command("a=T,f=100,i=42,p=7,c=8,r=4,m=1", png.slice(0, 40)));
      term.write(command("m=0", png.slice(40)));
      expect(term.readResponse()).toBe(command("i=42,p=7", "OK"));
      let graphics = requireFixture(
        term.getKittyGraphics(),
        "ghostty.test.ts:25: expected term.getKittyGraphics()",
      );
      const image = requireFixture(
        term.getKittyImagePixels(graphics, 42),
        "ghostty.test.ts:26: expected term.getKittyImagePixels(graphics, 42)",
      );
      expect([image.width, image.height]).toEqual([2, 2]);
      expect([...image.data]).toEqual([
        255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 255, 255, 255, 0, 255,
      ]);
      const placement = [...term.iterPlacements(graphics)][0];
      expect(placement).toMatchObject({
        imageId: 42,
        placementId: 7,
        pixelWidth: 64,
        pixelHeight: 64,
        viewportRow: 0,
      });
      const generation = image.generation;
      term.write(command("a=t,f=100,i=42", png));
      graphics = requireFixture(
        term.getKittyGraphics(),
        "ghostty.test.ts:41: expected term.getKittyGraphics()",
      );
      expect(
        requireFixture(
          term.getKittyImagePixels(graphics, 42),
          "ghostty.test.ts:42: expected term.getKittyImagePixels(graphics, 42)",
        ).generation,
      ).not.toBe(generation);
      term.write(command("a=d,d=I,i=42"));
      graphics = requireFixture(
        term.getKittyGraphics(),
        "ghostty.test.ts:44: expected term.getKittyGraphics()",
      );
      expect([...term.iterPlacements(graphics, false)]).toEqual([]);
      expect(term.getKittyImagePixels(graphics, 42)).toBeNull();
    } finally {
      term.free();
    }
  });

  test("answers graphics queries and keeps primary/alternate images separate", async () => {
    const term = await create();
    try {
      term.write(command("a=q,f=24,s=1,v=1,i=9", "/wAA"));
      expect(term.readResponse()).toBe(command("i=9", "OK"));
      term.write(command("a=T,f=24,s=1,v=1,i=1,q=2", "/wAA"));
      term.write("\x1b[?1049h");
      expect([
        ...term.iterPlacements(
          requireFixture(
            term.getKittyGraphics(),
            "ghostty.test.ts:59: expected term.getKittyGraphics()",
          ),
          false,
        ),
      ]).toEqual([]);
      term.write("\x1b[?1049l");
      expect([
        ...term.iterPlacements(
          requireFixture(
            term.getKittyGraphics(),
            "ghostty.test.ts:61: expected term.getKittyGraphics()",
          ),
          false,
        ),
      ]).toHaveLength(1);
    } finally {
      term.free();
    }
  });

  test("preserves byte-stream text, modes, hyperlinks and native color query/reset", async () => {
    const term = await create();
    try {
      const text = new TextEncoder().encode("héllo");
      term.write(text.subarray(0, 2));
      term.write(text.subarray(2));
      term.update();
      const rawLine: unknown = term.getLine(0);
      const line = requireFixture(rawLine, "ghostty.test.ts:75: expected term .getLine(0)");
      if (!isCellArray(line)) throw new Error("Ghostty line fixture is not an array");
      const codepoints: number[] = [];
      for (const value of line.slice(0, 5)) {
        if (
          value === null ||
          typeof value !== "object" ||
          !("codepoint" in value) ||
          typeof value.codepoint !== "number"
        ) {
          throw new Error("Ghostty cell fixture has no numeric codepoint");
        }
        codepoints.push(value.codepoint);
      }
      expect(codepoints).toEqual([104, 233, 108, 108, 111]);
      term.write("\x1b[?1006h");
      expect(term.getMode(1006)).toBe(true);
      term.write("\x1b[?1006l");
      expect(term.getMode(1006)).toBe(false);
      term.write("\x1b[c\x1b[>c\x1b[5n");
      expect(term.readResponse()).toBe("\x1b[?62;22c\x1b[>1;10;0c\x1b[0n");
      term.write("\r\n\x1b]8;;https://example.com\x1b\\link\x1b]8;;\x1b\\");
      expect(term.getHyperlinkUri(1, 0)).toBe("https://example.com");
      term.setColors({ bgColor: 0x123456 });
      term.write("\x1b]11;#abcdef\x1b\\\x1b]11;?\x1b\\");
      expect(term.readResponse()).toBe("\x1b]11;rgb:abab/cdcd/efef\x1b\\");
      term.setColors({ bgColor: 0x112233 });
      expect(term.getColors().background).toEqual({ r: 171, g: 205, b: 239 });
      term.write("\x1b]111\x1b\\");
      expect(term.getColors().background).toEqual({ r: 17, g: 34, b: 51 });
    } finally {
      term.free();
    }
  });
});
