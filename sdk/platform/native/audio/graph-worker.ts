import { bindMidiSynthFactory } from "../../midi-synth.ts";
import { fluidSynthFactory } from "../../vendors/fluid-synth.ts";
// One worker owns one Web Audio graph and every worklet/port created by it.
// No Node APIs, native addons or device callbacks run here.
import {
  BaseAudioContext,
  AudioWorkletNode,
} from "../../../../vendor/web-audio-core/web-audio-core.mjs";
import { bindWebAudioGraph, webAudioHost } from "../../web-audio.ts";
import { bindAudioGraphHost } from "../../audio.ts";
import { bindAudioAssets } from "../../audio-assets.ts";
import { bindRuntimeBundles } from "../../vendors/runtime-bundle.ts";
import { openAudioDecoder } from "./decoder.ts";
import { nativeAudioAssets } from "./assets.ts";
import type { AudioTaskDefinition } from "../../audio-task.ts";

const scope = self as unknown as {
  onmessage: ((event: MessageEvent) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
};
type Graph = InstanceType<typeof BaseAudioContext> & {
  resume(): Promise<void>;
  baseLatency: number;
  outputLatency: number;
  _createMessageChannel(): MessageChannel;
  _readModule(url: string): Promise<string>;
  _evaluateWorkletModule(code: string, bindings: Record<string, unknown>): void;
};
let graph: Graph | null = null;
let task: AudioTaskDefinition | null = null;
let closed = false;
let root: URL;
const lifetime = new AbortController();
const channels = new Set<MessageChannel>();
const releases: (() => void)[] = [];
const bundles = new Map<string, Promise<void>>();
const workletGlobal: Record<string, unknown> = Object.create(globalThis);
let read: ReturnType<typeof nativeAudioAssets>;

function decode(
  bytes: ArrayBuffer,
  success?: (buffer: unknown) => void,
  failure?: (error: unknown) => void,
) {
  const result = Promise.resolve().then(() => {
    const decoder = openAudioDecoder(new Uint8Array(bytes));
    try {
      const blocks: Float32Array[][] = [];
      let frames = 0;
      for (;;) {
        const block = decoder.read(8192);
        if (!block[0]?.length) break;
        frames += block[0].length;
        if (frames > decoder.sampleRate * 120)
          throw new Error("Sample exceeds two minute decode limit");
        blocks.push(block);
      }
      const buffer = graph!.createBuffer(decoder.channels, frames, decoder.sampleRate);
      let offset = 0;
      for (const block of blocks) {
        const firstChannel = block[0];
        if (!firstChannel) throw new Error("Audio decoder returned a block without channels");
        block.forEach((channel, c) => buffer.copyToChannel(channel, c, offset));
        offset += firstChannel.length;
      }
      return buffer;
    } finally {
      decoder.close();
    }
  });
  if (success || failure) void result.then(success, failure);
  return result;
}
async function open(module: string, options: unknown, repository: string) {
  root = new URL(repository.endsWith("/") ? repository : repository + "/");
  const assets = nativeAudioAssets(root.href);
  read = (url, signal) => assets(url, signal ?? lifetime.signal);
  graph = new BaseAudioContext(48000, 2) as Graph;
  graph.decodeAudioData = decode;
  graph.resume = async () => {};
  graph.baseLatency = 0;
  graph.outputLatency = 0;
  graph._state = "running";
  graph._createMessageChannel = () => {
    const channel = new MessageChannel();
    channels.add(channel);
    return channel;
  };
  graph._readModule = async (url: string) => new TextDecoder().decode(await read(url));
  graph._evaluateWorkletModule = (code: string, bindings: Record<string, unknown>) => {
    // Modules share a worklet realm; hide Node compatibility globals from the
    // existing Emscripten browser/worklet loader without modifying its bytes.
    Object.defineProperties(workletGlobal, Object.getOwnPropertyDescriptors(bindings));
    Object.assign(workletGlobal, {
      AudioWorkletGlobalScope: workletGlobal,
      globalThis: workletGlobal,
      self: workletGlobal,
      process: undefined,
      require: undefined,
      module: undefined,
      exports: undefined,
    });
    new Function(
      "_s",
      'with(_s){return (function(){"use strict";\n' + code + "\n}).call(undefined)}",
    )(workletGlobal);
  };
  const master = graph.createGain();
  master.connect(graph.destination);
  releases.push(bindWebAudioGraph(graph as unknown as AudioContext, master));
  releases.push(bindAudioGraphHost(webAudioHost));
  releases.push(bindMidiSynthFactory(fluidSynthFactory));
  releases.push(bindAudioAssets(read));
  releases.push(
    bindRuntimeBundles((url) => {
      let pending = bundles.get(url);
      if (!pending) {
        pending = (async () => {
          const code = new TextDecoder().decode(await read(url));
          new Function(
            "AudioWorkletNode",
            "AudioBuffer",
            "window",
            "process",
            "require",
            "module",
            "exports",
            code,
          ).call(
            globalThis,
            AudioWorkletNode,
            graph!.createBuffer(1, 1, 48000).constructor,
            globalThis,
          );
        })();
        bundles.set(url, pending);
      }
      return pending;
    }),
  );
  const target = new URL(module);
  if (!target.href.startsWith(root.href) || !target.pathname.endsWith(".ts"))
    throw new Error("Audio task outside checkout");
  const factory = await import(target.href);
  task = await factory.create(options);
  master.gain.value = 1; // The selected output host owns desktop volume/mute.
}
async function dispose() {
  if (closed) return;
  closed = true;
  const errors: unknown[] = [];
  try {
    await task?.dispose();
  } catch (error) {
    errors.push(error);
  }
  task = null;
  for (const channel of channels) {
    channel.port1.close();
    channel.port2.close();
  }
  channels.clear();
  for (const release of releases.reverse()) {
    try {
      release();
    } catch (error) {
      errors.push(error);
    }
  }
  graph = null;
  bundles.clear();
  if (errors.length) throw new AggregateError(errors, "Audio graph shutdown failed");
}
let chain = Promise.resolve();
scope.onmessage = ({ data }) => {
  if (data.operation === "close" || data.operation === "cancel")
    lifetime.abort(new DOMException("Audio graph closed", "AbortError"));
  if (data.operation === "cancel") return;
  chain = chain.then(async () => {
    try {
      let result: unknown;
      let transfer: Transferable[] = [];
      if (data.operation === "open") await open(data.module, data.options, data.repository);
      else if (data.operation === "close") await dispose();
      else {
        if (closed || !task) throw new Error("Audio graph unavailable");
        if (data.operation === "call") result = await task.call(data.method, data.args);
        else if (data.operation === "render") {
          const left = new Float32Array(2048),
            right = new Float32Array(2048);
          for (let offset = 0; offset < 2048; offset += 128) {
            const buffer = graph!._renderQuantum();
            left.set(buffer.getChannelData(0), offset);
            right.set(buffer.getChannelData(Math.min(1, buffer.numberOfChannels - 1)), offset);
          }
          result = { channels: [left, right], snapshot: task.snapshot() };
          transfer = [left.buffer, right.buffer];
        } else throw new Error("Unknown audio graph operation");
      }
      scope.postMessage({ id: data.id, result }, transfer);
    } catch (error) {
      scope.postMessage({
        id: data.id,
        error: error instanceof Error ? error : new Error(String(error)),
      });
    }
  });
};
