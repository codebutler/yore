import { expect, test } from "bun:test";
import {
  bindDesktopObstacleHost,
  punchObstacle,
  readDesktopObstacles,
} from "./desktop-obstacles.ts";

test("semantic obstacles retain their exact host across release and reacquisition", () => {
  const calls: unknown[] = [];
  const host = {
    read(kinds: readonly string[]) {
      calls.push(kinds);
      return [
        {
          id: "window:1",
          kind: "window" as const,
          frame: null,
          left: 3,
          top: 4,
          right: 10,
          bottom: 20,
        },
      ];
    },
    punch(id: string, dx: number, dy: number) {
      calls.push([id, dx, dy]);
    },
  };
  const release = bindDesktopObstacleHost(host);
  expect(() => bindDesktopObstacleHost(host)).toThrow("already bound");
  release();
  const replacement = bindDesktopObstacleHost(host);
  try {
    release();
    expect(readDesktopObstacles(["window"])[0]?.left).toBe(3);
    punchObstacle("window:1", 2, -1);
    expect(calls).toEqual([["window"], ["window:1", 2, -1]]);
  } finally {
    replacement();
  }
});
