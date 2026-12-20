import { describe, expect, test } from "bun:test";
import { vmap1DrawClass } from "./build-canada-vmap1-edition.ts";

describe("build-canada-vmap1-edition", () => {
  test("maps VMap1 RTT codes to Atlas draw classes", () => {
    expect(vmap1DrawClass(15)).toBe("P");
    expect(vmap1DrawClass(13)).toBe("P");
    expect(vmap1DrawClass(14)).toBe("S");
    expect(vmap1DrawClass(0)).toBe("L");
    expect(vmap1DrawClass(null)).toBe("L");
  });
});
