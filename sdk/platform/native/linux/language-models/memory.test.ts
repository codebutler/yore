import { expect, test } from "bun:test";
import { GGUF_MODELS } from "./catalog.ts";
import { memoryFor, noRoomNow, readComputer, tooLarge, wantsLargerDefault } from "./memory.ts";

const meminfo = (total: number, available: number) =>
  `MemTotal:       ${String(total)} kB\nMemFree:          100000 kB\nMemAvailable:   ${String(available)} kB\n`;
// A ClockworkPi uConsole: 4 GB and a Cortex-A72 (armv8.0, no dot product).
const uConsole = readComputer(
  meminfo(3_884_000, 2_900_000),
  "processor\t: 0\nFeatures\t: fp asimd evtstrm crc32 cpuid\n",
);
const laptop = readComputer(
  meminfo(15_900_000, 9_000_000),
  "processor\t: 0\nflags\t\t: fpu sse4_2 avx avx2 fma\n",
);

const offered = (computer: typeof laptop) =>
  GGUF_MODELS.filter((model) => !tooLarge(memoryFor(model, 8192), computer)).map(({ id }) => id);

test("a small computer is offered only what leaves room for the rest", () => {
  expect(uConsole.fast).toBe(false);
  expect(offered(uConsole)).toEqual(["qwen3-0.6b", "llama-3.2-1b"]);
  expect(offered(laptop)).toEqual(GGUF_MODELS.map(({ id }) => id));
});

test("the larger default is for a computer that runs it well", () => {
  expect(wantsLargerDefault(uConsole)).toBe(false);
  expect(wantsLargerDefault({ ...uConsole, total: 16e9 })).toBe(false);
  expect(wantsLargerDefault(laptop)).toBe(true);
});

test("a model there is no room for now says what is missing", () => {
  expect(noRoomNow(2e9, { ...laptop, available: 1.2e9 })).toBe(
    "it needs 2.0 GB of memory and 1.2 GB are free: close a program or two",
  );
  expect(noRoomNow(1e9, laptop)).toBeNull();
});
