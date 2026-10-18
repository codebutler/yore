import { expect, test } from "bun:test";
import { serveGuestTray, GUEST_TRAY_PORT } from "./guest-tray.ts";
import * as tray from "../../../system/tray.ts";

test("an X11 guest icon survives split vsock frames, accepts clicks, and leaves on disconnect", () => {
  let accept: ((conn: typeof connection) => void) | undefined;
  let onData: ((bytes: Uint8Array) => void) | undefined;
  let onClose: (() => void) | undefined;
  const replies: Uint8Array[] = [];
  const connection = {
    onData(cb: (bytes: Uint8Array) => void) {
      onData = cb;
    },
    onClose(cb: () => void) {
      onClose = cb;
    },
    write(bytes: Uint8Array) {
      replies.push(bytes);
    },
    close() {
      onClose?.();
    },
  };
  const device = {
    listen(port: number, cb: (conn: typeof connection) => void) {
      expect(port).toBe(GUEST_TRAY_PORT);
      accept = cb;
    },
    unlisten(port: number) {
      expect(port).toBe(GUEST_TRAY_PORT);
    },
  };
  const icons = new Map<string, { label?: string; pixels?: Uint8Array }>();
  const clicks = new Map<string, Parameters<typeof tray.onClick>[1]>();
  const sink = {
    add(spec: Parameters<typeof tray.add>[0]) {
      icons.set(spec.id, { label: spec.label });
    },
    update(id: string, patch: Parameters<typeof tray.update>[1]) {
      Object.assign(icons.get(id)!, patch);
    },
    setPixels(id: string, _width: number, _height: number, pixels: Uint8Array) {
      icons.get(id)!.pixels = new Uint8Array(pixels);
    },
    remove(id: string) {
      icons.delete(id);
    },
    onClick(id: string, handler: Parameters<typeof tray.onClick>[1]) {
      clicks.set(id, handler);
    },
    onContextMenu(_id: string, _handler: Parameters<typeof tray.onContextMenu>[1]) {},
  };
  const stop = serveGuestTray(device, sink);
  accept!(connection);
  const xid = 0x12345678;
  const id = `linux:x11:${xid}`;
  const label = new TextEncoder().encode("Chat");
  const pixels = Uint8Array.of(255, 0, 0, 255, 0, 0, 255, 255);
  const body = new Uint8Array(9 + label.length + pixels.length);
  body[0] = 73;
  new DataView(body.buffer).setUint32(1, xid, true);
  body[5] = 2;
  body[6] = 1;
  new DataView(body.buffer).setUint16(7, label.length, true);
  body.set(label, 9);
  body.set(pixels, 9 + label.length);
  const packet = new Uint8Array(4 + body.length);
  new DataView(packet.buffer).setUint32(0, body.length, true);
  packet.set(body, 4);
  onData!(packet.subarray(0, 3));
  expect(icons.has(id)).toBe(false);
  onData!(packet.subarray(3, 11));
  expect(icons.has(id)).toBe(false);
  onData!(packet.subarray(11));
  expect(icons.get(id)?.label).toBe("Chat");
  expect(Array.from(icons.get(id)?.pixels ?? [])).toEqual(Array.from(pixels));

  const click = clicks.get(id);
  expect(click).toBeFunction();
  click!({ x: 900, y: 550 } as Parameters<NonNullable<typeof click>>[0]);
  expect(replies).toHaveLength(1);
  expect(replies[0]?.[4]).toBe(66);
  expect(new DataView(replies[0]!.buffer).getUint32(5, true)).toBe(xid);
  expect(replies[0]?.[9]).toBe(1);
  expect(new DataView(replies[0]!.buffer).getUint16(10, true)).toBe(900);

  onClose!();
  expect(icons.has(id)).toBe(false);
  stop();
});
