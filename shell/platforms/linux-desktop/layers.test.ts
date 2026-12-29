import { expect, test } from "bun:test";
import type { LayerRequest } from "../../../sdk/platform/native/linux/wayland/server.ts";
import { arrangeLayers } from "./layers.ts";

const SCREEN = { left: 0, top: 0, width: 1280, height: 800 };
/** What a taskbar of 30 at the bottom leaves. */
const FREE = { ...SCREEN, height: 770 };

function asks(
  over: Partial<Omit<LayerRequest, "edges" | "margin">> & {
    edges?: Partial<LayerRequest["edges"]>;
    margin?: Partial<LayerRequest["margin"]>;
  },
): LayerRequest {
  return {
    level: "top",
    zone: 0,
    keys: "none",
    size: { width: 0, height: 0 },
    ...over,
    edges: { top: false, bottom: false, left: false, right: false, ...over.edges },
    margin: { top: 0, right: 0, bottom: 0, left: 0, ...over.margin },
  };
}

test("a panel keeps its room beside the taskbar, and a launcher is in what is left", () => {
  const placed = arrangeLayers(
    new Map([
      ["launcher", asks({ level: "overlay", size: { width: 400, height: 300 } })],
      [
        "panel",
        asks({
          edges: { top: true, left: true, right: true },
          zone: 24,
          margin: { top: 6 },
          size: { width: 0, height: 24 },
        }),
      ],
      [
        "second",
        asks({
          level: "bottom",
          edges: { top: true, left: true, right: true },
          zone: 20,
          size: { width: 0, height: 20 },
        }),
      ],
    ]),
    SCREEN,
    FREE,
  );
  expect(placed.get("panel")).toEqual({
    rect: { left: 0, top: 6, width: 1280, height: 24 },
    strut: { edge: "top", size: 30 },
  });
  expect(placed.get("second")).toEqual({
    rect: { left: 0, top: 30, width: 1280, height: 20 },
    strut: { edge: "top", size: 20 },
  });
  expect(placed.get("launcher")).toEqual({
    rect: { left: 440, top: 50 + (720 - 300) / 2, width: 400, height: 300 },
    strut: null,
  });
});

test("a wallpaper is as large as the screen, under the taskbar", () => {
  const edges = { top: true, bottom: true, left: true, right: true };
  const placed = arrangeLayers(
    new Map([["picture", asks({ level: "background", edges, zone: -1 })]]),
    SCREEN,
    FREE,
  );
  expect(placed.get("picture")).toEqual({ rect: SCREEN, strut: null });
});

test("a corner keeps its margins and takes no room", () => {
  const placed = arrangeLayers(
    new Map([
      [
        "clock",
        asks({
          edges: { bottom: true, right: true },
          zone: 40,
          margin: { bottom: 10, right: 20 },
          size: { width: 100, height: 40 },
        }),
      ],
    ]),
    SCREEN,
    FREE,
  );
  expect(placed.get("clock")).toEqual({
    rect: { left: 1160, top: 720, width: 100, height: 40 },
    strut: null,
  });
});
