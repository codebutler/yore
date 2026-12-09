import { describe, expect, test } from "bun:test";
import { deflateRawSync } from "node:zlib";
import { encodeTopoTiles } from "./topo/format.ts";
import { TOPO_MAX_SPAN, TopoSource } from "./topo-source.ts";
import { openTopoReader } from "./topo-worker.ts";
import type { StreetWorkerLike } from "./street-source.ts";

const deflate = (b: Uint8Array): Uint8Array => new Uint8Array(deflateRawSync(b));

function echoWorker() {
  const asked: { id: number; req: { type: string; year?: number | null; span?: number } }[] = [];
  let terminated = false;
  let onmessage: ((e: { data: unknown }) => void) | null = null;
  const w: StreetWorkerLike = {
    postMessage(m) {
      const msg = m as { id: number; req: { type: string; year?: number | null; span?: number } };
      asked.push(msg);
      queueMicrotask(() =>
        onmessage?.({
          data: {
            id: msg.id,
            result:
              msg.req.type === "view"
                ? [
                    {
                      key: `topo:${String(msg.req.year ?? "latest")}`,
                      west: -73,
                      south: 41,
                      east: -72,
                      north: 42,
                      year: msg.req.year ?? 1962,
                      sheet: "Hartford",
                      base64: "AAAA",
                    },
                  ]
                : { count: 1 },
          },
        }),
      );
    },
    terminate() {
      terminated = true;
    },
    set onmessage(fn: ((e: { data: unknown }) => void) | null) {
      onmessage = fn;
    },
    set onerror(_fn: ((e: unknown) => void) | null) {},
  };
  return { asked, isTerminated: () => terminated, spawn: () => w };
}

describe("TopoSource & openTopoReader", () => {
  test("openTopoReader reads tiles from ATT1 Blob and returns base64 payloads", async () => {
    const pngBytes = new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4]);
    const archive = encodeTopoTiles(
      [
        {
          z: 8,
          west: -73,
          south: 41,
          east: -72,
          north: 42,
          year: 1956,
          scale: 250_000,
          sheet: "Hartford NK 18-09",
          mime: 0,
          bytes: pngBytes,
        },
      ],
      deflate,
    );
    const reader = await openTopoReader(new Blob([archive as BlobPart]));
    expect(reader.count).toBe(1);
    const frames = await reader.view([-72.8, 41.2, -72.2, 41.8], 0.6, 1970);
    expect(frames).toEqual([
      {
        key: `topo:${String(archive.length)}:0`,
        west: -73,
        south: 41,
        east: -72,
        north: 42,
        year: 1956,
        sheet: "Hartford NK 18-09",
        base64: Buffer.from(pngBytes).toString("base64"),
      },
    ]);
    expect(await reader.view([-72.8, 41.2, -72.2, 41.8], 0.6, 1940)).toEqual([]);
  });

  test("TopoSource caches pans, refetches on year change, clears wide views, and disposes", async () => {
    const f = echoWorker();
    const src = new TopoSource({ tiles: new Blob([1]) }, f.spawn);
    let loads = 0;
    src.onLoad = () => {
      loads++;
    };

    src.refresh(100, 100, (x, y) => [-73 + x / 100, 41 + y / 100]);
    await new Promise((r) => setTimeout(r, 0));
    expect(src.rasters).toHaveLength(1);
    expect(src.rasters[0]?.year).toBe(1962);

    // Small pan at the same zoom stays inside the snapped margin -> no worker call:
    const countBeforePan = f.asked.length;
    src.refresh(100, 100, (x, y) => [-72.9 + x / 100, 41.05 + y / 100]);
    expect(f.asked.length).toBe(countBeforePan);

    // Changing historical year invalidates cache & re-asks:
    src.setTopoYear(1955);
    await new Promise((r) => setTimeout(r, 0));
    expect(src.rasters[0]?.year).toBe(1955);
    expect(f.asked.filter((m) => m.req.type === "view")).toHaveLength(2);

    // Wide view (> TOPO_MAX_SPAN) clears rasters without asking worker:
    src.refresh(100, 100, (x, y) => [-120 + (x * (TOPO_MAX_SPAN + 10)) / 100, 30 + y / 10]);
    expect(src.rasters).toEqual([]);
    expect(loads).toBe(3);

    src.dispose();
    expect(f.isTerminated()).toBe(true);
    expect(src.alive).toBe(false);
  });
});
