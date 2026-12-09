import { fixturePromise } from "../../../sdk/std/testing/promise.ts";
import { required as requiredFixtureValue } from "../../../sdk/std/testing/required.ts";
// audio.test.ts — the worker-side WebAudio proxy (issue #594 phase 3):
// asserts the exact op stream the vendored audio code's calls serialize to,
// since the main-thread shell replays it verbatim on the real context.

import { describe, expect, test } from "bun:test";
import { createWorkerAudio } from "./audio.ts";
import type { AudioOp, WorkerToMain } from "./protocol.ts";

interface Posted {
  msg: WorkerToMain;
  transfer: Transferable[];
}

function harness() {
  const posted: Posted[] = [];
  const audio = createWorkerAudio((msg, transfer) =>
    posted.push({ msg, transfer: transfer ?? [] }),
  );
  const AC = audio.AudioContextClass;
  const flush = () =>
    new Promise<void>((r) => {
      queueMicrotask(() => {
        r();
      });
    });
  const ops = (): AudioOp[] =>
    posted.flatMap(({ msg }) => (msg.type === "audio-ops" ? msg.ops : []));
  return { posted, audio, AC, flush, ops };
}

describe("worker audio proxy", () => {
  test("beep graph serializes in order, batched into one message", async () => {
    const { posted, AC, flush, ops } = harness();
    const ac = new AC({ sampleRate: 44100 });
    // The host-imports Beep path: resume → osc + gain → params → wiring → play.
    void ac.resume();
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = "square";
    gain.gain.setValueAtTime(0.0001, ac.currentTime);
    osc.connect(gain);
    gain.connect((ac as { destination: unknown }).destination);
    osc.start(0);
    osc.stop(0.13);
    await flush();

    expect(posted.length).toBe(1); // one microtask batch
    const o = ops();
    expect(o.map((x) => x.op)).toEqual([
      "resume",
      "node",
      "node",
      "prop",
      "param",
      "connect",
      "connect",
      "start",
      "stop",
    ]);
    // gain.connect(destination) targets the main-side master (0).
    const conns = o.filter((x) => x.op === "connect");
    expect(conns[0]).toMatchObject({ id: osc.id, target: gain.id });
    expect(conns[1]).toMatchObject({ id: gain.id, target: 0 });
  });

  test("currentTime is 0 until the first sync, then tracks it", () => {
    return fixturePromise(() => {
      const { AC, audio } = harness();
      const ac = new AC();
      expect(ac.currentTime).toBe(0);
      audio.onTime(12.5, "running");
      expect(ac.currentTime).toBeGreaterThanOrEqual(12.5);
      expect(ac.currentTime).toBeLessThan(13.5);
      expect(ac.state).toBe("running");
    });
  });

  test("buffer uploads once, when first attached to a source", async () => {
    const { AC, flush, ops } = harness();
    const ac = new AC();
    const buf = ac.createBuffer(1, 4, 22050);
    buf.getChannelData(0).set([0.1, 0.2, 0.3, 0.4]);
    expect(buf.duration).toBeCloseTo(4 / 22050);
    await flush();
    expect(ops().some((o) => o.op === "buffer")).toBe(false); // nothing yet

    const src = ac.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    src.start();
    await flush();
    const o = ops();
    const up = o.find((x) => x.op === "buffer");
    expect(up).toMatchObject({ rate: 22050 });
    // (No real postMessage here, so the channel data isn't detached — assert
    // the payload carries the written samples.)
    if (up?.op === "buffer") {
      expect(up.channels.length).toBe(1);
      expect(up.channels[0].length).toBe(4);
      expect(up.channels[0][2]).toBeCloseTo(0.3);
    }
    expect(o.find((x) => x.op === "srcbuf")).toBeTruthy();
    expect(o.find((x) => x.op === "prop" && x.prop === "loop")).toMatchObject({ value: true });
    expect(o.find((x) => x.op === "start")).toMatchObject({ when: null });

    // A second source on the same buffer must NOT re-upload.
    const src2 = ac.createBufferSource();
    src2.buffer = buf;
    await flush();
    expect(ops().filter((x) => x.op === "buffer").length).toBe(1);
  });

  test("decodeAudioData round-trips through main", async () => {
    const { posted, AC, audio } = harness();
    const ac = new AC();
    const p = ac.decodeAudioData(new Uint8Array([1, 2, 3]).buffer);
    const decode = posted.find(({ msg }) => msg.type === "audio-decode");
    expect(decode).toBeTruthy();
    const message = requiredFixtureValue(
      decode,
      "decodeAudioData round-trips through main requires decode",
    ).msg;
    if (message.type !== "audio-decode")
      throw new Error("Expected the captured audio decode request");
    const id = message.id;
    audio.onDecoded(id, true, 1.25);
    const buf = await p;
    expect(buf.duration).toBe(1.25);
  });

  test("decode failure rejects", async () => {
    const { posted, AC, audio } = harness();
    const ac = new AC();
    const p = ac.decodeAudioData(new ArrayBuffer(2));
    const decode = requiredFixtureValue(
      posted.find(({ msg }) => msg.type === "audio-decode"),
      'decode failure rejects requires posted.find(({ msg }) => msg.type === "audio-decode")',
    );
    const id = decode.msg.type === "audio-decode" ? decode.msg.id : -1;
    audio.onDecoded(id, false, 0);
    expect(p).rejects.toThrow("decodeAudioData failed");
    await Promise.resolve();
  });

  test("onended: watch op emitted, callback fires on the reply", async () => {
    const { AC, audio, flush, ops } = harness();
    const ac = new AC();
    const osc = ac.createOscillator();
    let ended = 0;
    osc.onended = () => ended++;
    await flush();
    const watch = ops().find((o) => o.op === "watch-ended");
    expect(watch).toMatchObject({ id: osc.id });
    audio.onEnded(osc.id);
    expect(ended).toBe(1);
    audio.onEnded(osc.id); // one-shot — a second reply is ignored
    expect(ended).toBe(1);
  });

  // TinySynth's graph: an LFO into each voice's detune, FM into a gain's
  // param, a periodic wave, a reverb convolver, and a compressor it rebinds.
  test("synth graph: param connections, waves, convolver, compressor", async () => {
    const { AC, flush, ops } = harness();
    const ac = new AC({ sampleRate: 44100 });
    const lfo = ac.createOscillator();
    const voice = ac.createOscillator();
    const mod = ac.createGain();
    lfo.connect(mod);
    mod.connect(voice.detune);
    mod.disconnect(voice.detune);
    voice.detune.setTargetAtTime(0, 1, 0.05);
    const wave = ac.createPeriodicWave(new Float32Array(3), Float32Array.from([0, 1, 0.5]));
    voice.setPeriodicWave(wave);
    const conv = ac.createConvolver();
    const ir = ac.createBuffer(2, 4, 44100);
    conv.buffer = ir;
    const comp = ac.createDynamicsCompressor();
    const master = ac.createGain();
    comp.connect(master);
    comp.disconnect();
    comp.connect(master);
    await flush();
    const o = ops();
    expect(o).toContainEqual({
      op: "connect-param",
      id: mod.id,
      target: voice.id,
      param: "detune",
    });
    expect(o).toContainEqual({
      op: "disconnect",
      id: mod.id,
      target: voice.id,
      param: "detune",
    });
    expect(o).toContainEqual({
      op: "param",
      id: voice.id,
      param: "detune",
      method: "setTargetAtTime",
      args: [0, 1, 0.05],
    });
    const waveOp = o.find((x) => x.op === "wave");
    expect(waveOp && "imag" in waveOp ? Array.from(waveOp.imag) : null).toEqual([0, 1, 0.5]);
    expect(o).toContainEqual({ op: "osc-wave", id: voice.id, wave: wave.id });
    expect(o.filter((x) => x.op === "node").map((x) => ("kind" in x ? x.kind : ""))).toEqual([
      "osc",
      "osc",
      "gain",
      "convolver",
      "compressor",
      "gain",
    ]);
    expect(o).toContainEqual({ op: "convbuf", id: conv.id, buf: ir.id });
    // A disconnect with no target is not the end of the node: it connects again.
    expect(o.filter((x) => x.op === "connect" && x.id === comp.id)).toHaveLength(2);
    expect(o.some((x) => x.op === "release")).toBe(false);
  });

  // The main side keeps nodes, buffers and waves until the worker drops them.
  // (bun test never runs FinalizationRegistry callbacks, so the test
  // collects by hand.)
  test("a collected node, buffer or wave is released on the main side", async () => {
    const registered = new Map<object, number>();
    let collect = (_id: number): void => {};
    const posted: WorkerToMain[] = [];
    const audio = createWorkerAudio(
      (msg) => posted.push(msg),
      (release) => {
        collect = release;
        return {
          register: (target, id) => {
            registered.set(target, id);
          },
        };
      },
    );
    const ac = new audio.AudioContextClass({ sampleRate: 44100 });
    const gain = ac.createGain();
    const buffer = ac.createBuffer(1, 4, 44100);
    const wave = ac.createPeriodicWave([0, 0], [0, 1]);
    const byNumber = (a: number, b: number): number => a - b;
    expect([...registered.values()].sort(byNumber)).toEqual(
      [gain.id, buffer.id, wave.id].sort(byNumber),
    );
    collect(buffer.id);
    await Promise.resolve();
    const ops = posted.flatMap((msg) => (msg.type === "audio-ops" ? msg.ops : []));
    expect(ops.at(-1)).toEqual({ op: "release", id: buffer.id });
  });
});
