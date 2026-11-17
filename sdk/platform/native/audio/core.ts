import { BaseAudioContext as RawContext } from "../../../../vendor/web-audio-core/web-audio-core.mjs";
import type { AudioTaskDefinition } from "../../audio-task.ts";

/** The pinned pure-JS Web Audio core plus the hooks supplied by our worker.
 * The vendor implements the standard buffer/gain interfaces; its quantum
 * renderer and host hooks are deliberately kept out of the browser API. */
export interface NativeAudioGraph extends Pick<
  BaseAudioContext,
  "createBuffer" | "createGain" | "destination"
> {
  decodeAudioData: BaseAudioContext["decodeAudioData"];
  resume?: () => Promise<void>;
  baseLatency?: number;
  outputLatency?: number;
  _state: string;
  _renderQuantum(): AudioBuffer;
  _createMessageChannel?: () => MessageChannel;
  _readModule?: (url: string) => Promise<string>;
  _evaluateWorkletModule?: (code: string, bindings: Record<string, unknown>) => void;
}

export function createNativeAudioGraph(sampleRate: number, channels: number): NativeAudioGraph {
  const constructor: unknown = RawContext;
  if (typeof constructor !== "function") throw new TypeError("Missing Web Audio core constructor");
  // Closed ABI of the pinned bundle, exercised with its real buffers and renderer.
  const Context = constructor as new (sampleRate: number, channels: number) => NativeAudioGraph;
  return new Context(sampleRate, channels);
}

/** A task module is loaded by URL. Check its concrete runtime surface once,
 * retaining the original module receiver and task instance. */
export async function instantiateAudioTask(
  module: unknown,
  options: unknown,
): Promise<AudioTaskDefinition> {
  if (
    typeof module !== "object" ||
    module === null ||
    !("create" in module) ||
    typeof module.create !== "function"
  )
    throw new TypeError("Audio task module has no factory");
  const task: unknown = await Reflect.apply(module.create, module, [options]);
  if (
    typeof task !== "object" ||
    task === null ||
    !("call" in task) ||
    typeof task.call !== "function" ||
    !("snapshot" in task) ||
    typeof task.snapshot !== "function" ||
    !("dispose" in task) ||
    typeof task.dispose !== "function"
  )
    throw new TypeError("Invalid audio task definition");
  // These are the three methods of an owned AudioTaskDefinition module.
  return task as AudioTaskDefinition;
}
