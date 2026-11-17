import type { SitEntryMeta } from "./index.ts";

export type StuffitOperation =
  | { op: "open"; buf: ArrayBuffer }
  | { op: "fork"; handleId: number; index: number; fork: 0 | 1 }
  | { op: "close"; handleId: number };
export type StuffitRequest = StuffitOperation & { reqId: number };
export interface StuffitOpenResult {
  handleId: number;
  entries: SitEntryMeta[];
}
export type StuffitResult = StuffitOpenResult | ArrayBuffer | null;
export type StuffitResponse = { reqId: number } & (
  | { result: StuffitResult; error?: never }
  | { error: string; result?: never }
);
