export interface GuestSyncConsole {
  write(data: string): void;
  onData(cb: (bytes: Uint8Array) => void): () => void;
}

let syncSequence = 0;

/** Ask the running guest to flush every mounted filesystem before the host
 * snapshots virtio-blk dirties and terminates the kernel. The marker is emitted
 * only after BusyBox `sync` returns; command echo alone is deliberately ignored. */
export function syncGuestFilesystems(
  console: GuestSyncConsole,
  opts: { timeoutMs?: number } = {},
): Promise<void> {
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const stamp = Date.now();
  const sequence = ++syncSequence;
  const marker = `__YORE_SYNC_${String(stamp)}_${String(sequence)}__`;
  const decoder = new TextDecoder();

  return new Promise((resolve, reject) => {
    let output = "";
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let unsubscribe = (): void => {};

    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      unsubscribe();
      if (error) reject(error);
      else resolve();
    };

    unsubscribe = console.onData((bytes) => {
      output += decoder.decode(bytes, { stream: true });
      if (output.includes(marker)) finish();
    });
    timer = setTimeout(() => {
      finish(
        new Error(
          `Linux filesystem sync timed out after ${String(timeoutMs)}ms${output ? ` — ${output.slice(-1000)}` : ""}`,
        ),
      );
    }, timeoutMs);

    try {
      // Assemble the marker in printf output. Embedding the complete marker in
      // the input lets a buffered prompt or line-wrapped command echo satisfy
      // the wait before sync has actually returned.
      console.write(
        `sync && printf '__YORE_SYNC_%s_%s__\\n' '${String(stamp)}' '${String(sequence)}'\n`,
      );
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)));
    }
  });
}
