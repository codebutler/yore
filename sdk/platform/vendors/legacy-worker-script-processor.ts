import { requiredValue as checkedInvariant } from "../required-value.ts";
/** ScriptProcessor compatibility clock for vendored SDL worker bundles.
 * The worker owns sample production; the host adapter owns PCM transport. */
export interface LegacyScriptProcessorOptions {
  readonly sampleRate: number;
  readonly bufferSize: number;
  readonly outputChannels: number;
  readonly dropSilent?: boolean;
  readonly onFrame: (channels: Float32Array<ArrayBuffer>[]) => void;
  readonly onError: (error: unknown) => void;
}

export function createLegacyScriptProcessor(options: LegacyScriptProcessorOptions) {
  const { sampleRate, bufferSize } = options;
  const channels = Math.max(1, options.outputChannels | 0);
  const node: {
    onaudioprocess:
      | ((event: {
          outputBuffer: {
            numberOfChannels: number;
            length: number;
            sampleRate: number;
            getChannelData(channel: number): Float32Array;
          };
          playbackTime: number;
        }) => void)
      | null;
    connect(): void;
    disconnect(): void;
    bufferSize: number;
  } = {
    onaudioprocess: null,
    connect() {},
    disconnect() {},
    bufferSize,
  };
  const period = Math.max(4, (bufferSize / sampleRate) * 1000);
  const timer = setInterval(() => {
    if (!node.onaudioprocess) return;
    const planar = Array.from({ length: channels }, () => new Float32Array(bufferSize));
    try {
      node.onaudioprocess({
        outputBuffer: {
          numberOfChannels: channels,
          length: bufferSize,
          sampleRate,
          getChannelData: (channel) =>
            checkedInvariant(planar[channel], "required planar[channel]"),
        },
        playbackTime: 0,
      });
    } catch (error) {
      options.onError(error);
      return;
    }
    if (options.dropSilent) {
      let silent = true;
      for (const samples of planar) {
        for (let i = 0; i < samples.length; i += 64) {
          if (samples[i] !== 0) {
            silent = false;
            break;
          }
        }
        if (!silent) break;
      }
      if (silent) return;
    }
    options.onFrame(planar);
  }, period);
  return {
    node,
    stop: () => {
      clearInterval(timer);
    },
  };
}
