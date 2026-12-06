import { describe, test, expect } from "bun:test";
import { sidecarPathsFor, sidecarOwnerOf } from "./basilisk-sidecars.ts";

describe("sidecar paths", () => {
  test("maps into dotted helper dirs beside the file", () => {
    expect(sidecarPathsFor("Lemmings")).toEqual({
      rsrc: ".rsrc/Lemmings",
      finf: ".finf/Lemmings",
    });
    expect(sidecarPathsFor("Games/Lemmings")).toEqual({
      rsrc: "Games/.rsrc/Lemmings",
      finf: "Games/.finf/Lemmings",
    });
  });
  test("inverse identifies owner + kind, only for direct parents", () => {
    expect(sidecarOwnerOf("Games/.rsrc/Lemmings")).toEqual({
      owner: "Games/Lemmings",
      kind: "rsrc",
    });
    expect(sidecarOwnerOf(".finf/Lemmings")).toEqual({ owner: "Lemmings", kind: "finf" });
    expect(sidecarOwnerOf("Games/Lemmings")).toBeNull();
    expect(sidecarOwnerOf(".rsrc/Deep/Nested")).toBeNull(); // not a direct child
    expect(sidecarOwnerOf("Games/.rsrc")).toEqual({ kind: "dir" });
  });
});
