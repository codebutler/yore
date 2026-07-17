// v86-net-bridge.js — bridges a v86 guest NIC (running in the worker) onto the
// host-side vnet virtual LAN.
//
// In the off-main-thread backend the emulator lives in the worker, so the host
// can't hand vnet a real V86 instance. Instead it hands createV86NetworkStream
// a tiny SHIM exposing only the two hooks that helper touches:
//   • add_listener("net0-send", cb) — guest→host frames; we route them here
//   • bus.send("net0-receive", frame) — host→guest frames; posted to the worker
// Guest→host frames arrive from the worker as "net-send" messages; the host
// feeds them in via deliver(). Host→guest frames go back as "net-recv". Pure
// (no DOM / no Worker type) so it's bun-testable against a real network stream.

/** The shim's shape, matching what createV86NetworkStream (vendor/tcpip) reads
 *  off a real V86 instance: an add_listener/bus.send pair. */
export interface V86NetShim {
  add_listener(name: string, cb: (frame: Uint8Array) => void): void;
  bus: {
    send(name: string, frame: Uint8Array): void;
  };
}

/**
 * @param {{ postMessage: (m: unknown) => void }} worker  the v86 worker (or any postMessage target)
 * @returns {{ netShim: V86NetShim, deliver: (frame: Uint8Array) => void }}
 */
export function createNetBridge(worker: { postMessage: (m: unknown) => void }): {
  netShim: V86NetShim;
  deliver: (frame: Uint8Array) => void;
} {
  /** @type {((frame: Uint8Array) => void) | null} */
  let onNetSend: ((frame: Uint8Array) => void) | null = null;
  const netShim: V86NetShim = {
    /** @param {string} name @param {(frame: Uint8Array) => void} cb */
    add_listener(name: string, cb: (frame: Uint8Array) => void) {
      if (name === "net0-send") onNetSend = cb;
    },
    bus: {
      /** @param {string} name @param {Uint8Array} frame */
      send(name: string, frame: Uint8Array) {
        if (name === "net0-receive") worker.postMessage({ type: "net-recv", frame });
      },
    },
  };
  return {
    netShim,
    /** Feed a guest→host frame (a worker "net-send") into the network stream. */
    deliver(frame) {
      if (onNetSend) onNetSend(frame);
    },
  };
}
