import { expect, test } from "bun:test";
import { bindShellStateHost, setSaverShellState } from "./shell-state.ts";

test("shell state delegates saver presentation to the selected host", () => {
  const saverStates: boolean[] = [];
  const host = {
    setSaverMode: (active: boolean) => saverStates.push(active),
  };
  setSaverShellState(true);
  const release = bindShellStateHost(host);
  try {
    setSaverShellState(true);
    setSaverShellState(false);
    expect(saverStates).toEqual([true, false]);
    expect(() => bindShellStateHost(host)).toThrow("already bound");
  } finally {
    release();
  }
  release();
  setSaverShellState(true);
  expect(saverStates).toEqual([true, false]);
});
