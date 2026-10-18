import { expect, test } from "bun:test";
import { remotePoint } from "./geometry.ts";

test("contained remote image maps only painted pixels to logical coordinates", () => {
  const box = { left: 10, top: 20, width: 800, height: 600 };
  const image = { width: 1600, height: 900, logicalWidth: 800, logicalHeight: 450 };
  expect(remotePoint(410, 320, box, image)).toEqual({ x: 400, y: 225 });
  expect(remotePoint(410, 30, box, image)).toBeNull();
  expect(remotePoint(410, 600, box, image)).toBeNull();
  expect(remotePoint(410, 600, box, image, true)).toEqual({ x: 400, y: 505 });
});
