// Renderer-owned Web Audio bridge for worker-hosted native programs.
//
// The program side sends a closed value protocol; all AudioContext, node and
// parameter objects stay in this platform module. This keeps app code free of
// browser types while preserving the worker's scheduling semantics.

import { onDesktopPointer, onGlobalKeys, type Dispose } from "./input.ts";
import { ensureAudio } from "./audio.ts";
import { getAudioCtx, getMasterGain } from "./web-audio.ts";

export type AudioBridgeNodeKind = "gain" | "osc" | "src" | "pan" | "convolver" | "compressor";
export type AudioBridgeParam = "gain" | "frequency" | "detune" | "pan" | "playbackRate";
export type AudioBridgeParamMethod =
  | "value"
  | "setValueAtTime"
  | "linearRampToValueAtTime"
  | "exponentialRampToValueAtTime"
  | "setTargetAtTime"
  | "cancelScheduledValues";

export type AudioBridgeOperation =
  | { readonly op: "node"; readonly id: number; readonly kind: AudioBridgeNodeKind }
  | {
      readonly op: "buffer";
      readonly id: number;
      readonly rate: number;
      readonly channels: readonly Float32Array<ArrayBuffer>[];
    }
  | { readonly op: "srcbuf"; readonly id: number; readonly buf: number }
  | { readonly op: "convbuf"; readonly id: number; readonly buf: number }
  | {
      readonly op: "wave";
      readonly id: number;
      readonly real: Float32Array<ArrayBuffer>;
      readonly imag: Float32Array<ArrayBuffer>;
    }
  | { readonly op: "osc-wave"; readonly id: number; readonly wave: number }
  | {
      readonly op: "prop";
      readonly id: number;
      readonly prop: "type" | "loop";
      readonly value: string | boolean;
    }
  | {
      readonly op: "param";
      readonly id: number;
      readonly param: AudioBridgeParam;
      readonly method: AudioBridgeParamMethod;
      readonly args: readonly number[];
    }
  | { readonly op: "connect"; readonly id: number; readonly target: number }
  | {
      readonly op: "connect-param";
      readonly id: number;
      readonly target: number;
      readonly param: AudioBridgeParam;
    }
  | {
      readonly op: "disconnect";
      readonly id: number;
      readonly target?: number;
      readonly param?: AudioBridgeParam;
    }
  | { readonly op: "start"; readonly id: number; readonly when: number | null }
  | { readonly op: "stop"; readonly id: number; readonly when: number | null }
  | { readonly op: "watch-ended"; readonly id: number }
  | { readonly op: "release"; readonly id: number }
  | { readonly op: "resume" };

export interface AudioBridgeTime {
  readonly ctxTime: number;
  readonly state: "running" | "suspended";
}

export interface WineAudioBridge {
  apply(operations: readonly AudioBridgeOperation[]): void;
  decode(id: number, bytes: Uint8Array): Promise<number | null>;
  dispose(): void;
}

export interface AudioBridgeOptions {
  readonly onTime: (time: AudioBridgeTime) => void;
  readonly onEnded: (id: number) => void;
}

function nodeParam(node: AudioNode | undefined, name: AudioBridgeParam): AudioParam | null {
  if (node instanceof GainNode && name === "gain") return node.gain;
  if (node instanceof OscillatorNode && name === "frequency") return node.frequency;
  if (node instanceof OscillatorNode && name === "detune") return node.detune;
  if (node instanceof StereoPannerNode && name === "pan") return node.pan;
  if (node instanceof AudioBufferSourceNode && name === "playbackRate") return node.playbackRate;
  if (node instanceof AudioBufferSourceNode && name === "detune") return node.detune;
  return null;
}

function createNode(context: AudioContext, kind: AudioBridgeNodeKind): AudioNode {
  switch (kind) {
    case "gain":
      return context.createGain();
    case "osc":
      return context.createOscillator();
    case "src":
      return context.createBufferSource();
    case "convolver":
      return context.createConvolver();
    case "compressor":
      return context.createDynamicsCompressor();
    case "pan":
      return typeof context.createStereoPanner === "function"
        ? context.createStereoPanner()
        : context.createGain();
  }
}

export function createWineAudioBridge(options: AudioBridgeOptions): WineAudioBridge {
  const nodes = new Map<number, AudioNode>();
  const buffers = new Map<number, AudioBuffer>();
  const watched = new Set<number>();
  const waves = new Map<number, PeriodicWave>();
  let master: GainNode | null = null;
  let timeTimer: ReturnType<typeof setInterval> | null = null;
  let removeUnlock: Dispose | null = null;

  const postTime = (): void => {
    const context = getAudioCtx();
    if (!context) return;
    options.onTime({
      ctxTime: context.currentTime,
      state: context.state === "running" ? "running" : "suspended",
    });
  };

  const ready = (): AudioContext | null => {
    ensureAudio();
    const context = getAudioCtx();
    if (!context) return null;
    if (!master) {
      master = context.createGain();
      master.connect(getMasterGain() ?? context.destination);
      timeTimer = setInterval(postTime, 1000);
    }
    if (context.state === "suspended" && !removeUnlock) {
      const unlock = (): void => {
        void context.resume().then(postTime);
        removeUnlock?.();
        removeUnlock = null;
      };
      const pointer = onDesktopPointer((sample) => {
        if (sample.phase === "down") unlock();
      });
      const keys = onGlobalKeys(() => {
        unlock();
      });
      removeUnlock = () => {
        pointer();
        keys();
      };
    }
    return context;
  };

  const dispose = (): void => {
    removeUnlock?.();
    removeUnlock = null;
    if (timeTimer) clearInterval(timeTimer);
    timeTimer = null;
    try {
      master?.disconnect();
    } catch {
      // The browser may have already disconnected the graph during teardown.
    }
    master = null;
    nodes.clear();
    buffers.clear();
    waves.clear();
    watched.clear();
  };

  const apply = (operations: readonly AudioBridgeOperation[]): void => {
    const context = ready();
    if (!context || !master) return;
    for (const operation of operations) {
      try {
        switch (operation.op) {
          case "node": {
            const node = createNode(context, operation.kind);
            nodes.set(operation.id, node);
            if (node instanceof AudioScheduledSourceNode) {
              node.onended = () => {
                // A source plays once, so it is done. Its buffer may be
                // shared (a synth's noise for every drum hit): the worker
                // releases buffers when it drops them.
                nodes.delete(operation.id);
                if (watched.delete(operation.id)) options.onEnded(operation.id);
              };
            }
            break;
          }
          case "buffer": {
            if (!operation.channels.length || !operation.channels[0]?.length) break;
            const buffer = context.createBuffer(
              operation.channels.length,
              operation.channels[0].length,
              operation.rate,
            );
            operation.channels.forEach((channel, index) => {
              buffer.copyToChannel(channel, index);
            });
            buffers.set(operation.id, buffer);
            break;
          }
          case "srcbuf": {
            const source = nodes.get(operation.id);
            const buffer = buffers.get(operation.buf);
            if (source instanceof AudioBufferSourceNode && buffer) source.buffer = buffer;
            break;
          }
          case "convbuf": {
            const convolver = nodes.get(operation.id);
            const buffer = buffers.get(operation.buf);
            if (convolver instanceof ConvolverNode && buffer) convolver.buffer = buffer;
            break;
          }
          case "wave":
            waves.set(operation.id, context.createPeriodicWave(operation.real, operation.imag));
            break;
          case "osc-wave": {
            const oscillator = nodes.get(operation.id);
            const wave = waves.get(operation.wave);
            if (oscillator instanceof OscillatorNode && wave) oscillator.setPeriodicWave(wave);
            break;
          }
          case "prop": {
            const node = nodes.get(operation.id);
            if (node instanceof OscillatorNode && operation.prop === "type") {
              if (
                operation.value === "sine" ||
                operation.value === "square" ||
                operation.value === "sawtooth" ||
                operation.value === "triangle"
              ) {
                node.type = operation.value;
              }
            } else if (node instanceof AudioBufferSourceNode && operation.prop === "loop") {
              node.loop = operation.value === true;
            }
            break;
          }
          case "param": {
            const parameter = nodeParam(nodes.get(operation.id), operation.param);
            if (!parameter) break;
            if (operation.method === "value") parameter.value = operation.args[0] ?? 0;
            else if (operation.method === "setValueAtTime") {
              parameter.setValueAtTime(operation.args[0] ?? 0, operation.args[1] ?? 0);
            } else if (operation.method === "linearRampToValueAtTime") {
              parameter.linearRampToValueAtTime(operation.args[0] ?? 0, operation.args[1] ?? 0);
            } else if (operation.method === "exponentialRampToValueAtTime") {
              parameter.exponentialRampToValueAtTime(
                Math.max(1e-4, operation.args[0] ?? 0),
                operation.args[1] ?? 0,
              );
            } else if (operation.method === "setTargetAtTime") {
              parameter.setTargetAtTime(
                operation.args[0] ?? 0,
                operation.args[1] ?? 0,
                Math.max(1e-4, operation.args[2] ?? 0),
              );
            } else {
              parameter.cancelScheduledValues(operation.args[0] ?? 0);
            }
            break;
          }
          case "connect": {
            const from = nodes.get(operation.id);
            const to = operation.target === 0 ? master : nodes.get(operation.target);
            if (from && to) from.connect(to);
            break;
          }
          case "connect-param": {
            const from = nodes.get(operation.id);
            const to = nodeParam(nodes.get(operation.target), operation.param);
            if (from && to) from.connect(to);
            break;
          }
          case "disconnect": {
            // A disconnected node may be connected again (a synth rebinds its
            // output), so it stays until the worker releases it.
            const from = nodes.get(operation.id);
            if (!from) break;
            if (operation.target === undefined) {
              from.disconnect();
              break;
            }
            const node = operation.target === 0 ? master : nodes.get(operation.target);
            if (!node) break;
            const parameter = operation.param ? nodeParam(node, operation.param) : null;
            if (parameter) from.disconnect(parameter);
            else if (!operation.param) from.disconnect(node);
            break;
          }
          case "release":
            nodes.delete(operation.id);
            buffers.delete(operation.id);
            waves.delete(operation.id);
            watched.delete(operation.id);
            break;
          case "start": {
            const source = nodes.get(operation.id);
            if (source instanceof AudioScheduledSourceNode) {
              if (operation.when === null) source.start();
              else source.start(Math.max(0, operation.when));
            }
            break;
          }
          case "stop": {
            const source = nodes.get(operation.id);
            if (source instanceof AudioScheduledSourceNode) {
              if (operation.when === null) source.stop();
              else source.stop(Math.max(0, operation.when));
            }
            break;
          }
          case "watch-ended":
            watched.add(operation.id);
            break;
          case "resume":
            void context.resume();
            break;
        }
      } catch (error) {
        console.warn("[wine] audio op failed:", operation.op, error);
      }
    }
    postTime();
  };

  return {
    apply,
    async decode(id, bytes) {
      const context = ready();
      if (!context) return null;
      try {
        const buffer = await context.decodeAudioData(bytes.slice().buffer);
        buffers.set(id, buffer);
        return buffer.duration;
      } catch {
        return null;
      }
    },
    dispose,
  };
}
