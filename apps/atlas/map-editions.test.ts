import { describe, expect, test } from "bun:test";
import { loadShownEdition } from "./map-editions.ts";

describe("showing an edition", () => {
  test("showEdition never installs", async () => {
    let ensureDisc = 0;
    const seams = {
      installed: (id: string) => Promise.resolve(id === "atlas-2006"),
      load: (id: string) => {
        ensureDisc++;
        return Promise.resolve({ edition: id });
      },
    };
    expect(await loadShownEdition("atlas-1992", seams)).toBeNull();
    expect(ensureDisc).toBe(0);
    expect(await loadShownEdition("atlas-2006", seams)).toEqual({ edition: "atlas-2006" });
    expect(ensureDisc).toBe(1);
    // The built-in map needs no disc.
    expect(
      await loadShownEdition("base", { ...seams, installed: () => Promise.resolve(false) }),
    ).toEqual({
      edition: "base",
    });
  });
});
