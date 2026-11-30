import { expect, test } from "bun:test";
import { surfaceFrames } from "./frames.ts";

test("paced canvases apply consecutive damage and recover a whole frame after coalescing", () => {
  const draws: number[][] = [];
  const clears: number[][] = [];
  const context = {
    drawImage(_bitmap: unknown, ...bounds: number[]) {
      draws.push(bounds);
    },
    clearRect(...bounds: number[]) {
      clears.push(bounds);
    },
  };
  const canvas = { width: 16, height: 12, getContext: () => context } as unknown as OffscreenCanvas;
  const bitmap = { width: 16, height: 12 } as ImageBitmap;
  const surface = { id: 42, client: "guest" };
  let commits = 0;
  const frames = surfaceFrames(() => {
    commits++;
  });
  const damage = [{ x0: -3, y0: 4, x1: 5, y1: 20 }];
  let holds = 0;
  const retain = () => {
    holds++;
    return () => {
      holds--;
    };
  };
  const update = (commit: number) => {
    frames.update(surface, { bitmap, commit, damage, retain });
  };

  update(1);
  frames.bind({ type: "bind-canvas", surface, canvas, scale: 1, displayPaced: true });
  update(2);
  expect(draws).toEqual([[0, 0, 16, 12]]);
  frames.due(surface);
  expect(draws.at(-1)).toEqual([0, 4, 5, 8, 0, 4, 5, 8]);
  expect(clears.at(-1)).toEqual([0, 4, 5, 8]);
  update(3);
  update(4);
  frames.due(surface);
  expect(draws.at(-1)).toEqual([0, 0, 16, 12]);
  update(4);
  frames.due(surface);
  expect(commits).toBe(3);
  frames.scale(surface, 2);
  expect(draws.at(-1)).toEqual([0, 0, 32, 24]);
  expect(holds).toBe(1);
  frames.destroy(surface);
  expect(holds).toBe(0);
  frames.due(surface);
  expect(commits).toBe(4);
});
