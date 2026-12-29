import { expect, test } from "bun:test";
import { systemProcessRows } from "./system-processes.ts";

const process = (pid: number, name: string, seconds: number) => ({
  pid,
  name,
  seconds,
  command: name,
  mine: true,
  memory: 0,
});

test("the processor share is what was used since the last look", () => {
  const before = [process(1, "init", 10), process(7, "calc", 1)];
  const now = [process(1, "init", 10), process(7, "calc", 2), process(9, "new", 5)];
  expect(systemProcessRows(now, before, 2).map((row) => row.cpu)).toEqual([0, 50, 0]);
});

test("an id used again by another program starts from nothing", () => {
  expect(systemProcessRows([process(7, "vim", 1)], [process(7, "calc", 90)], 1)[0]?.cpu).toBe(0);
});
