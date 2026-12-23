const queue: Array<() => void> = [];
let channel: MessageChannel | null = null;

/** Runs `fn` in a task of its own right after the current one: a message
 *  port's task, which (unlike a timer) is not clamped and (unlike a microtask)
 *  waits for every callback the current task still has to run. */
export function afterTask(fn: () => void): void {
  queue.push(fn);
  if (queue.length > 1) return;
  if (!channel) {
    channel = new MessageChannel();
    const port: MessagePort & { unref?(): void } = channel.port1;
    port.onmessage = () => {
      for (const run of queue.splice(0)) run();
    };
    // The channel is never closed, and outside a browser a listening port keeps
    // the process running: a desktop that has quit must still be able to exit.
    port.unref?.();
  }
  channel.port2.postMessage(null);
}
