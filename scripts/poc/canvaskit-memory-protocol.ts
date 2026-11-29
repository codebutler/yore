import { z } from "zod";
import type { WrenVM } from "../../sdk/wren/types.ts";

export const memoryMeasurementSchema = z.union([
  z.object({ done: z.literal(false) }),
  z.looseObject({ done: z.literal(true), error: z.string() }),
  z.looseObject({
    done: z.literal(true),
    total: z.number(),
    workers: z.number(),
    count: z.number(),
    running: z.number(),
    loads: z.array(z.string()),
  }),
]);
type MemoryMeasurement =
  | { done: false }
  | { done: true; error: string }
  | {
      done: true;
      total: number;
      workers: number;
      count: number;
      running: number;
      loads: string[];
      vms: WrenVM[];
    };

declare global {
  interface Window {
    __ckmem?: MemoryMeasurement;
  }
}
