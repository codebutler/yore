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
  const marker = `__YORE_SYNC_${Date.now()}_${++syncSequence}__`;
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
      const firstNewline = output.indexOf("\n");
      if (firstNewline >= 0 && output.slice(firstNewline + 1).includes(marker)) finish();
    });
    timer = setTimeout(
      () =>
        finish(
          new Error(
            `Linux filesystem sync timed out after ${timeoutMs}ms${output ? ` — ${output.slice(-1000)}` : ""}`,
          ),
        ),
      timeoutMs,
    );

    try {
      console.write(`sync && printf '%s\\n' '${marker}'\n`);
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)));
    }
  });
}
