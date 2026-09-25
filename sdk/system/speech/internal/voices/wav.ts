// Decode a PCM WAV container into mono Float32 samples + sample rate.
// meSpeak and Piper hand back WAV blobs; SAM and Kokoro give raw samples
// directly and skip this. Pure (no AudioContext) so it's unit-testable
// and usable off the main thread. Handles the common cases: 8-bit
// unsigned PCM, 16-bit signed PCM, and 32-bit float (format tags 1 + 3);
// multi-channel input is downmixed to the first channel.

export function parseWav(buffer: ArrayBuffer | Uint8Array<ArrayBuffer>) {
  const buf = buffer instanceof ArrayBuffer ? buffer : buffer.buffer;
  const dv = new DataView(buf);
  const tag = (off: number) =>
    String.fromCharCode(
      dv.getUint8(off),
      dv.getUint8(off + 1),
      dv.getUint8(off + 2),
      dv.getUint8(off + 3),
    );
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE") {
    throw new Error("not a WAV buffer");
  }

  // Walk the chunk list rather than assuming a fixed layout — some
  // encoders insert LIST/fact chunks between fmt and data.
  let fmt = null;
  let dataOff = 0;
  let dataLen = 0;
  let p = 12;
  while (p + 8 <= dv.byteLength) {
    const id = tag(p);
    const size = dv.getUint32(p + 4, true);
    const body = p + 8;
    if (id === "fmt ") {
      fmt = {
        format: dv.getUint16(body, true),
        channels: dv.getUint16(body + 2, true),
        sampleRate: dv.getUint32(body + 4, true),
        bits: dv.getUint16(body + 14, true),
      };
    } else if (id === "data") {
      dataOff = body;
      dataLen = Math.min(size, dv.byteLength - body);
    }
    p = body + size + (size & 1); // chunks are word-aligned
  }
  if (!fmt || !dataOff) throw new Error("WAV missing fmt/data chunk");

  const { channels, bits, format, sampleRate } = fmt;
  const bytesPerSample = bits >> 3;
  const frameStep = bytesPerSample * channels; // read channel 0 only
  const frames = frameStep ? Math.floor(dataLen / frameStep) : 0;
  const pcm = new Float32Array(frames);

  for (let i = 0; i < frames; i++) {
    const o = dataOff + i * frameStep;
    if (format === 3 && bits === 32) {
      pcm[i] = dv.getFloat32(o, true);
    } else if (bits === 16) {
      pcm[i] = dv.getInt16(o, true) / 32768;
    } else if (bits === 8) {
      pcm[i] = (dv.getUint8(o) - 128) / 128; // 8-bit WAV is unsigned
    } else if (bits === 32) {
      pcm[i] = dv.getInt32(o, true) / 2147483648;
    }
  }
  return { pcm, sampleRate };
}
