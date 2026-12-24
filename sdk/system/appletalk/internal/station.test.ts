// The station's run loop, with an engine that only counts.
import { expect, test } from "bun:test";
import { createInbox, MOST_FRAMES_WAITING, StationPump, type TurnStats } from "./station.ts";
import type { AfterTalkWasm } from "./wasm.ts";

test("frames beyond what may wait are lost, and the next ones are taken again", () => {
  const taken: number[] = [];
  const engine: AfterTalkWasm = {
    open: () => 0,
    receiveFrame: (frame) => void taken.push(new DataView(frame.buffer).getUint16(0)),
    poll: () => -1,
    request: () => -1,
    takeResponse: () => null,
    volumeReply: () => 0,
  };
  const turns: TurnStats[] = [];
  const pump = new StationPump(
    engine,
    createInbox(),
    { frame: () => {}, volumeCall: () => {}, turn: (stats) => void turns.push(stats) },
    // (Its turns are taken by hand.)
    { setTimeout: () => 0, clearTimeout: () => {}, now: () => 0 },
  );
  const send = (number: number) => {
    const frame = new Uint8Array(2);
    new DataView(frame.buffer).setUint16(0, number);
    pump.receiveFrame(frame);
  };
  for (let i = 0; i < MOST_FRAMES_WAITING + 3; i++) send(i);
  pump.turn();
  expect(taken).toEqual(Array.from({ length: MOST_FRAMES_WAITING }, (_, i) => i));
  send(1000);
  pump.turn();
  expect(taken.at(-1)).toBe(1000);
  expect(turns.map(({ framesIn, framesLost }) => [framesIn, framesLost])).toEqual([
    [MOST_FRAMES_WAITING, 3],
    [1, 0],
  ]);
});
