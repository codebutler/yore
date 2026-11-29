/** A copied head is large enough for ISO9660 and other deep signatures.
 * At most 64 heads are sent per request (32 MiB of transient input). */
export const SNIFF_HEAD_BYTES = 512 * 1024;
export const MAGIC_MAX_BATCH = 64;

export interface SniffResult {
  readonly kind: string | null;
  readonly mime: string;
  readonly description: string;
}
export interface MagicRequest {
  readonly id: number;
  readonly buffers: readonly ArrayBuffer[];
}
export type MagicReply =
  | { readonly id: number; readonly results: readonly (SniffResult | null)[] }
  | { readonly id: number; readonly error: string };
