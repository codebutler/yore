// A piece of one open file copied into another by the system itself: within one
// file server the server does it, and the bytes do not come here and go back.
// Unbound, a copy reads the bytes and writes them.

export interface CopyRangeHost {
  /** Copies up to `length` bytes at `at` of the open file `from` to the same
   *  place in `to`. The number of bytes copied, which may be fewer (0: the end,
   *  or it cannot say), or the name of the error it was refused with. */
  copy(from: number, to: number, at: number, length: number): Promise<number | string>;
}

let current: CopyRangeHost | null = null;

export function bindCopyRangeHost(host: CopyRangeHost): () => void {
  if (current) throw new Error("The copy range host is already bound");
  current = host;
  return () => {
    if (current === host) current = null;
  };
}

export const copyRangeHost = (): CopyRangeHost | null => current;
