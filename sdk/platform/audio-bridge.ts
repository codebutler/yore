// Renderer-owned Web Audio bridge for worker-hosted native programs.
//
// The program side sends a closed value protocol; all AudioContext, node and
// parameter objects stay in this platform module. This keeps app code free of
// browser types while preserving the worker's scheduling semantics.

import { onDesktopPointer, onGlobalKeys, type Dispose } from "./input.ts";
import { ensureAudio } from "./audio.ts";
import { getAudioCtx, getMasterGain } from "./web-audio.ts";

export type AudioBridgeNodeKind = "gain" | "osc" | "src" | "pan";
export type AudioBridgeParam = "gain" | "frequency" | "pan" | "playbackRate";
export type AudioBridgeParamMethod =
  | "value"
  | "setValueAtTime"
  | "linearRampToValueAtTime"
  | "exponentialRampToValueAtTime"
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
  | { readonly op: "disconnect"; readonly id: number }
  | { readonly op: "start"; readonly id: number; readonly when: number | null }
  | { readonly op: "stop"; readonly id: number; readonly when: number | null }
  | { readonly op: "watch-ended"; readonly id: number }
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
  if (node instanceof StereoPannerNode && name === "pan") return node.pan;
  if (node instanceof AudioBufferSourceNode && name === "playbackRate") return node.playbackRate;
  return null;
}

export function createWineAudioBridge(options: AudioBridgeOptions): WineAudioBridge {
  const nodes = new Map<number, AudioNode>();
  const buffers = new Map<number, AudioBuffer>();
  const watched = new Set<number>();
  const sourceBuffers = new Map<number, number>();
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
    watched.clear();
    sourceBuffers.clear();
  };

  const apply = (operations: readonly AudioBridgeOperation[]): void => {
    const context = ready();
    if (!context || !master) return;
    for (const operation of operations) {
      try {
        switch (operation.op) {
          case "node": {
            const node =
              operation.kind === "gain"
                ? context.createGain()
                : operation.kind === "osc"
                  ? context.createOscillator()
                  : operation.kind === "src"
                    ? context.createBufferSource()
                    : typeof context.createStereoPanner === "function"
                      ? context.createStereoPanner()
                      : context.createGain();
            nodes.set(operation.id, node);
            if (node instanceof AudioScheduledSourceNode) {
              node.onended = () => {
                nodes.delete(operation.id);
                const bufferId = sourceBuffers.get(operation.id);
                sourceBuffers.delete(operation.id);
                if (bufferId !== undefined) buffers.delete(bufferId);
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
            if (source instanceof AudioBufferSourceNode && buffer) {
              source.buffer = buffer;
              sourceBuffers.set(operation.id, operation.buf);
            }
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
          case "disconnect":
            nodes.get(operation.id)?.disconnect();
            nodes.delete(operation.id);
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
