// AudioToolbox is a system framework. This module is loaded only in the native
// decoder worker; synchronous codec calls and read callbacks never run on the UI thread.
// @ts-expect-error -- supplied by the native Bun runtime.
import { dlopen, JSCallback, ptr, toArrayBuffer } from "bun:ffi";

const fourcc = (value: string) => Array.from(value).reduce((n, c) => n * 256 + c.charCodeAt(0), 0);
export function openAudioDecoder(bytes: Uint8Array<ArrayBuffer>) {
  const library = dlopen("/System/Library/Frameworks/AudioToolbox.framework/AudioToolbox", {
    AudioFileOpenWithCallbacks: {
      args: ["ptr", "ptr", "ptr", "ptr", "ptr", "u32", "buffer"],
      returns: "i32",
    },
    AudioFileClose: { args: ["ptr"], returns: "i32" },
    ExtAudioFileWrapAudioFileID: { args: ["ptr", "bool", "buffer"], returns: "i32" },
    ExtAudioFileDispose: { args: ["ptr"], returns: "i32" },
    ExtAudioFileGetProperty: { args: ["ptr", "u32", "buffer", "buffer"], returns: "i32" },
    ExtAudioFileSetProperty: { args: ["ptr", "u32", "u32", "buffer"], returns: "i32" },
    ExtAudioFileRead: { args: ["ptr", "buffer", "buffer"], returns: "i32" },
    ExtAudioFileSeek: { args: ["ptr", "i64_fast"], returns: "i32" },
  });
  const s = library.symbols;
  let file = 0,
    extended = 0,
    closed = false;
  const check = (status: number, operation: string) => {
    if (status !== 0) throw new Error(`${operation}: AudioToolbox OSStatus ${String(status)}`);
  };
  let read: InstanceType<typeof JSCallback> | null = null;
  let size: InstanceType<typeof JSCallback> | null = null;
  try {
    read = new JSCallback(
      (_context: number, position: number, requested: number, buffer: number, count: number) => {
        if (!Number.isSafeInteger(position) || position < 0) return -50;
        const length = Math.min(requested, Math.max(0, bytes.length - position));
        new Uint32Array(toArrayBuffer(count, 0, 4))[0] = length;
        if (length)
          new Uint8Array(toArrayBuffer(buffer, 0, length)).set(
            bytes.subarray(position, position + length),
          );
        return 0;
      },
      { args: ["ptr", "i64_fast", "u32", "ptr", "ptr"], returns: "i32" },
    );
    size = new JSCallback(() => bytes.length, { args: ["ptr"], returns: "i64_fast" });
  } catch (error) {
    try {
      close();
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], "Audio callbacks and cleanup failed");
    }
    throw error;
  }
  function close() {
    if (closed) return;
    closed = true;
    const failures: unknown[] = [];
    for (const release of [
      () => {
        if (extended) check(s.ExtAudioFileDispose(extended), "Dispose audio decoder");
      },
      () => {
        if (file) check(s.AudioFileClose(file), "Close audio file");
      },
      () => read?.close(),
      () => size?.close(),
      () => {
        library.close();
      },
    ]) {
      try {
        release();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw new AggregateError(failures, "Audio decoder cleanup failed");
  }
  try {
    const out = new BigUint64Array(1);
    check(
      s.AudioFileOpenWithCallbacks(null, read.ptr, null, size.ptr, null, 0, out),
      "Open audio file",
    );
    file = Number(out[0]);
    check(s.ExtAudioFileWrapAudioFileID(file, false, out), "Create audio decoder");
    extended = Number(out[0]);
    const format = new ArrayBuffer(40),
      view = new DataView(format);
    check(
      s.ExtAudioFileGetProperty(
        extended,
        fourcc("ffmt"),
        new Uint32Array([40]),
        new Uint8Array(format),
      ),
      "Read audio format",
    );
    const sampleRate = view.getFloat64(0, true),
      channels = view.getUint32(28, true);
    const frames = new BigInt64Array(1);
    check(
      s.ExtAudioFileGetProperty(extended, fourcc("#frm"), new Uint32Array([8]), frames),
      "Read audio duration",
    );
    if (
      !Number.isInteger(sampleRate) ||
      sampleRate < 4000 ||
      sampleRate > 192000 ||
      channels < 1 ||
      channels > 8 ||
      frames[0] === undefined ||
      frames[0] < 0n ||
      frames[0] > BigInt(Number.MAX_SAFE_INTEGER)
    )
      throw new Error("Unsupported audio format");
    // AudioStreamBasicDescription: packed interleaved Float32, same rate/channel count.
    view.setUint32(8, fourcc("lpcm"), true);
    view.setUint32(12, 1 | 8, true);
    view.setUint32(16, channels * 4, true);
    view.setUint32(20, 1, true);
    view.setUint32(24, channels * 4, true);
    view.setUint32(32, 32, true);
    check(
      s.ExtAudioFileSetProperty(extended, fourcc("cfmt"), 40, new Uint8Array(format)),
      "Set decoded PCM format",
    );
    return {
      sampleRate,
      channels,
      duration: Number(frames[0]) / sampleRate,
      close,
      seek(seconds: number) {
        if (closed) throw new Error("Audio decoder closed");
        if (!Number.isFinite(seconds) || seconds < 0) throw new RangeError("Invalid audio seek");
        check(
          s.ExtAudioFileSeek(
            extended,
            Math.min(Number(frames[0]), Math.floor(seconds * sampleRate)),
          ),
          "Seek audio file",
        );
      },
      read(count: number) {
        if (closed) throw new Error("Audio decoder closed");
        if (!Number.isInteger(count) || count < 1 || count > 8192)
          throw new RangeError("Invalid audio read size");
        const data = new Float32Array(count * channels);
        // AudioBufferList: UInt32 count, alignment, then one interleaved AudioBuffer.
        const list = new Uint8Array(24),
          fields = new DataView(list.buffer);
        fields.setUint32(0, 1, true);
        fields.setUint32(8, channels, true);
        fields.setUint32(12, data.byteLength, true);
        fields.setBigUint64(16, BigInt(ptr(data)), true);
        const length = new Uint32Array([count]);
        check(s.ExtAudioFileRead(extended, length, list), "Decode audio frames");
        const decodedFrames = length[0];
        if (decodedFrames === undefined) throw new Error("Audio decoder returned no frame count");
        return Array.from({ length: channels }, (_, channel) => {
          const pcm = new Float32Array(decodedFrames);
          for (let i = 0; i < pcm.length; i++) {
            const sample = data[i * channels + channel];
            if (sample === undefined) throw new Error("Audio decoder returned a short PCM buffer");
            pcm[i] = sample;
          }
          return pcm;
        });
      },
    };
  } catch (error) {
    try {
      close();
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], "Audio open and cleanup failed");
    }
    throw error;
  }
}
