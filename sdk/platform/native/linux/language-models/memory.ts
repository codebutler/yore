// Which models a computer has the memory for. A model is asked for only where
// the rest of the computer goes on beside it.
import type { GgufModel } from "./catalog.ts";

export interface Computer {
  /** The memory there is, and what programs could have of it now, in bytes. */
  readonly total: number;
  readonly available: number;
  /** Whether its processor has what makes the larger models usable. */
  readonly fast: boolean;
}

/** What the desktop and a few programs need beside a model. */
const REST_BYTES = 1.5e9;
/** What the server takes besides the model and the conversation. */
const SERVER_BYTES = 350e6;
/** From here on the larger default is the user's (a computer sold with 8 GB
 *  has a little less). */
const LARGER_FROM = 7e9;
/** The conversation is kept at 8 bits and a scale for every 32 values. */
const KEPT = (8 + 0.5) / 16;

export const gigabytes = (bytes: number): string => `${(bytes / 1e9).toFixed(1)} GB`;

/** What running `model` takes, looking back on `contextTokens`. */
export const memoryFor = (model: GgufModel, contextTokens: number): number =>
  Math.ceil(model.bytes + contextTokens * model.tokenBytes * KEPT + SERVER_BYTES);

/** Why the computer can never run it, or null. */
export function tooLarge(needed: number, { total }: Computer): string | null {
  return needed + REST_BYTES > total
    ? `needs ${gigabytes(needed)} of memory, too much for this computer's ${gigabytes(total)}`
    : null;
}

/** Why it cannot be started now, or null. */
export function noRoomNow(needed: number, { available }: Computer): string | null {
  return needed > available
    ? `it needs ${gigabytes(needed)} of memory and ${gigabytes(available)} are free: close a program or two`
    : null;
}

export const wantsLargerDefault = ({ total, fast }: Computer): boolean =>
  fast && total >= LARGER_FROM;

/** The computer, from the kernel's /proc/meminfo and /proc/cpuinfo. */
export function readComputer(meminfo: string, cpuinfo: string): Computer {
  const value = (name: string) =>
    Number(new RegExp(`^${name}:\\s+(\\d+) kB`, "m").exec(meminfo)?.[1] ?? 0) * 1024;
  // ARM lists its features as "Features", x86 as "flags".
  const features = /^(?:Features|flags)\s*:(.*)$/m.exec(cpuinfo)?.[1]?.split(" ") ?? [];
  return {
    total: value("MemTotal"),
    available: value("MemAvailable"),
    fast: features.includes("asimddp") || features.includes("avx2"),
  };
}
