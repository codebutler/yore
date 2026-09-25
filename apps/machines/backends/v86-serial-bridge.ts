// v86-serial-bridge.js — bridges a v86 guest UART (running in the worker) to a
// host-side byte channel.
//
// Same shape as v86-net-bridge.js: the emulator lives in the worker, so the
// host can't touch its bus directly. Guest→host serial bytes arrive from the
// worker as "serial-out" messages and are fed in via deliver(); host→guest
// bytes go back as "serial-in" messages the worker forwards to the UART. The
// exposed channel is the `write`/`onData` byte-channel surface the
// qemu-guest-agent client (js/apps/machines/guest-agent/qga.js) — or any other serial
// consumer — binds to. Pure (no DOM / no Worker type) so it's bun-testable.
//
// One bridge per UART; v86 emulates COM1–COM4 (uart 0–3). uart 1 (COM2, guest
// /dev/ttyS1) is the Machines guest-agent channel, leaving COM1 free for a
// guest serial console.
//
// createVirtioSerialBridge (below) is the same shape for a NAMED virtio-serial
// port (#642): the multiport virtio-console device routes each port's bytes on
// the `virtio-console<port>-{output,input}-bytes` bus, and the worker relays
// them as `vserial-out`/`vserial-in`. A port named `org.qemu.guest_agent.0`
// lets stock qemu-ga bind its canonical channel with no UART bridging; the
// exposed byte-channel is identical, so js/apps/machines/guest-agent/qga.js binds either.

/**
 * @param {{ postMessage: (m: unknown, t?: Transferable[]) => void }} worker the v86 worker (or any postMessage target)
 * @param {number} uart which COM port (0–3)
 * @returns {{ channel: { write(bytes: Uint8Array): void, onData(cb: (b: Uint8Array) => void): void }, uart: number, deliver: (data: Uint8Array) => void }}
 */
export function createSerialBridge(
  worker: { postMessage: (m: unknown, t?: Transferable[]) => void },
  uart: number,
): {
  channel: { write(bytes: Uint8Array): void; onData(cb: (b: Uint8Array) => void): void };
  uart: number;
  deliver: (data: Uint8Array) => void;
} {
  /** @type {((b: Uint8Array) => void) | null} */
  let onData: ((b: Uint8Array) => void) | null = null;
  return {
    uart,
    channel: {
      /** @param {Uint8Array} bytes */
      write(bytes: Uint8Array) {
        // Copy: callers may reuse their buffer, and transferring would detach it.
        worker.postMessage({ type: "serial-in", uart, data: new Uint8Array(bytes) });
      },
      /** @param {(b: Uint8Array) => void} cb */
      onData(cb: (b: Uint8Array) => void) {
        onData = cb;
      },
    },
    /** Feed guest→host bytes (a worker "serial-out" for this uart). */
    deliver(data) {
      onData?.(data);
    },
  };
}

/**
 * Bridge a NAMED virtio-serial port (a virtio-console multiport, #642) to a
 * host byte channel. Same surface as createSerialBridge, but keyed by virtio
 * port index instead of a UART, using the `vserial-in`/`vserial-out` worker
 * messages. Pure (no DOM / no Worker type) so it's bun-testable.
 *
 * @param {{ postMessage: (m: unknown, t?: Transferable[]) => void }} worker the v86 worker (or any postMessage target)
 * @param {number} port which virtio-console port index (the guest-agent data port)
 */
export function createVirtioSerialBridge(
  worker: { postMessage: (m: unknown, t?: Transferable[]) => void },
  port: number,
): {
  channel: { write(bytes: Uint8Array): void; onData(cb: (b: Uint8Array) => void): void };
  port: number;
  deliver: (data: Uint8Array) => void;
} {
  let onData: ((b: Uint8Array) => void) | null = null;
  return {
    port,
    channel: {
      write(bytes: Uint8Array) {
        // Copy: callers may reuse their buffer, and transferring would detach it.
        worker.postMessage({ type: "vserial-in", port, data: new Uint8Array(bytes) });
      },
      onData(cb: (b: Uint8Array) => void) {
        onData = cb;
      },
    },
    /** Feed guest→host bytes (a worker "vserial-out" for this port). */
    deliver(data) {
      onData?.(data);
    },
  };
}
