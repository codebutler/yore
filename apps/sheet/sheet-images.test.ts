import { describe, expect, test } from "bun:test";
import { isAllowedClipartSource, mapSheetImage } from "./sheet-images.ts";

describe("Sheet image policy", () => {
  test("accepts bundled clipart data and rejects active or remote sources", async () => {
    const safe = "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=";
    expect(isAllowedClipartSource(safe)).toBe(true);
    expect(isAllowedClipartSource("javascript:alert(1)")).toBe(false);
    expect(isAllowedClipartSource("https://example.com/image.svg")).toBe(false);

    const common = {
      id: "image-1",
      kind: "clipart" as const,
      anchor: { col: 2, row: 3 },
      w: 120,
      h: 90,
      title: "Safe",
      clipartId: "safe",
    };
    expect(await mapSheetImage({ ...common, src: safe })).toMatchObject({
      kind: "image",
      src: safe,
    });
    expect(await mapSheetImage({ ...common, src: "javascript:alert(1)" })).toBeNull();
  });
});
