// v86-audio-bridge.ts — host half of the Machines v86 audio path (#727).
//
// v86's SB16 + PC-speaker DEVICES are fully emulated in the worker, but its
// own SpeakerAdapter is a no-op there (`typeof window === "undefined"`), so
// every dac-*/pcspeaker-* bus event historically vanished — audio was a
// documented v1 limitation. This bridge is the main-thread half of a bus
// mirror: the worker taps those events and posts them here; this side plays
// them on pc's shared AudioContext (js/audio.ts — master gain, so the
// desktop's volume/mute apply) and posts the pull-model requests back.
//
// Two voices:
//  - SB16 DAC: "dac-send-data" delivers [left, right] Float32Array blocks at
//    the rate announced by "dac-tell-sampling-rate". Scheduling is a gapless
//    running cursor of AudioBufferSourceNodes (the js/wasm-worker/
//    audio-bridge.ts pattern). The SB16's DMA pump is PULL-model: it only
//    transfers the next block when the adapter asks ("dac-request-data" →
//    dac_handle_request → dma_transfer_next), so while the DAC is enabled we
//    request more whenever the scheduled lead runs low — without it guest
//    audio stalls after the first block and the driver waits forever on a
//    DMA IRQ.
//  - PC speaker: a square OscillatorNode driven by the PIT ("pcspeaker-update"
//    [mode, reload] → 1193182/reload Hz), gated by port 61h
//    ("pcspeaker-enable"/"disable"). This is the console bell + DOS beeps.
//
// Pumping is paced like v86's AudioWorklet SpeakerAdapter, not its greedy
// ScriptProcessor fill-to-200ms path: a small lead, at most one in-flight
// request, and the next pull deferred by the block duration (realtime) unless
// we're critically underrunning. Greedy fill-ahead + dma_autoinit re-queues
// the same guest wave buffer onto the AudioContext timeline — a ~22ms XP UI
// click scheduled into a 200ms lead plays ~9 times even after the guest
// pauses. On dac-disable we also stop not-yet-finished source nodes so any
// already-queued copies go silent.
//
// Deliberately skipped (v1): the SB16 mixer volume registers ("mixer-*"
// events) — output rides the master gain at unity, like v86's ScriptProcessor
// fallback. Snapshot restores replay "dac-enable"/"dac-disable" from
// set_state, so a restored guest resumes cleanly.
//
// DOM-typed driver file (AudioContext) — registered in tsconfig.drivers.json.

import { ensureAudio, getAudioCtx, getMasterGain } from "../../../audio.ts";

// Persistent instrumentation (CLAUDE.md's debugging rule, the mouse-debug.ts
// shape): flip localStorage["yore.machines.audioDebug"]="1" and the bridge
// narrates every state transition — speaker gate/freq, DAC enable/rate,
// scheduled blocks (sampled) — prefixed [machines-audio], so "no sound in the
// guest" is diagnosable from pasted log lines (and assertable by the e2e).
function audioDbg(): (...args: unknown[]) => void {
  let on = false;
  try {
    on = localStorage.getItem("yore.machines.audioDebug") === "1";
  } catch {
    /* storage unavailable — leave the instrumentation off */
  }
  if (!on) return () => {};
  return (...args: unknown[]) => console.log("[machines-audio]", ...args);
}

/** PIT input clock (Hz) — 1.193182 MHz, the constant since the 5150. */
const PIT_HZ = 1193181.666;
/**
 * Target scheduled lead (s). Kept small on purpose: with SB16 dma_autoinit a
 * short UI WAV is re-pulled until this much audio is queued, so a 200ms lead
 * turns a ~22ms XP click into ~9 plays. ~60ms cushions boot jank without
 * fitting many click periods.
 */
const LEAD_S = 0.045;
/** Pull immediately (no realtime delay) when lead falls below this (s). */
const CRITICAL_S = 0.015;
/** First-block / underrun scheduling latency pad (s). */
const PAD_S = 0.02;
/**
 * If the SB16 has nothing to send (DMA idle), no dac-send-data arrives to
 * clear the in-flight bit — drop it after this so a later ended/enable can
 * ask again without spinning a tight poll loop.
 */
const PENDING_MS = 100;
/** PC-speaker loudness into the master gain (the real thing was piercing). */
const SPEAKER_GAIN = 0.12;

export interface V86AudioBridge {
  /** worker → host: one mirrored bus event */
  deliver(ev: string, data: unknown): void;
  /** diagnostics for tests/debug: blocks scheduled + speaker updates seen */
  readonly stats: { dacBlocks: number; speakerUpdates: number; dacRequests: number };
  destroy(): void;
}

/** `post` sends a bus event back into the worker's emulator
 *  (`{type:"audio-send", ev, data}` → `bus.send(ev, data)`). */
export function createAudioBridge(post: { postMessage(msg: unknown): void }): V86AudioBridge {
  const dbg = audioDbg();
  let destroyed = false;
  let sampleRate = 22050; // SB16 default until dac-tell-sampling-rate
  let cursor = 0; // next DAC block start, in AudioContext time
  let dacEnabled = false;
  /** At most one outstanding dac-request-data (prevents autoinit over-pull). */
  let pending = false;
  let pendingTimer: ReturnType<typeof setTimeout> | null = null;
  /** In-flight DAC sources with their AudioContext start time. */
  const liveSources = new Map<AudioBufferSourceNode, number>();

  // Lazy node graph — built on the first audible event so a silent guest
  // never touches the AudioContext (and ensureAudio()'s pre-gesture suspend
  // covers autoplay policy: the VM canvas click that focuses the guest is
  // the unlock).
  let out: GainNode | null = null;
  let osc: OscillatorNode | null = null;
  let oscGain: GainNode | null = null;
  let speakerOn = false; // port 61h gate bit
  let speakerMode = 3; // PIT counter-2 mode; 3 = square-wave tone
  let speakerFreq = 440; // last PIT-programmed frequency
  const stats = { dacBlocks: 0, speakerUpdates: 0, dacRequests: 0 };

  function graph(): { ctx: AudioContext; out: GainNode } | null {
    ensureAudio();
    const ctx = getAudioCtx();
    const master = getMasterGain();
    if (!ctx || !master) return null;
    if (!out) {
      out = ctx.createGain();
      out.connect(master);
    }
    return { ctx, out };
  }

  function speakerGraph(): { ctx: AudioContext; gain: GainNode } | null {
    const g = graph();
    if (!g) return null;
    if (!osc) {
      osc = g.ctx.createOscillator();
      osc.type = "square";
      oscGain = g.ctx.createGain();
      oscGain.gain.value = 0;
      osc.connect(oscGain);
      oscGain.connect(g.out);
      osc.start();
    }
    return { ctx: g.ctx, gain: oscGain as GainNode };
  }

  // Audible = gate on AND the PIT is in square-wave mode with a sane rate.
  // Frequency + mode arrive on their own event and may precede or follow the
  // gate — recompute from state on every change.
  function applySpeaker() {
    const audible = speakerOn && speakerMode === 3 && speakerFreq >= 20 && speakerFreq < 20000;
    dbg(
      `pcspeaker ${audible ? "ON" : "off"} gate=${speakerOn} mode=${speakerMode} freq=${Math.round(speakerFreq)}`,
    );
    if (!audible && !osc) return; // stay off the AudioContext until needed
    const s = speakerGraph();
    if (!s || !osc) return;
    if (audible) osc.frequency.value = speakerFreq;
    s.gain.gain.value = audible ? SPEAKER_GAIN : 0;
  }

  function clearPendingTimer() {
    if (pendingTimer) clearTimeout(pendingTimer);
    pendingTimer = null;
  }

  function leadS(ctx: AudioContext): number {
    return cursor - ctx.currentTime;
  }

  /**
   * Drop DAC sources that have not started yet (autoinit copies queued ahead
   * of the playhead). Leave the currently-playing block alone so a real click
   * isn't cut off mid-sample; rewind `cursor` to the end of what remains.
   */
  function dropFutureDac() {
    const ctx = getAudioCtx();
    const now = ctx?.currentTime ?? 0;
    let keepEnd = now;
    for (const [src, at] of liveSources) {
      if (at > now + 0.0005) {
        try {
          src.stop();
        } catch {
          /* already stopped */
        }
        try {
          src.disconnect();
        } catch {
          /* already disconnected */
        }
        liveSources.delete(src);
      } else {
        const dur = src.buffer?.duration ?? 0;
        keepEnd = Math.max(keepEnd, at + dur);
      }
    }
    cursor = keepEnd;
  }

  /** Tear down every DAC source (destroy path). */
  function dropAllDac() {
    for (const [src] of liveSources) {
      try {
        src.stop();
      } catch {
        /* already stopped */
      }
      try {
        src.disconnect();
      } catch {
        /* already disconnected */
      }
    }
    liveSources.clear();
    const ctx = getAudioCtx();
    if (ctx) cursor = ctx.currentTime;
  }

  /** Ask the SB16 for another DMA block when the scheduled lead is thin. */
  function pump() {
    if (destroyed || !dacEnabled || pending) return;
    const ctx = getAudioCtx();
    // No context yet (pre-gesture): still request so the guest's DMA IRQ
    // path keeps moving; schedule() is a no-op until ensureAudio unlocks.
    if (ctx && leadS(ctx) >= LEAD_S) return;
    pending = true;
    stats.dacRequests++;
    clearPendingTimer();
    pendingTimer = setTimeout(() => {
      // SB16 had nothing to send (DMA idle / paused). Drop the bit so a later
      // ended/enable can ask again — don't tight-loop request here.
      pending = false;
      pendingTimer = null;
      dbg("dac request timed out (no dac-send-data)");
    }, PENDING_MS);
    dbg(
      `dac request #${stats.dacRequests}` +
        (ctx ? ` lead=${leadS(ctx).toFixed(3)}s` : " (no AudioContext yet)"),
    );
    post.postMessage({ type: "audio-send", ev: "dac-request-data", data: undefined });
  }

  // Fire-and-forget. Callbacks no-op once destroyed/disabled.
  function schedulePump(delayMs: number) {
    setTimeout(() => {
      if (!destroyed && dacEnabled) pump();
    }, delayMs);
  }

  /**
   * After a block arrives: urgent refill only when critically low; otherwise
   * pace the next pull at roughly realtime (block duration) so dma_autoinit
   * cannot dump many copies of a short click into the timeline in one burst.
   */
  function requestMore(chunkS: number) {
    const ctx = getAudioCtx();
    if (!ctx) {
      schedulePump(Math.max(8, chunkS * 1000));
      return;
    }
    const L = leadS(ctx);
    if (L >= LEAD_S) return;
    if (L < CRITICAL_S) {
      schedulePump(0);
      return;
    }
    schedulePump(Math.max(0, chunkS * 1000));
  }

  // structured-clone delivery guarantees plain ArrayBuffer backing (never SAB)
  function schedule(left: Float32Array<ArrayBuffer>, right: Float32Array<ArrayBuffer>) {
    const g = graph();
    if (!g || !left.length) return 0;
    const buf = g.ctx.createBuffer(2, left.length, sampleRate);
    buf.copyToChannel(left, 0);
    buf.copyToChannel(right.length === left.length ? right : left, 1);
    const src = g.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(g.out);
    // Consumption-driven pull (worklet/lb "ended" / process-low watermark).
    src.addEventListener("ended", () => {
      liveSources.delete(src);
      if (!destroyed && dacEnabled) pump();
    });

    const now = g.ctx.currentTime;
    const chunkS = buf.duration;
    if (cursor < now) {
      // Underrun: snap to now+pad and urgently refill. (Don't invent a long
      // virtual-silence lead — that just schedules more autoinit copies.)
      cursor = now + PAD_S;
      dbg(`dac underrun — cursor reset, chunk=${chunkS.toFixed(3)}s`);
    }

    const at = Math.max(cursor, now + PAD_S);
    liveSources.set(src, at);
    src.start(at);
    cursor = at + chunkS;
    stats.dacBlocks++;
    dbg(
      `dac block #${stats.dacBlocks} ${left.length} frames @${sampleRate}Hz` +
        ` chunk=${chunkS.toFixed(3)}s lead=${leadS(g.ctx).toFixed(3)}s`,
    );
    return chunkS;
  }

  // The SB16 sent "speaker-confirm-initialized" at construction (before this
  // bridge attached) and resets its mixer when an adapter announces itself.
  post.postMessage({ type: "audio-send", ev: "speaker-has-initialized", data: undefined });

  return {
    stats,
    deliver(ev, data) {
      if (destroyed) return;
      switch (ev) {
        case "dac-tell-sampling-rate":
          sampleRate = Math.max(8000, Number(data) || 22050);
          dbg(`dac sampling rate ${sampleRate}`);
          break;
        case "dac-enable":
          dbg("dac ENABLE (pump on)");
          dacEnabled = true;
          pending = false;
          clearPendingTimer();
          pump();
          break;
        case "dac-disable": {
          const now = getAudioCtx()?.currentTime ?? 0;
          let future = 0;
          for (const at of liveSources.values()) if (at > now) future++;
          dbg(`dac disable (pump off) — drop ${future}/${liveSources.size} future source(s)`);
          dacEnabled = false;
          pending = false;
          clearPendingTimer();
          // Guest paused the DSP — anything queued past "now" is almost
          // certainly autoinit re-copies of the just-finished sound.
          dropFutureDac();
          break;
        }
        case "dac-send-data": {
          const [l, r] = data as [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>];
          pending = false;
          clearPendingTimer();
          const chunkS = schedule(l, r);
          requestMore(chunkS || 1 / sampleRate);
          break;
        }
        case "pcspeaker-enable":
          speakerOn = true;
          applySpeaker();
          break;
        case "pcspeaker-disable":
          speakerOn = false;
          applySpeaker();
          break;
        case "pcspeaker-update": {
          const [mode, reload] = data as [number, number];
          stats.speakerUpdates++;
          speakerMode = mode;
          speakerFreq = PIT_HZ / (reload || 65536); // reload 0 = 65536
          applySpeaker();
          break;
        }
      }
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      dacEnabled = false;
      pending = false;
      clearPendingTimer();
      dropAllDac();
      try {
        osc?.stop();
      } catch {
        /* already stopped */
      }
      osc?.disconnect();
      oscGain?.disconnect();
      out?.disconnect();
      osc = oscGain = out = null;
    },
  };
}
