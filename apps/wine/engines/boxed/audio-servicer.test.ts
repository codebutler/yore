import { describe, expect, test } from "bun:test";
import { createAudioSab, createAudioServicer, resampleToGuestPcm } from "./audio-servicer.ts";

const AFMT_U8 = 0x00000008;
const AFMT_S16_LE = 0x00000010;
const I_TURN = 0;
const I_OP = 1;
const I_A = 3;
const I_B = 4;
const I_C = 5;
const I_STATUS = 6;
const I_LEN = 7;
const TURN_SERVICER = 1;
const TURN_WORKER = 0;

describe("resampleToGuestPcm", () => {
  test("U8 mono passthrough length at 48k", () => {
    const src = new Uint8Array(480); // 480 samples @ 48k = 10ms
    src.fill(128);
    const { bytes, channels } = resampleToGuestPcm(src, AFMT_U8, 48000, 1);
    expect(channels).toBe(1);
    expect(bytes.byteLength).toBe(480 * 2);
  });

  test("S16_LE stereo upsamples 24k → 48k", () => {
    const frames = 100;
    const src = new Int16Array(frames * 2);
    for (let i = 0; i < src.length; i++) src[i] = i;
    const { bytes, channels } = resampleToGuestPcm(
      new Uint8Array(src.buffer),
      AFMT_S16_LE,
      24000,
      2,
    );
    expect(channels).toBe(2);
    expect(bytes.byteLength).toBe(200 * 2 * 2); // 200 frames * 2 ch * 2 bytes
  });
});

describe("createAudioServicer", () => {
  test("OPEN then WRITE delivers PCM to sink", () => {
    const sab = createAudioSab(64 * 1024);
    const ctrl = new Int32Array(sab, 0, 8);
    const data = new Uint8Array(sab, 32);
    const got: Uint8Array[] = [];
    const svc = createAudioServicer(sab, {
      getSink: () => ({
        onPcm: (_id, bytes) => got.push(bytes.slice()),
        onStop: () => {},
      }),
    });

    ctrl[I_OP] = 1; // OPEN
    ctrl[I_A] = AFMT_S16_LE;
    ctrl[I_B] = 48000;
    ctrl[I_C] = 1;
    Atomics.store(ctrl, I_TURN, TURN_SERVICER);
    svc.service();
    expect(Atomics.load(ctrl, I_TURN)).toBe(TURN_WORKER);
    expect(ctrl[I_STATUS]).toBe(0);

    const pcm = new Int16Array(64);
    pcm.fill(1000);
    data.set(new Uint8Array(pcm.buffer));
    ctrl[I_OP] = 2; // WRITE
    ctrl[I_LEN] = pcm.byteLength;
    Atomics.store(ctrl, I_TURN, TURN_SERVICER);
    svc.service();
    expect(ctrl[I_STATUS]).toBe(pcm.byteLength);
    expect(got.length).toBe(1);
    expect(got[0]!.byteLength).toBe(pcm.byteLength);

    svc.close();
  });
});
