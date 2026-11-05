// basilisk-ether-ring.ts — SAB frame ring for Basilisk II host→guest RX.
// The emul thread never returns to the worker event loop, so vnet frames must
// land in shared memory for etherRead() to drain synchronously (Infinite Mac
// ringbuf.js pattern, without the dependency). Leaf module: bun-testable.

/** Max Ethernet II frame (no FCS) Basilisk's etherRead accepts. */
export const ETHER_MAX_FRAME = 1514;
/** Bytes per slot: u16 LE length + payload (padded to max). */
export const ETHER_SLOT_BYTES = 2 + ETHER_MAX_FRAME;
/** Slot count — ~10 was Infinite Mac's default; 16 gives headroom for DHCP bursts. */
export const ETHER_SLOTS = 16;
/** Int32 header: [head, tail]. Empty when head===tail; full when next(head)===tail. */
export const ETHER_HEADER_I32 = 2;
export const ETHER_RING_BYTES = ETHER_HEADER_I32 * 4 + ETHER_SLOTS * ETHER_SLOT_BYTES;

const HEAD = 0;
const TAIL = 1;

function slotOffset(slot: number): number {
  return ETHER_HEADER_I32 * 4 + slot * ETHER_SLOT_BYTES;
}

function nextSlot(i: number): number {
  return (i + 1) % ETHER_SLOTS;
}

/** Host-side writer (main thread). */
export function createEtherRingWriter(sab: SharedArrayBuffer): {
  push(frame: Uint8Array): boolean;
} {
  const meta = new Int32Array(sab, 0, ETHER_HEADER_I32);
  const bytes = new Uint8Array(sab);
  return {
    push(frame: Uint8Array): boolean {
      const len = Math.min(frame.byteLength, ETHER_MAX_FRAME);
      if (len < 14) return false;
      const head = Atomics.load(meta, HEAD);
      const tail = Atomics.load(meta, TAIL);
      const n = nextSlot(head);
      if (n === tail) return false; // full
      const off = slotOffset(head);
      bytes[off] = len & 0xff;
      bytes[off + 1] = (len >> 8) & 0xff;
      bytes.set(frame.subarray(0, len), off + 2);
      Atomics.store(meta, HEAD, n);
      return true;
    },
  };
}

/** Worker-side reader (emul thread, sync). */
export function createEtherRingReader(sab: SharedArrayBuffer): {
  pop(dest: Uint8Array): number;
} {
  const meta = new Int32Array(sab, 0, ETHER_HEADER_I32);
  const bytes = new Uint8Array(sab);
  return {
    pop(dest: Uint8Array): number {
      const head = Atomics.load(meta, HEAD);
      const tail = Atomics.load(meta, TAIL);
      if (head === tail) return 0;
      const off = slotOffset(tail);
      const low = bytes[off];
      const high = bytes[off + 1];
      if (low === undefined || high === undefined) return 0;
      const len = low | (high << 8);
      const n = Math.min(len, dest.byteLength, ETHER_MAX_FRAME);
      if (n > 0) dest.set(bytes.subarray(off + 2, off + 2 + n), 0);
      Atomics.store(meta, TAIL, nextSlot(tail));
      return n;
    },
  };
}
