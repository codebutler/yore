// One worker owns one Web Audio graph and every worklet/port created by it.
// No Node APIs, native addons or device callbacks run here. The worker's
// program is graph-worker.ts in a checkout; a packaged app's build serves it
// with its audio tasks compiled in (scripts/native/scriptc/standalone/
// bun-audio-graph-worker.ts), since an executable runs no code from disk.
import { bindMidiSynthFactory } from "../../midi-synth.ts";
import { fluidSynthFactory } from "../../vendors/fluid-synth.ts";
import { AudioWorkletNode } from "../../../../vendor/web-audio-core/web-audio-core.mjs";
import { bindWebAudioGraph, webAudioHost } from "../../web-audio.ts";
import { bindAudioGraphHost } from "../../audio.ts";
import { bindAudioAssets } from "../../audio-assets.ts";
import { bindRuntimeBundles } from "../../vendors/runtime-bundle.ts";
import { openAudioDecoder } from "./decoder.ts";
import { nativeAudioAssets } from "./assets.ts";
import type { AudioTaskDefinition } from "../../audio-task.ts";
import { createNativeAudioGraph, instantiateAudioTask, type NativeAudioGraph } from "./core.ts";
import type { AudioGraphRequest, AudioGraphResponse } from "./graph-protocol.ts";

/** Loads the task module `target` names (under `root`, the checkout or the
 *  packaged resources the host opened the graph with). */
export type AudioTaskLoader = (target: URL, root: URL) => Promise<unknown>;

/** Serves this worker's graph: one `open` (a task module, loaded by
 *  `loadTask`), then calls and renders, then `close`. */
export function serveAudioGraph(loadTask: AudioTaskLoader): void {
  const scope = self as unknown as {
    onmessage: ((event: MessageEvent<AudioGraphRequest>) => void) | null;
    postMessage(message: AudioGraphResponse, transfer?: Transferable[]): void;
  };
  let graph: NativeAudioGraph | null = null;
  function currentGraph(): NativeAudioGraph {
    if (!graph) throw new Error("Audio graph unavailable");
    return graph;
  }
  let task: AudioTaskDefinition | null = null;
  let closed = false;
  let root: URL;
  const lifetime = new AbortController();
  const channels = new Set<MessageChannel>();
  const releases: (() => void)[] = [];
  const bundles = new Map<string, Promise<void>>();
  const workletGlobal = Object.create(globalThis) as Record<string, unknown>;
  let read: ReturnType<typeof nativeAudioAssets>;

  function decode(
    bytes: ArrayBuffer,
    success?: ((buffer: AudioBuffer) => void) | null,
    failure?: ((error: DOMException) => void) | null,
  ) {
    const result = Promise.resolve().then(() => {
      const decoder = openAudioDecoder(new Uint8Array(bytes));
      try {
        const blocks: Float32Array<ArrayBuffer>[][] = [];
        let frames = 0;
        for (;;) {
          const block = decoder.read(8192);
          if (!block[0]?.length) break;
          frames += block[0].length;
          if (frames > decoder.sampleRate * 120)
            throw new Error("Sample exceeds two minute decode limit");
          blocks.push(block);
        }
        const buffer = currentGraph().createBuffer(decoder.channels, frames, decoder.sampleRate);
        let offset = 0;
        for (const block of blocks) {
          const firstChannel = block[0];
          if (!firstChannel) throw new Error("Audio decoder returned a block without channels");
          block.forEach((channel, c) => {
            buffer.copyToChannel(channel, c, offset);
          });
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
    graph = createNativeAudioGraph(48000, 2);
    graph.decodeAudioData = decode;
    graph.resume = () => Promise.resolve();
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
      // Defined, never assigned: an assigned `self` goes through the setter
      // the worker's own global has for it, and becomes the whole worker's.
      Object.defineProperties(
        workletGlobal,
        Object.getOwnPropertyDescriptors({
          AudioWorkletGlobalScope: workletGlobal,
          globalThis: workletGlobal,
          self: workletGlobal,
          process: undefined,
          require: undefined,
          module: undefined,
          exports: undefined,
        }),
      );
      // This is the owned worklet realm evaluator for the pinned DSP bundles.
      // oxlint-disable-next-line typescript/no-implied-eval
      const evaluate = new Function(
        "_s",
        'with(_s){return (function(){"use strict";\n' + code + "\n}).call(undefined)}",
      ) as (realm: Record<string, unknown>) => unknown;
      evaluate(workletGlobal);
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
            // Runtime bundles are executable DSP modules, evaluated in this worker only.
            // oxlint-disable-next-line typescript/no-implied-eval
            const evaluate = new Function(
              "AudioWorkletNode",
              "AudioBuffer",
              "window",
              "process",
              "require",
              "module",
              "exports",
              code,
            ) as (...bindings: unknown[]) => unknown;
            evaluate.call(
              globalThis,
              AudioWorkletNode,
              currentGraph().createBuffer(1, 1, 48000).constructor,
              globalThis,
            );
          })();
          bundles.set(url, pending);
        }
        return pending;
      }),
    );
    const factory: unknown = await loadTask(new URL(module), root);
    task = await instantiateAudioTask(factory, options);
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
        switch (data.operation) {
          case "open":
            await open(data.module, data.options, data.repository);
            break;
          case "close":
            await dispose();
            break;
          case "call":
            if (closed || !task) throw new Error("Audio graph unavailable");
            result = await task.call(data.method, data.args);
            break;
          case "render": {
            if (closed || !task) throw new Error("Audio graph unavailable");
            const left = new Float32Array(2048),
              right = new Float32Array(2048);
            for (let offset = 0; offset < 2048; offset += 128) {
              const buffer = currentGraph()._renderQuantum();
              left.set(buffer.getChannelData(0), offset);
              right.set(buffer.getChannelData(Math.min(1, buffer.numberOfChannels - 1)), offset);
            }
            result = { channels: [left, right], snapshot: task.snapshot() };
            transfer = [left.buffer, right.buffer];
            break;
          }
          default:
            if (closed || !task) throw new Error("Audio graph unavailable");
            throw new Error("Unknown audio graph operation");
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
}
