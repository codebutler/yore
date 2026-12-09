import { describe, expect, test } from "bun:test";
import { PlacesSource } from "./places-source.ts";
import type { StreetWorkerLike } from "./street-source.ts";

/** A worker that answers each request with what it was asked, and records them. */
function echo() {
  const asked: { id: number; req: { type: string } }[] = [];
  let onmessage: ((e: { data: unknown }) => void) | null = null;
  const w: StreetWorkerLike = {
    postMessage(m) {
      const msg = m as { id: number; req: { type: string } };
      asked.push(msg);
      queueMicrotask(() =>
        onmessage?.({
          data: {
            id: msg.id,
            result:
              msg.req.type === "pois"
                ? [[-72, 41, 0, "Park"]]
                : msg.req.type === "parks"
                  ? {
                      xy: [-72, 41, -71.9, 41, -71.9, 41.1],
                      starts: [0, 3],
                      polyStarts: [0, 1],
                      parks: 1,
                      truncated: false,
                      asked: msg.req,
                    }
                  : msg.req,
          },
        }),
      );
    },
    terminate() {},
    set onmessage(fn: ((e: { data: unknown }) => void) | null) {
      onmessage = fn;
    },
    set onerror(_fn: ((e: unknown) => void) | null) {},
  };
  return { asked, spawn: () => w };
}

const files = { features: new Blob([]), elevation: new Blob([]) };

describe("PlacesSource", () => {
  test("opens once, and a card's own id never replaces the request's", async () => {
    const f = echo();
    const src = new PlacesSource(files, f.spawn);
    const a = (await src.card({ lon: -72, lat: 41, id: "place:7", year: null })) as unknown as {
      id: string;
    };
    expect(a.id).toBe("place:7");
    expect(f.asked.map((m) => m.req.type)).toEqual(["open", "card"]);
  });

  test("a search waits for a route set in the same turn", async () => {
    const f = echo();
    const src = new PlacesSource(files, f.spawn);
    const search = src.search({
      query: "rest area",
      limit: 5,
      center: [0, 0],
      year: null,
      alongMiles: 5,
    });
    void src.setRoute([
      [0, 0],
      [1, 1],
    ]);
    await search;
    expect(f.asked.map((m) => m.req.type)).toEqual(["open", "route", "search"]);
  });

  test("POIs: asked for a narrow view, dropped for a wide one", async () => {
    const f = echo();
    const src = new PlacesSource(files, f.spawn);
    let loads = 0;
    src.onLoad = () => {
      loads++;
    };
    src.setPois(new Set(["parks"]), null);
    src.refresh(100, 100, (x, y) => [-72 + x / 100, 41 + y / 100]);
    await new Promise((r) => setTimeout(r, 0));
    expect(src.pois).toEqual([[-72, 41, 0, "Park"]]);
    // A small pan stays inside the box asked (half a screen past each edge): nothing is asked.
    const asked = f.asked.length;
    src.refresh(100, 100, (x, y) => [-71.8 + x / 100, 41 + y / 100]);
    expect(f.asked.length).toBe(asked);
    src.refresh(100, 100, (x, y) => [-80 + x / 10, 41 + y / 10]);
    expect(src.pois).toEqual([]);
    expect(loads).toBe(2);
  });

  test("a search superseded before it is posted is never posted", async () => {
    const f = echo();
    const src = new PlacesSource(files, f.spawn);
    const first = src.search({ query: "m", limit: 5, center: [0, 0], year: null });
    const second = src.search({ query: "mo", limit: 5, center: [0, 0], year: null });
    expect((await first).total).toBe(0);
    await second;
    expect(f.asked.filter((m) => m.req.type === "search")).toHaveLength(1);
  });

  test("parks: national-only at medium zoom, local included zoomed in, cleared off or wide", async () => {
    const f = echo();
    const src = new PlacesSource({ ...files, parks: new Blob([1]) }, f.spawn);
    let loads = 0;
    src.onLoad = () => {
      loads++;
    };
    src.setPois(new Set(["parks"]), 2024);

    // Medium zoom: span = 5 deg (POI_MAX_SPAN < 5 <= PARKS_MAX_SPAN) -> only parks requested, includeLocal=false.
    src.refresh(100, 100, (x, y) => [-75 + (x * 5) / 100, 40 + (y * 5) / 100]);
    await new Promise((r) => setTimeout(r, 0));
    expect(src.pois).toEqual([]);
    expect(src.parks).not.toBeNull();
    const firstAsk = f.asked.find((m) => m.req.type === "parks")?.req as unknown as {
      includeLocal: boolean;
      year: number | null;
    };
    expect(firstAsk).toMatchObject({ includeLocal: false, year: 2024 });

    // Small pan within the snapped medium box reuses cache without asking again.
    const countBeforePan = f.asked.length;
    src.refresh(100, 100, (x, y) => [-74.9 + (x * 5) / 100, 40.1 + (y * 5) / 100]);
    expect(f.asked.length).toBe(countBeforePan);

    // Zoomed in: span = 1 deg (<= POI_MAX_SPAN) -> includeLocal=true.
    src.refresh(100, 100, (x, y) => [-72 + x / 100, 41 + y / 100]);
    await new Promise((r) => setTimeout(r, 0));
    const zoomAsk = f.asked.filter((m) => m.req.type === "parks").at(-1)?.req as unknown as {
      includeLocal: boolean;
    };
    expect(zoomAsk.includeLocal).toBe(true);

    // Wide zoom: span = 20 deg (> PARKS_MAX_SPAN) -> cleared.
    src.refresh(100, 100, (x, y) => [-85 + (x * 20) / 100, 35 + (y * 20) / 100]);
    expect(src.parks).toBeNull();

    // Toggling parks off also keeps/clears parks off at narrow zoom.
    src.refresh(100, 100, (x, y) => [-72 + x / 100, 41 + y / 100]);
    await new Promise((r) => setTimeout(r, 0));
    expect(src.parks).not.toBeNull();
    src.setPois(new Set(["airports"]), 2024);
    expect(src.parks).toBeNull();
    expect(loads).toBeGreaterThanOrEqual(4);
  });
});
