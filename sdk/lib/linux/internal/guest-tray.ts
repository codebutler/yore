// The Linux guest's desktop service dials this host port over vsock. Version 1
// item frames ('G') use a guest-owned opaque ID instead of an X11 window ID.
// Legacy XID frames ('I'/'R'/'B') remain live because both nix-wasm
// (`userspace/x11-tray-bridge.c`) and Debian/unkernel (`guest/yore/x11-tray-bridge.c`)
// still bridge XEmbed tray icons over them.
// Every frame has a little-endian u32 length, followed by its body.

import * as tray from "../../../system/tray.ts";
import { Menu } from "../../../gui/toolkit.ts";
import { notifyGuest, type GuestNotification } from "../../../system/notify/internal/guest.ts";

export const GUEST_TRAY_PORT = 1026;
const MAX_FRAME = 64 * 64 * 4 + 512;
const decoder = new TextDecoder();
const strictDecoder = new TextDecoder("utf-8", { fatal: true });
const ITEM_MAGIC = 71; // 'G'
const ITEM_VERSION = 1;
const ITEM_UPSERT = 1;
const ITEM_REMOVE = 2;
const ITEM_ACTION = 3;
const NOTICE_UPSERT = 4;
const NOTICE_REMOVE = 5;
const NOTICE_REPLY = 6;
const MENU_LAYOUT = 7;
const MENU_ACTION = 8;

interface GuestItem {
  label: string;
  status: number;
  width: number;
  height: number;
  pixels: Uint8Array;
}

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
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8);
}

function uint32(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) |
      ((bytes[offset + 1] ?? 0) << 8) |
      ((bytes[offset + 2] ?? 0) << 16) |
      ((bytes[offset + 3] ?? 0) << 24)) >>>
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
export function serveGuestTray(
  device: GuestTrayDevice,
  sink: GuestTraySink = tray,
  showNotice: typeof notifyGuest = notifyGuest,
  onX11ContextMenu?: (x: number, y: number) => void,
): () => void {
  const connections = new Map<GuestTrayConnection, () => void>();
  const owners = new Map<string, GuestTrayConnection>();
  let stopped = false;

  device.listen(GUEST_TRAY_PORT, (conn) => {
    if (stopped) {
      conn.close?.();
      return;
    }
    const ids = new Set<string>();
    const items = new Map<string, GuestItem>();
    const menus = new Map<string, { tree: Menu; menuOnly: boolean; revision: number }>();
    const notices = new Map<number, { handle: GuestNotification | null; active: boolean }>();
    /** What each item's icon passes on to the guest, until it is another. */
    const passing = new Map<string, AbortController>();
    let closed = false;
    let pending = new Uint8Array();
    const release = (): void => {
      if (closed) return;
      closed = true;
      connections.delete(conn);
      for (const id of ids) {
        if (owners.get(id) === conn) {
          sink.remove(id);
          owners.delete(id);
        }
      }
      ids.clear();
      items.clear();
      menus.clear();
      for (const notice of notices.values()) {
        notice.active = false;
        notice.handle?.dismiss();
      }
      notices.clear();
    };
    connections.set(conn, release);

    const iconId = (xid: number) => `linux:x11:${String(xid)}`;
    const itemId = (id: string) => `linux:sni:${id}`;
    const readItemId = (bytes: Uint8Array): string | null => {
      if (!bytes.length || bytes.length > 192) return null;
      try {
        const id = strictDecoder.decode(bytes);
        return id && !id.includes("\0") ? id : null;
      } catch {
        return null;
      }
    };
    const sendItemAction = (opaqueId: string, action: number, x: number, y: number): void => {
      if (closed || stopped || !items.has(opaqueId) || !ids.has(itemId(opaqueId))) return;
      const idBytes = new TextEncoder().encode(opaqueId);
      const body = new Uint8Array(10 + idBytes.length);
      body[0] = ITEM_MAGIC;
      body[1] = ITEM_VERSION;
      body[2] = ITEM_ACTION;
      write16(body, 3, idBytes.length);
      body[5] = action;
      write16(body, 6, Math.max(0, Math.min(65535, Math.round(x))));
      write16(body, 8, Math.max(0, Math.min(65535, Math.round(y))));
      body.set(idBytes, 10);
      const packet = new Uint8Array(4 + body.length);
      write32(packet, 0, body.length);
      packet.set(body, 4);
      conn.write(packet);
    };
    /** The tray opens the item's menu, if it has one; the other presses are
     *  the guest's. */
    const passOn = (id: string, opaqueId: string): void => {
      const menu = menus.get(id);
      passing.get(id)?.abort();
      const passed = new AbortController();
      const { signal } = passed;
      passing.set(id, passed);
      const press = (action: number) => (sample: { x: number; y: number }) => {
        sendItemAction(opaqueId, action, sample.x, sample.y);
      };
      if (!menu?.menuOnly) sink.onClick(id, press(1), { signal });
      if (!menu) sink.onContextMenu(id, press(3), { signal });
    };
    const sendNoticeReply = (noticeId: number, reason: number, key = ""): void => {
      if (closed || stopped) return;
      const keyBytes = new TextEncoder().encode(key);
      if (keyBytes.length > 64) return;
      const body = new Uint8Array(10 + keyBytes.length);
      body.set([ITEM_MAGIC, ITEM_VERSION, NOTICE_REPLY]);
      write32(body, 3, noticeId);
      body[7] = reason;
      write16(body, 8, keyBytes.length);
      body.set(keyBytes, 10);
      const packet = new Uint8Array(4 + body.length);
      write32(packet, 0, body.length);
      packet.set(body, 4);
      conn.write(packet);
    };
    const sendMenuAction = (opaqueId: string, rowId: number, revision: number): void => {
      const id = itemId(opaqueId);
      if (closed || stopped || !ids.has(id) || menus.get(id)?.revision !== revision) return;
      const idBytes = new TextEncoder().encode(opaqueId);
      const body = new Uint8Array(13 + idBytes.length);
      body.set([ITEM_MAGIC, ITEM_VERSION, MENU_ACTION]);
      write16(body, 3, idBytes.length);
      write32(body, 5, rowId);
      write32(body, 9, revision);
      body.set(idBytes, 13);
      const packet = new Uint8Array(body.length + 4);
      write32(packet, 0, body.length);
      packet.set(body, 4);
      conn.write(packet);
    };
    const sendButton = (xid: number, button: number, x: number, y: number): void => {
      if (closed || stopped || !ids.has(iconId(xid))) return;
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
      if (kind === ITEM_MAGIC) {
        // Notification v2 adds urgency; all other item frames remain v1.
        if (bytes.length < 3 || (bytes[1] !== ITEM_VERSION && bytes[1] !== 2)) return;
        const event = bytes[2];
        if (bytes[1] === 2 && event !== NOTICE_UPSERT) return;
        if (event === MENU_LAYOUT) {
          if (bytes.length < 11) return;
          const idSize = uint16(bytes, 3);
          const count = bytes[5];
          const menuOnly = bytes[6];
          const revision = uint32(bytes, 7);
          if (
            count === undefined ||
            idSize > 192 ||
            count > 64 ||
            menuOnly === undefined ||
            menuOnly > 1 ||
            bytes.length < 11 + idSize
          )
            return;
          const opaqueId = readItemId(bytes.subarray(11, 11 + idSize));
          if (!opaqueId) return;
          const id = itemId(opaqueId);
          if (!items.has(opaqueId) || owners.get(id) !== conn) return;
          let offset = 11 + idSize;
          const root = new Menu();
          const byRow = new Map<number, Menu>();
          for (let index = 0; index < count; index++) {
            if (offset + 10 > bytes.length) return;
            const rowId = uint32(bytes, offset);
            const parentId = uint32(bytes, offset + 4);
            const flags = bytes[offset + 8];
            const labelSize = bytes[offset + 9];
            offset += 10;
            if (
              flags === undefined ||
              labelSize === undefined ||
              !rowId ||
              byRow.has(rowId) ||
              flags & ~127 ||
              labelSize > 128 ||
              offset + labelSize > bytes.length ||
              (parentId !== 0 && !byRow.has(parentId))
            )
              return;
            let label: string;
            try {
              label = strictDecoder.decode(bytes.subarray(offset, offset + labelSize));
            } catch {
              return;
            }
            offset += labelSize;
            const row = new Menu(label).enabled(!(flags & 1)).visible(!(flags & 2));
            if (flags & 16) row.separator();
            if (flags & 8) row.indicator("radio").checked(!!(flags & 4));
            else if (flags & 64) row.indicator("check").checked(!!(flags & 4));
            if (!(flags & (1 | 2 | 16 | 32)))
              row.onClick(() => {
                sendMenuAction(opaqueId, rowId, revision);
              });
            const parent = parentId ? byRow.get(parentId) : root;
            if (!parent) return;
            parent.add(row);
            byRow.set(rowId, row);
          }
          if (offset !== bytes.length) return;
          if (count) {
            menus.set(id, { tree: root, menuOnly: !!menuOnly, revision });
          } else menus.delete(id);
          if (ids.has(id)) {
            sink.update(id, { menu: count ? root : null });
            passOn(id, opaqueId);
          }
          return;
        }
        if (event === NOTICE_REMOVE) {
          if (bytes.length !== 7) return;
          const noticeId = uint32(bytes, 3);
          const notice = notices.get(noticeId);
          if (!notice) return;
          notice.active = false;
          notice.handle?.dismiss();
          notices.delete(noticeId);
          return;
        }
        if (event === NOTICE_UPSERT) {
          if (bytes.length < 16) return;
          const version = bytes[1];
          if (version === 2 && bytes.length < 17) return;
          const noticeId = uint32(bytes, 3);
          const titleSize = uint16(bytes, 7);
          const bodySize = uint16(bytes, 9);
          const actionCount = bytes[11];
          const timeout = uint32(bytes, 12) | 0;
          const urgency = version === 2 ? bytes[16] : 1;
          if (
            actionCount === undefined ||
            urgency === undefined ||
            !noticeId ||
            titleSize > 256 ||
            bodySize > 4096 ||
            actionCount > 8 ||
            urgency > 2
          )
            return;
          let offset = version === 2 ? 17 : 16;
          if (offset + titleSize + bodySize > bytes.length) return;
          let title: string;
          let body: string;
          try {
            title = strictDecoder.decode(bytes.subarray(offset, offset + titleSize));
            offset += titleSize;
            body = strictDecoder.decode(bytes.subarray(offset, offset + bodySize));
            offset += bodySize;
          } catch {
            return;
          }
          const keys: string[] = [];
          const visibleActions: { key: string; label: string }[] = [];
          for (let index = 0; index < actionCount; index++) {
            if (offset + 2 > bytes.length) return;
            const keySize = bytes[offset++];
            const labelSize = bytes[offset++];
            if (
              keySize === undefined ||
              labelSize === undefined ||
              !keySize ||
              keySize > 64 ||
              labelSize > 64 ||
              offset + keySize + labelSize > bytes.length
            )
              return;
            try {
              const key = strictDecoder.decode(bytes.subarray(offset, offset + keySize));
              keys.push(key);
              offset += keySize;
              const label = strictDecoder.decode(bytes.subarray(offset, offset + labelSize));
              if (key !== "default") visibleActions.push({ key, label });
              offset += labelSize;
            } catch {
              return;
            }
          }
          if (offset !== bytes.length) return;
          const defaultAction = keys.indexOf("default");
          const prior = notices.get(noticeId);
          if (prior) {
            prior.active = false;
            prior.handle?.dismiss();
          }
          const current = { handle: null as GuestNotification | null, active: true };
          notices.set(noticeId, current);
          current.handle = showNotice(
            body,
            {
              title,
              actions: visibleActions.map(({ label }) => label),
              timeout: timeout < 0 ? 4500 : Math.min(timeout, 86400000),
              urgency: urgency as 0 | 1 | 2,
            },
            (index) => {
              const action = visibleActions[index];
              if (action && current.active && notices.get(noticeId) === current)
                sendNoticeReply(noticeId, 0, action.key);
            },
            (reason) => {
              if (!current.active || closed || notices.get(noticeId) !== current) return;
              current.active = false;
              notices.delete(noticeId);
              sendNoticeReply(noticeId, reason);
            },
            defaultAction < 0
              ? undefined
              : () => {
                  if (current.active && notices.get(noticeId) === current)
                    sendNoticeReply(noticeId, 0, "default");
                },
          );
          return;
        }
        if (bytes.length < 5) return;
        const idSize = uint16(bytes, 3);
        if (idSize > 192) return;
        if (event === ITEM_REMOVE) {
          if (bytes.length !== 5 + idSize) return;
          const opaqueId = readItemId(bytes.subarray(5));
          if (!opaqueId) return;
          const id = itemId(opaqueId);
          items.delete(opaqueId);
          menus.delete(id);
          if (ids.delete(id) && owners.get(id) === conn) {
            sink.remove(id);
            owners.delete(id);
          }
          return;
        }
        if (event !== ITEM_UPSERT || bytes.length < 10) return;
        const labelSize = uint16(bytes, 5);
        const width = bytes[7];
        const height = bytes[8];
        const status = bytes[9]; // 0 Passive, 1 Active, 2 NeedsAttention
        if (
          width === undefined ||
          height === undefined ||
          status === undefined ||
          labelSize > 256 ||
          width > 64 ||
          height > 64 ||
          status > 2 ||
          (width === 0) !== (height === 0) ||
          bytes.length !== 10 + idSize + labelSize + width * height * 4
        )
          return;
        const opaqueId = readItemId(bytes.subarray(10, 10 + idSize));
        if (!opaqueId) return;
        const id = itemId(opaqueId);
        if (owners.has(id) && owners.get(id) !== conn) return;
        const label = decoder.decode(bytes.subarray(10 + idSize, 10 + idSize + labelSize));
        const pixels = bytes.slice(10 + idSize + labelSize);
        items.set(opaqueId, { label, status, width, height, pixels });
        if (status === 0) {
          menus.delete(id);
          if (ids.delete(id) && owners.get(id) === conn) {
            sink.remove(id);
            owners.delete(id);
          }
          return;
        }
        const fresh = !ids.has(id);
        if (fresh)
          sink.add({
            id,
            label,
            icon: null,
            attention: status === 2,
            menu: menus.get(id)?.tree ?? null,
          });
        else sink.update(id, { label, attention: status === 2 });
        sink.setPixels(id, width, height, pixels);
        if (!fresh) return;
        ids.add(id);
        owners.set(id, conn);
        passOn(id, opaqueId);
        return;
      }
      if (kind === 82 && bytes.length === 5) {
        // R: remove
        const id = iconId(uint32(bytes, 1));
        if (ids.delete(id) && owners.get(id) === conn) {
          sink.remove(id);
          owners.delete(id);
        }
        return;
      }
      if (kind !== 73 || bytes.length < 10) return; // I: icon pixels
      const xid = uint32(bytes, 1);
      const width = bytes[5];
      const height = bytes[6];
      const labelSize = uint16(bytes, 7);
      if (
        width === undefined ||
        height === undefined ||
        !width ||
        !height ||
        width > 64 ||
        height > 64 ||
        labelSize > 256 ||
        bytes.length !== 9 + labelSize + width * height * 4
      )
        return;
      const id = iconId(xid);
      if (owners.has(id) && owners.get(id) !== conn) return;
      const label = decoder.decode(bytes.subarray(9, 9 + labelSize)) || "Linux notification";
      const fresh = !ids.has(id);
      if (fresh) sink.add({ id, label, icon: null });
      else sink.update(id, { label });
      sink.setPixels(id, width, height, bytes.subarray(9 + labelSize));
      if (!fresh) return;
      ids.add(id);
      owners.set(id, conn);
      sink.onClick(id, (sample) => {
        sendButton(xid, 1, sample.x, sample.y);
      });
      sink.onContextMenu(id, (sample) => {
        if (!ids.has(id)) return;
        onX11ContextMenu?.(sample.x, sample.y);
        sendButton(xid, 3, sample.x, sample.y);
      });
    }

    conn.onData((chunk) => {
      if (stopped || closed) return;
      const combined = new Uint8Array(pending.length + chunk.length);
      combined.set(pending);
      combined.set(chunk, pending.length);
      let offset = 0;
      while (combined.length - offset >= 4) {
        const length = uint32(combined, offset);
        if (length > MAX_FRAME) {
          conn.close?.();
          release();
          return;
        }
        if (combined.length - offset < 4 + length) break;
        frame(combined.subarray(offset + 4, offset + 4 + length));
        offset += 4 + length;
      }
      pending = combined.slice(offset);
    });
    conn.onClose?.(release);
  });

  return () => {
    stopped = true;
    device.unlisten?.(GUEST_TRAY_PORT);
    for (const [conn, release] of connections) {
      conn.close?.();
      release();
    }
  };
}
