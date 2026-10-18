// The Linux guest's XEmbed notification area dials this host port over vsock.
// Frames are length-prefixed so icon updates can span any number of stream
// reads. The guest owns the X11 selection and sends its icon pixels here; the
// Linux app owns the resulting Yore tray entries and sends clicks back.

import * as tray from "../../../system/tray.ts";

export const GUEST_TRAY_PORT = 1026;
const MAX_FRAME = 64 * 64 * 4 + 512;
const decoder = new TextDecoder();

interface GuestTrayConnection {
  onData(cb: (bytes: Uint8Array) => void): void;
  onClose?(cb: () => void): void;
  write(bytes: Uint8Array): void;
  close?(): void;
}

export interface GuestTrayDevice {
  listen(port: number, cb: (conn: GuestTrayConnection) => void): void;
  unlisten?(port: number): void;
}

type GuestTraySink = Pick<
  typeof tray,
  "add" | "update" | "setPixels" | "remove" | "onClick" | "onContextMenu"
>;

function uint16(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! | (bytes[offset + 1]! << 8);
}

function uint32(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset]! |
      (bytes[offset + 1]! << 8) |
      (bytes[offset + 2]! << 16) |
      (bytes[offset + 3]! << 24)) >>>
    0
  );
}

function write16(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value & 255;
  bytes[offset + 1] = (value >>> 8) & 255;
}

function write32(bytes: Uint8Array, offset: number, value: number): void {
  for (let i = 0; i < 4; i++) bytes[offset + i] = (value >>> (i * 8)) & 255;
}

/** Owns the guest icons for one running kernel; call stop before shutdown. */
export function serveGuestTray(device: GuestTrayDevice, sink: GuestTraySink = tray): () => void {
  const ids = new Set<string>();
  let connection: GuestTrayConnection | null = null;
  let stopped = false;

  function clearIcons(): void {
    for (const id of ids) sink.remove(id);
    ids.clear();
  }

  device.listen(GUEST_TRAY_PORT, (conn) => {
    connection?.close?.();
    clearIcons();
    connection = conn;
    let pending = new Uint8Array();

    const iconId = (xid: number) => `linux:x11:${xid}`;
    const sendButton = (xid: number, button: number, x: number, y: number): void => {
      if (connection !== conn || stopped) return;
      // 'B', X window id, X button number, root x/y. The X11 tray manager
      // moves its invisible embedder to this point before dispatching input,
      // so GTK menus use the actual Yore tray position.
      const frame = new Uint8Array(14);
      write32(frame, 0, 10);
      frame[4] = 66;
      write32(frame, 5, xid);
      frame[9] = button;
      write16(frame, 10, Math.max(0, Math.min(65535, Math.round(x))));
      write16(frame, 12, Math.max(0, Math.min(65535, Math.round(y))));
      conn.write(frame);
    };

    function frame(bytes: Uint8Array): void {
      const kind = bytes[0];
      if (kind === 82 && bytes.length === 5) {
        // R: remove
        const id = iconId(uint32(bytes, 1));
        sink.remove(id);
        ids.delete(id);
        return;
      }
      if (kind !== 73 || bytes.length < 10) return; // I: icon pixels
      const xid = uint32(bytes, 1);
      const width = bytes[5]!;
      const height = bytes[6]!;
      const labelSize = uint16(bytes, 7);
      if (
        !width ||
        !height ||
        width > 64 ||
        height > 64 ||
        labelSize > 256 ||
        bytes.length !== 9 + labelSize + width * height * 4
      )
        return;
      const id = iconId(xid);
      const label = decoder.decode(bytes.subarray(9, 9 + labelSize)) || "Linux notification";
      const fresh = !ids.has(id);
      if (fresh) sink.add({ id, label, icon: null });
      else sink.update(id, { label });
      sink.setPixels(id, width, height, bytes.subarray(9 + labelSize));
      if (!fresh) return;
      ids.add(id);
      sink.onClick(id, (sample) => sendButton(xid, 1, sample.x, sample.y));
      sink.onContextMenu(id, (sample) => sendButton(xid, 3, sample.x, sample.y));
    }

    conn.onData((chunk) => {
      if (stopped || connection !== conn) return;
      const combined = new Uint8Array(pending.length + chunk.length);
      combined.set(pending);
      combined.set(chunk, pending.length);
      let offset = 0;
      while (combined.length - offset >= 4) {
        const length = uint32(combined, offset);
        if (length > MAX_FRAME) {
          conn.close?.();
          clearIcons();
          connection = null;
          return;
        }
        if (combined.length - offset < 4 + length) break;
        frame(combined.subarray(offset + 4, offset + 4 + length));
        offset += 4 + length;
      }
      pending = combined.slice(offset);
    });
    conn.onClose?.(() => {
      if (connection !== conn) return;
      connection = null;
      clearIcons();
    });
  });

  return () => {
    stopped = true;
    device.unlisten?.(GUEST_TRAY_PORT);
    connection?.close?.();
    connection = null;
    clearIcons();
  };
}
