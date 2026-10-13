import { expect, test } from "bun:test";
import {
  desktopIconTopInset,
  insetDesktopIconArea,
  onDesktopIconAreaChange,
  reserveDesktopIconTop,
} from "./desktop-icon-area.ts";

test("desktop icon reservations stack and restore the original area", () => {
  const area = { left: 0, right: 390, top: 40, bottom: 844, width: 390, height: 804 };
  const changes: number[] = [];
  const stop = onDesktopIconAreaChange(() => changes.push(desktopIconTopInset()));
  const first = reserveDesktopIconTop(240);
  const second = reserveDesktopIconTop(240);
  expect(insetDesktopIconArea(area)).toMatchObject({ top: 280, height: 564 });
  first();
  expect(insetDesktopIconArea(area)).toMatchObject({ top: 280, height: 564 });
  second();
  second();
  expect(insetDesktopIconArea(area)).toEqual(area);
  expect(changes).toEqual([240, 0]);
  stop();
});

test("desktop icon space remains usable in a short viewport", () => {
  expect(insetDesktopIconArea({ top: 40, height: 320 }, 240)).toEqual({ top: 200, height: 160 });
});
