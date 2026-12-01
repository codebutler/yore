import { expect, test } from "bun:test";
import { servePcmOverPort, soundSinkOverPort } from "./sound-bridge.ts";

async function playback(format: number, bytes: number[]) {
  const { port1, port2 } = new MessageChannel();
  const events: unknown[] = [];
  try {
    const stopped = new Promise<void>((resolve) => {
      servePcmOverPort(port2, {
        onPcm(id, pcm, params) {
          events.push({ id, bytes: [...pcm], ...params });
        },
        onStop(id) {
          events.push({ stop: id });
          resolve();
        },
      });
    });
    const sound = soundSinkOverPort(port1);
    sound.onChunk?.({
      format: { format, rate: 44100, channels: 2, frameBytes: format === 1 ? 2 : 4 },
      data: Uint8Array.from(bytes),
      frames: 1,
    });
    sound.onState?.({ open: true, playing: false, format: null }, "stop");
    await stopped;
    return events;
  } finally {
    port1.close();
    port2.close();
  }
}
test("S16 passes through", async () => {
  expect((await playback(2, [1, 2, 3, 4]))[0]).toMatchObject({ bytes: [1, 2, 3, 4] });
});
test("U8 128 maps to S16 0", async () => {
  expect((await playback(1, [128, 255]))[0]).toMatchObject({ bytes: [0, 0, 0, 127] });
});
test("rate and channels reach onPcm", async () => {
  expect((await playback(1, [0, 128]))[0]).toMatchObject({ id: 0, rate: 44100, channels: 2 });
});
test("a stop after idle fires onStop", async () => {
  expect((await playback(1, [128, 128]))[1]).toEqual({ stop: 0 });
});
