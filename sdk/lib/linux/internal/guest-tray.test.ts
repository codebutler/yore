import { required as requireFixture } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { serveGuestTray, GUEST_TRAY_PORT } from "./guest-tray.ts";
import * as tray from "../../../system/tray.ts";
import type { notifyGuest } from "../../../system/notify/internal/guest.ts";
import type { Menu } from "../../../gui/toolkit.ts";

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
      Object.assign(
        requireFixture(icons.get(id), "guest-tray.test.ts:42: expected icons.get(id)"),
        patch,
      );
    },
    setPixels(id: string, _width: number, _height: number, pixels: Uint8Array) {
      requireFixture(icons.get(id), "guest-tray.test.ts:45: expected icons.get(id)").pixels =
        new Uint8Array(pixels);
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
  requireFixture(accept, "guest-tray.test.ts:57: expected accept")(connection);
  const xid = 0x12345678;
  const id = `linux:x11:${String(xid)}`;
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
  requireFixture(onData, "guest-tray.test.ts:73: expected onData")(packet.subarray(0, 3));
  expect(icons.has(id)).toBe(false);
  requireFixture(onData, "guest-tray.test.ts:75: expected onData")(packet.subarray(3, 11));
  expect(icons.has(id)).toBe(false);
  requireFixture(onData, "guest-tray.test.ts:77: expected onData")(packet.subarray(11));
  expect(icons.get(id)?.label).toBe("Chat");
  expect(Array.from(icons.get(id)?.pixels ?? [])).toEqual(Array.from(pixels));

  const click = clicks.get(id);
  expect(click).toBeFunction();
  requireFixture(
    click,
    "guest-tray.test.ts:83: expected click",
  )({ x: 900, y: 550 } as Parameters<NonNullable<typeof click>>[0]);
  expect(replies).toHaveLength(1);
  expect(replies[0]?.[4]).toBe(66);
  expect(new DataView(replies[0].buffer).getUint32(5, true)).toBe(xid);
  expect(replies[0]?.[9]).toBe(1);
  expect(new DataView(replies[0].buffer).getUint16(10, true)).toBe(900);

  requireFixture(onClose, "guest-tray.test.ts:90: expected onClose")();
  expect(icons.has(id)).toBe(false);
  stop();
});

test("a versioned Wayland item updates attention, hides when passive, and routes actions by ID", () => {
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
    listen(_port: number, cb: (conn: typeof connection) => void) {
      accept = cb;
    },
  };
  const icons = new Map<string, { label?: string; attention?: boolean; pixels?: Uint8Array }>();
  const clicks = new Map<string, Parameters<typeof tray.onClick>[1]>();
  const sink = {
    add(spec: Parameters<typeof tray.add>[0]) {
      icons.set(spec.id, { label: spec.label, attention: spec.attention });
    },
    update(id: string, patch: Parameters<typeof tray.update>[1]) {
      Object.assign(
        requireFixture(icons.get(id), "guest-tray.test.ts:125: expected icons.get(id)"),
        patch,
      );
    },
    setPixels(id: string, _width: number, _height: number, pixels: Uint8Array) {
      requireFixture(icons.get(id), "guest-tray.test.ts:128: expected icons.get(id)").pixels =
        pixels.slice();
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
  requireFixture(accept, "guest-tray.test.ts:140: expected accept")(connection);

  const opaqueId = new TextEncoder().encode(":1.7:/StatusNotifierItem");
  const id = "linux:sni::1.7:/StatusNotifierItem";
  const label = new TextEncoder().encode("IRC");
  const pixels = Uint8Array.of(255, 0, 0, 255);
  function upsert(status: number): Uint8Array {
    const body = new Uint8Array(10 + opaqueId.length + label.length + pixels.length);
    const view = new DataView(body.buffer);
    body.set([71, 1, 1], 0);
    view.setUint16(3, opaqueId.length, true);
    view.setUint16(5, label.length, true);
    body.set([1, 1, status], 7);
    body.set(opaqueId, 10);
    body.set(label, 10 + opaqueId.length);
    body.set(pixels, 10 + opaqueId.length + label.length);
    const packet = new Uint8Array(body.length + 4);
    new DataView(packet.buffer).setUint32(0, body.length, true);
    packet.set(body, 4);
    return packet;
  }

  const active = upsert(1);
  requireFixture(onData, "guest-tray.test.ts:163: expected onData")(active.subarray(0, 7));
  expect(icons.size).toBe(0);
  requireFixture(onData, "guest-tray.test.ts:165: expected onData")(active.subarray(7));
  expect(icons.get(id)).toMatchObject({ label: "IRC", attention: false });
  expect(icons.get(id)?.pixels).toEqual(pixels);
  const oldClick = requireFixture(
    clicks.get(id),
    "guest-tray.test.ts:167: expected clicks.get(id)",
  );
  oldClick({ x: 42, y: 80 } as Parameters<typeof oldClick>[0]);
  expect(replies).toHaveLength(1);
  const reply = replies[0];
  expect(reply.subarray(4, 7)).toEqual(Uint8Array.of(71, 1, 3));
  expect(reply[9]).toBe(1);
  expect(new DataView(reply.buffer).getUint16(10, true)).toBe(42);
  expect(new TextDecoder().decode(reply.subarray(14))).toBe(":1.7:/StatusNotifierItem");

  requireFixture(onData, "guest-tray.test.ts:177: expected onData")(upsert(2));
  expect(icons.get(id)?.attention).toBe(true);
  requireFixture(onData, "guest-tray.test.ts:179: expected onData")(upsert(0));
  expect(icons.has(id)).toBe(false);
  oldClick({ x: 10, y: 10 } as Parameters<typeof oldClick>[0]);
  expect(replies).toHaveLength(1);
  requireFixture(onClose, "guest-tray.test.ts:183: expected onClose")();
  stop();
});

test("XEmbed and SNI connections coexist and close independently", () => {
  type Connection = {
    onData(cb: (bytes: Uint8Array) => void): void;
    onClose(cb: () => void): void;
    write(bytes: Uint8Array): void;
    close(): void;
  };
  let accept: ((conn: Connection) => void) | undefined;
  const icons = new Set<string>();
  const sink = {
    add(spec: Parameters<typeof tray.add>[0]) {
      icons.add(spec.id);
    },
    update() {},
    setPixels() {},
    remove(id: string) {
      icons.delete(id);
    },
    onClick() {},
    onContextMenu() {},
  };
  const stop = serveGuestTray(
    {
      listen(_port, cb) {
        accept = cb;
      },
    },
    sink,
  );
  function connection() {
    let data: ((bytes: Uint8Array) => void) | undefined;
    let closed: (() => void) | undefined;
    const conn: Connection = {
      onData(cb) {
        data = cb;
      },
      onClose(cb) {
        closed = cb;
      },
      write() {},
      close() {
        closed?.();
      },
    };
    requireFixture(accept, "guest-tray.test.ts:231: expected accept")(conn);
    return {
      send(body: Uint8Array) {
        const packet = new Uint8Array(body.length + 4);
        new DataView(packet.buffer).setUint32(0, body.length, true);
        packet.set(body, 4);
        requireFixture(data, "guest-tray.test.ts:237: expected data")(packet);
      },
      close: conn.close.bind(conn),
    };
  }
  const x11 = connection();
  x11.send(Uint8Array.of(73, 1, 0, 0, 0, 1, 1, 0, 0, 255, 0, 0, 255));
  expect(icons.has("linux:x11:1")).toBe(true);
  const sni = connection();
  sni.send(Uint8Array.of(71, 1, 1, 1, 0, 0, 0, 1, 1, 1, 97, 0, 255, 0, 255));
  expect(icons).toEqual(new Set(["linux:x11:1", "linux:sni:a"]));
  x11.close();
  expect(icons).toEqual(new Set(["linux:sni:a"]));
  sni.close();
  expect(icons.size).toBe(0);
  stop();
});

test("guest notification preserves action keys and reports closure", () => {
  let accept:
    | ((conn: {
        onData(cb: (bytes: Uint8Array) => void): void;
        write(bytes: Uint8Array): void;
      }) => void)
    | undefined;
  let onData: ((bytes: Uint8Array) => void) | undefined;
  const replies: Uint8Array[] = [];
  const connection = {
    onData(cb: (bytes: Uint8Array) => void) {
      onData = cb;
    },
    write(bytes: Uint8Array) {
      replies.push(bytes);
    },
  };
  let action: ((index: number) => void) | undefined;
  let close: ((reason: 1 | 2 | 3) => void) | undefined;
  let defaultAction: (() => void) | undefined;
  let urgency: number | undefined;
  let dismissed = false;
  const showNotice: typeof notifyGuest = (_body, _opts, onAction, onClose, onDefault) => {
    urgency = _opts.urgency;
    action = onAction;
    close = onClose;
    defaultAction = onDefault;
    return {
      dismiss() {
        dismissed = true;
      },
    } as ReturnType<typeof notifyGuest>;
  };
  const sink = {
    add() {},
    update() {},
    setPixels() {},
    remove() {},
    onClick() {},
    onContextMenu() {},
  };
  const stop = serveGuestTray(
    {
      listen(_port, cb) {
        accept = cb;
      },
    },
    sink,
    showNotice,
  );
  requireFixture(accept, "guest-tray.test.ts:305: expected accept")(connection);
  const title = new TextEncoder().encode("IRC");
  const body = new TextEncoder().encode("A message");
  const keys = ["default", "reply"];
  const labels = ["Open", "Reply to sender"];
  const encoded = keys.map((key, index) => [
    new TextEncoder().encode(key),
    new TextEncoder().encode(labels[index]),
  ]);
  const size =
    16 +
    title.length +
    body.length +
    encoded.reduce((n, [key, label]) => n + 2 + key.length + label.length, 0);
  const frame = new Uint8Array(size + 4);
  const view = new DataView(frame.buffer);
  view.setUint32(0, size, true);
  frame.set([71, 1, 4], 4);
  view.setUint32(7, 23, true);
  view.setUint16(11, title.length, true);
  view.setUint16(13, body.length, true);
  frame[15] = 2;
  view.setInt32(16, 0, true);
  let offset = 20;
  frame.set(title, offset);
  offset += title.length;
  frame.set(body, offset);
  offset += body.length;
  for (const [key, label] of encoded) {
    frame[offset++] = key.length;
    frame[offset++] = label.length;
    frame.set(key, offset);
    offset += key.length;
    frame.set(label, offset);
    offset += label.length;
  }
  requireFixture(onData, "guest-tray.test.ts:341: expected onData")(frame);
  expect(urgency).toBe(1);
  expect(action).toBeFunction();
  expect(defaultAction).toBeFunction();
  requireFixture(action, "guest-tray.test.ts:345: expected action")(0);
  requireFixture(defaultAction, "guest-tray.test.ts:346: expected defaultAction")();
  expect(replies.map((reply) => new TextDecoder().decode(reply.subarray(14)))).toEqual([
    "reply",
    "default",
  ]);
  requireFixture(close, "guest-tray.test.ts:351: expected close")(2);
  expect(replies[2]?.[11]).toBe(2);
  const remove = Uint8Array.of(7, 0, 0, 0, 71, 1, 5, 23, 0, 0, 0);
  requireFixture(onData, "guest-tray.test.ts:354: expected onData")(remove);
  expect(dismissed).toBe(false);
  const critical = new Uint8Array(frame.length + 1);
  critical.set(frame.subarray(0, 20));
  critical[5] = 2;
  new DataView(critical.buffer).setUint32(0, size + 1, true);
  new DataView(critical.buffer).setUint32(7, 24, true);
  critical[20] = 2;
  critical.set(frame.subarray(20), 21);
  requireFixture(onData, "guest-tray.test.ts:363: expected onData")(critical);
  expect(urgency).toBe(2);
  stop();
});

test("SNI D-Bus menu projects bounded rows and sends selected item IDs", () => {
  let accept: ((conn: typeof connection) => void) | undefined;
  let onData: ((bytes: Uint8Array) => void) | undefined;
  const replies: Uint8Array[] = [];
  const connection = {
    onData(cb: (bytes: Uint8Array) => void) {
      onData = cb;
    },
    write(bytes: Uint8Array) {
      replies.push(bytes);
    },
  };
  const clicks = new Map<string, Parameters<typeof tray.onClick>[1]>();
  const contexts = new Map<string, Parameters<typeof tray.onContextMenu>[1]>();
  const projection: { menu: Menu | null } = { menu: null };
  let opened: Menu | null = null;
  const sink = {
    add() {},
    update(_id: string, patch: Parameters<typeof tray.update>[1]) {
      projection.menu = patch.menu ?? null;
    },
    setPixels() {},
    remove() {},
    onClick(id: string, handler: Parameters<typeof tray.onClick>[1]) {
      clicks.set(id, handler);
    },
    onContextMenu(id: string, handler: Parameters<typeof tray.onContextMenu>[1]) {
      contexts.set(id, handler);
    },
  };
  const stop = serveGuestTray(
    {
      listen(_port, cb) {
        accept = cb;
      },
    },
    sink,
    undefined,
    (menu) => {
      opened = menu;
    },
  );
  requireFixture(accept, "guest-tray.test.ts:410: expected accept")(connection);
  function send(body: Uint8Array) {
    const packet = new Uint8Array(body.length + 4);
    new DataView(packet.buffer).setUint32(0, body.length, true);
    packet.set(body, 4);
    requireFixture(onData, "guest-tray.test.ts:415: expected onData")(packet);
  }
  const opaque = new TextEncoder().encode("fixture");
  const icon = new Uint8Array(10 + opaque.length + 4);
  icon.set([71, 1, 1], 0);
  new DataView(icon.buffer).setUint16(3, opaque.length, true);
  icon.set([1, 1, 1], 7);
  icon.set(opaque, 10);
  icon.set([255, 0, 0, 255], 10 + opaque.length);
  send(icon);

  const rows = [
    { id: 1, parent: 0, flags: 0, label: "Open" },
    { id: 2, parent: 0, flags: 68, label: "Alerts" },
    { id: 3, parent: 0, flags: 1, label: "Exit" },
  ];
  const body = new Uint8Array(
    11 + opaque.length + rows.reduce((n, row) => n + 10 + row.label.length, 0),
  );
  body.set([71, 1, 7], 0);
  new DataView(body.buffer).setUint16(3, opaque.length, true);
  body[5] = rows.length;
  body[6] = 1; // ItemIsMenu: left click opens the projected menu.
  new DataView(body.buffer).setUint32(7, 42, true);
  body.set(opaque, 11);
  let offset = 11 + opaque.length;
  for (const row of rows) {
    new DataView(body.buffer).setUint32(offset, row.id, true);
    new DataView(body.buffer).setUint32(offset + 4, row.parent, true);
    body[offset + 8] = row.flags;
    body[offset + 9] = row.label.length;
    body.set(new TextEncoder().encode(row.label), offset + 10);
    offset += 10 + row.label.length;
  }
  send(body);
  expect(projection.menu).not.toBeNull();
  const menu = requireFixture(projection.menu, "guest-tray.test.ts:450: expected projected");
  expect(menu.items().map((row) => row.getText())).toEqual(["Open", "Alerts", "Exit"]);
  expect(menu.items()[1]?.isChecked()).toBe(true);
  expect(menu.items()[2]?.isEnabled()).toBe(false);
  requireFixture(
    clicks.get("linux:sni:fixture"),
    'guest-tray.test.ts:455: expected clicks.get("linux:sni:fixture")',
  )({ x: 10, y: 20 } as Parameters<Parameters<typeof tray.onClick>[1]>[0]);
  expect(opened).toBe(menu);
  requireFixture(
    contexts.get("linux:sni:fixture"),
    'guest-tray.test.ts:459: expected contexts.get("linux:sni:fixture")',
  )({ x: 10, y: 20 } as Parameters<Parameters<typeof tray.onContextMenu>[1]>[0]);
  expect(opened).toBe(menu);
  menu.items()[0].click();
  expect(replies).toHaveLength(1);
  expect(replies[0]?.subarray(4, 7)).toEqual(Uint8Array.of(71, 1, 8));
  expect(new DataView(replies[0].buffer).getUint32(9, true)).toBe(1);
  expect(new DataView(replies[0].buffer).getUint32(13, true)).toBe(42);
  new DataView(body.buffer).setUint32(7, 43, true);
  send(body);
  menu.items()[0].click();
  expect(replies).toHaveLength(1);
  const remove = new Uint8Array(5 + opaque.length);
  remove.set([71, 1, 2], 0);
  new DataView(remove.buffer).setUint16(3, opaque.length, true);
  remove.set(opaque, 5);
  send(remove);
  menu.items()[0].click();
  expect(replies).toHaveLength(1);
  stop();
});
