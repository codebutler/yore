import { nativeObject, callNativeMethod } from "./native/native-addon-call.mjs";
/** Compare 500 deterministic 44.1 kHz stereo ticks with the pinned worklet.
 * Usage: bun scripts/wasm4-apu-parity.ts
 */
import { readFileSync } from "node:fs";
import { Wasm4Apu, WASM4_AUDIO_RATE } from "../sdk/platform/vendors/wasm4-apu.ts";

interface ReferenceApu {
  tone(frequency: number, duration: number, volume: number, flags: number): void;
  tick(): void;
  process(
    inputs: never[],
    outputs: [[Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>]],
    parameters: object,
  ): boolean;
}

const source = readFileSync(new URL("../vendor/wasm4/wasm4.js", import.meta.url), "utf8");
const start = source.indexOf("const Gt=") + 9;
const end = source.indexOf("';class Kt", start) + 1;
if (start < 9 || end === 0) throw new Error("Pinned WASM-4 worklet source changed");
// Decode and execute the repository-pinned AudioWorklet source as its browser host does.
// oxlint-disable-next-line typescript/no-implied-eval
const decodeWorklet = new Function(`return ${source.slice(start, end)}`);
const decoded: unknown = Reflect.apply(decodeWorklet, undefined, []);
if (typeof decoded !== "string") throw new TypeError("Pinned WASM-4 worklet is not source text");
let referenceFactory: (() => ReferenceApu) | null = null;
function admitReference(value: unknown): ReferenceApu {
  const owner = nativeObject(value, "Pinned WASM-4 APU");
  return {
    tone(frequency, duration, volume, flags) {
      callNativeMethod(owner, "tone", [frequency, duration, volume, flags]);
    },
    tick() {
      callNativeMethod(owner, "tick", []);
    },
    process(inputs, outputs, parameters) {
      const result = callNativeMethod(owner, "process", [inputs, outputs, parameters]);
      if (typeof result !== "boolean")
        throw new TypeError("Pinned WASM-4 processor returned no continuation flag");
      return result;
    },
  };
}
// This is the intentional AudioWorklet registration boundary, not evaluated application input.
// oxlint-disable-next-line typescript/no-implied-eval
const registerWorklet = new Function("AudioWorkletProcessor", "registerProcessor", decoded);
Reflect.apply(registerWorklet, undefined, [
  class {
    port = null;
  },
  (name: unknown, type: unknown) => {
    if (name !== "wasm4-apu") return;
    if (typeof type !== "function")
      throw new TypeError("Pinned WASM-4 processor is not constructable");
    referenceFactory = () => admitReference(Reflect.construct(type, []));
  },
]);
const readFactory = () => referenceFactory;
const createReference = readFactory();
if (!createReference) throw new Error("Pinned WASM-4 worklet did not register");

let seed = 1299721;
function random(limit: number): number {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed % limit;
}

const expected = createReference();
const actual = new Wasm4Apu();
const frames = WASM4_AUDIO_RATE / 60;
const channels: readonly (0 | 1)[] = [0, 1];
for (let tick = 0; tick < 500; tick++) {
  if (tick % 3 === 0) {
    const frequency = random(1200) + 40;
    const duration = random(6) | (random(6) << 8) | (random(4) << 16) | (random(4) << 24);
    const volume = random(101) | (random(101) << 8);
    const flags = random(128);
    expected.tone(frequency, duration, volume, flags);
    actual.tone(frequency, duration, volume, flags);
  }
  expected.tick();
  actual.tick();
  const baseline: [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>] = [
    new Float32Array(frames),
    new Float32Array(frames),
  ];
  expected.process([], [baseline], {});
  const output = actual.render();
  for (const channel of channels) {
    for (let frame = 0; frame < frames; frame++) {
      if (output[channel][frame] === baseline[channel][frame]) continue;
      throw new Error(
        `WASM-4 APU differs at tick ${String(tick)}, channel ${String(channel)}, sample ${String(frame)}: ` +
          `${String(output[channel][frame])} vs ${String(baseline[channel][frame])}`,
      );
    }
  }
}
console.log("PASS WASM-4 APU: 500 ticks, exact stereo PCM match");
