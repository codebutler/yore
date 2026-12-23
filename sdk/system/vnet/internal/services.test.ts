import { required } from "../../../std/testing/required.ts";
import { loadTcpipTestModule, type TcpipTestModule } from "./tcpip-test.ts";
// Tests for the vnet host-services seam (sdk/system/vnet/internal/services.js) — the registry
// mechanics against a fake stack, plus a REAL end-to-end pass over the
// vendored tcpip.js lwIP stack: the /Ctl protocol (sdk/lib/emulator/internal/guest-ctl/tcp.js) and
// the 9P-over-TCP export (sdk/system/vnet/internal/ninep-tcp.js) answered on a loopback connection,
// exactly the byte flow a Machines guest sees at the gateway.
import { test, expect, describe, beforeAll, beforeEach } from "bun:test";
import {
  registerService,
  registerUdpService,
  setServiceHandler,
  attachAll,
  detachAll,
  listServices,
  connSurface,
  unregisterService,
} from "./services.ts";
import { ownSide } from "./own-side.ts";
import { serveCtlTcp } from "./guest-ctl/tcp.ts";
import { serveNinePTcp, NINEP_TCP_PORT } from "./ninep-tcp.ts";
import { CTL_PORT } from "./guest-ctl/protocol.ts";
import { createNinePServer } from "../../../../vendor/linux-wasm/runtime/ninep/server.ts";
import { MemVfs } from "../../../../vendor/linux-wasm/runtime/ninep/mem-vfs.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

// ── real tcpip.js stack ─────────────────────────────────────────────────────
// The vendored bundle's node-mode wasm loader is broken outside the browser
// (its inlined readable-stream shim has a stub Readable.toWeb), so hide the
// node version marker for the import: the bundle then takes its fetch() path,
// and bun's fetch supports file:// URLs. Browser behavior is untouched.
let createStack: TcpipTestModule["createStack"];
beforeAll(async () => {
  ({ createStack } = await loadTcpipTestModule());
});

/** Collect one reply (possibly chunked) from a reader until `pred` says done. */
async function readUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  pred: (bytes: Uint8Array) => boolean,
) {
  let buf = new Uint8Array(0);
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    const next = new Uint8Array(buf.length + value.length);
    next.set(buf, 0);
    next.set(value, buf.length);
    buf = next;
    if (pred(buf)) break;
  }
  return buf;
}

/** This computer without a key, on the default LAN. */
const own = ownSide({
  pubkey: () => null,
  gatewayCidr: "10.0.2.1/24",
  gatewayCidr6: "fdcb:0:0:2::1/64",
});

describe("vnet services registry", () => {
  test("duplicate port registration throws; unregister frees it", () => {
    const a = registerService({ port: 7777, label: "a", onConnection() {} });
    expect(() => registerService({ port: 7777, label: "b", onConnection() {} })).toThrow(
      /already registered/,
    );
    a.unregister();
    const b = registerService({ port: 7777, label: "b", onConnection() {} });
    b.unregister();
  });

  test("attachAll starts listeners; detachAll marks them down", async () => {
    const stack = await createStack();
    const seen = [];
    const svc = registerService({
      port: 7801,
      label: "echo",
      onConnection(conn) {
        seen.push(conn);
      },
    });
    await attachAll(stack, own);
    expect(listServices().find((s) => s.port === 7801)?.listening).toBe(true);

    const c = await stack.tcp.connect({ host: "127.0.0.1", port: 7801 });
    // Give the accept loop a tick to dispatch.
    await new Promise((r) => setTimeout(r, 50));
    expect(seen.length).toBe(1);

    detachAll();
    expect(listServices().find((s) => s.port === 7801)?.listening).toBe(false);
    svc.unregister();
    c.writable
      .getWriter()
      .close()
      .catch(() => {});
  });

  test("setServiceHandler rebinds without a second listen", async () => {
    const stack = await createStack();
    const first = [];
    const second = [];
    const svc = registerService({
      port: 7802,
      label: "a",
      onConnection(conn) {
        first.push(conn);
      },
    });
    await attachAll(stack, own);
    setServiceHandler(7802, (conn) => second.push(conn), "b");
    expect(listServices().find((s) => s.port === 7802)?.label).toBe("b");

    const c = await stack.tcp.connect({ host: "127.0.0.1", port: 7802 });
    await new Promise((r) => setTimeout(r, 50));
    expect(first.length).toBe(0);
    expect(second.length).toBe(1);

    detachAll();
    svc.unregister();
    c.writable
      .getWriter()
      .close()
      .catch(() => {});
  });

  test("UDP service receives endpoint metadata and replies through lwIP", async () => {
    const stack = await createStack();
    const seen: {
      host: string;
      port: number;
      local: { address: string; port: number } | undefined;
      data: string;
    }[] = [];
    const svc = registerUdpService({
      port: 7803,
      label: "UDP echo",
      async onDatagram(datagram) {
        seen.push({
          host: datagram.host,
          port: datagram.port,
          local: datagram.local,
          data: dec.decode(datagram.data),
        });
        await datagram.reply(datagram.data);
      },
    });
    await attachAll(stack, own);
    const status = listServices().find((s) => s.protocol === "udp" && s.port === 7803);
    expect(status).toMatchObject({ label: "UDP echo", listening: true });

    const client = await stack.udp.open();
    await client.writable.getWriter().write({
      host: "::1",
      port: 7803,
      data: enc.encode("udp-loopback"),
    });
    const reply = await Promise.race([
      client.readable.getReader().read(),
      new Promise<never>((_, reject) => {
        setTimeout(() => {
          reject(new Error("UDP reply timeout"));
        }, 1000);
      }),
    ]);
    expect(dec.decode(required(reply.value, "UDP response is present").data)).toBe("udp-loopback");
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      host: "::1",
      local: { address: "::1", port: 7803 },
      data: "udp-loopback",
    });

    svc.unregister();
    expect(listServices().some((s) => s.protocol === "udp" && s.port === 7803)).toBe(false);
    detachAll();
    await client.close();
  });
});

describe("guest services over the real stack (loopback)", () => {
  // vnet.enable() in sibling files (recycle-delivery, pool-exhaustion) can
  // leave ensureGuestServices' :564/:1024/:80 registrations in this process;
  // steal the ports back so these loopback tests own the handlers.
  beforeEach(() => {
    unregisterService(CTL_PORT);
    unregisterService(NINEP_TCP_PORT);
    unregisterService(80);
  });

  test("/Ctl round-trip: CLIPSET, CLIPGET, OPEN, bad verb", async () => {
    const stack = await createStack();
    let clip = "";
    const opened: string[] = [];
    const svc = serveCtlTcp({
      openApp: (id) => opened.push(id),
      openPath: () => {},
      isAppId: () => true,
      getClipboard: () => clip,
      setClipboard: (s) => {
        clip = s;
      },
      notify: () => {},
    });
    expect(svc.port).toBe(CTL_PORT);
    await attachAll(stack, own);

    const c = await stack.tcp.connect({ host: "127.0.0.1", port: CTL_PORT });
    const w = c.writable.getWriter();
    const r = c.readable.getReader();

    // CLIPSET "hello\nguest" (binary-safe payload with a newline)
    const payload = "hello\nguest";
    await w.write(enc.encode(`CLIPSET ${String(payload.length)}\n${payload}`));
    let reply = dec.decode(await readUntil(r, (b) => dec.decode(b).startsWith("OK")));
    expect(reply).toBe("OK 0\n");
    expect(clip).toBe(payload);

    // CLIPGET returns it
    await w.write(enc.encode("CLIPGET 0\n"));
    reply = dec.decode(await readUntil(r, (b) => dec.decode(b).includes("\n" + payload)));
    expect(reply).toBe(`OK ${String(payload.length)}\n${payload}`);

    // OPEN calc
    await w.write(enc.encode("OPEN 4\ncalc"));
    reply = dec.decode(await readUntil(r, (b) => dec.decode(b).startsWith("OK")));
    expect(reply).toBe("OK 0\n");
    expect(opened).toEqual(["calc"]);

    // Unknown verb → ERR, connection stays usable
    await w.write(enc.encode("BOGUS 0\n"));
    reply = dec.decode(await readUntil(r, (b) => dec.decode(b).startsWith("ERR")));
    expect(reply).toContain("unknown verb");

    detachAll();
    svc.unregister();
    w.close().catch(() => {});
  });

  test("9P over TCP: Tversion + Tattach + Twalk against a MemVfs export", async () => {
    const stack = await createStack();
    const vfs = new MemVfs();
    await vfs.mkdir("/Docs");
    await vfs.write("/Docs/hi.txt", { type: "file", body: "hello 9p" });
    const server = createNinePServer({ vfs, msize: 65536 });
    const svc = serveNinePTcp(server);
    expect(svc.port).toBe(NINEP_TCP_PORT);
    await attachAll(stack, own);

    const c = await stack.tcp.connect({ host: "127.0.0.1", port: NINEP_TCP_PORT });
    const w = c.writable.getWriter();
    const r = c.readable.getReader();

    // Frame builder: size[4] type[1] tag[2] + body
    const msg = (type: number, tag: number, body: Uint8Array) => {
      const f = new Uint8Array(7 + body.length);
      const dv = new DataView(f.buffer);
      dv.setUint32(0, f.length, true);
      f[4] = type;
      dv.setUint16(5, tag, true);
      f.set(body, 7);
      return f;
    };
    const str = (s: string) => {
      const b = enc.encode(s);
      const out = new Uint8Array(2 + b.length);
      new DataView(out.buffer).setUint16(0, b.length, true);
      out.set(b, 2);
      return out;
    };
    const u32 = (n: number) => {
      const b = new Uint8Array(4);
      new DataView(b.buffer).setUint32(0, n >>> 0, true);
      return b;
    };
    const cat = (...parts: Uint8Array[]) => {
      const len = parts.reduce((n, p) => n + p.length, 0);
      const out = new Uint8Array(len);
      let o = 0;
      for (const p of parts) {
        out.set(p, o);
        o += p.length;
      }
      return out;
    };
    const wholeFrame = (b: Uint8Array) =>
      b.length >= 4 && b.length >= new DataView(b.buffer, b.byteOffset).getUint32(0, true);

    // Tversion(100): msize[4] version[s] → Rversion(101)
    await w.write(msg(100, 0xffff, cat(u32(65536), str("9P2000.L"))));
    let reply = await readUntil(r, wholeFrame);
    expect(reply[4]).toBe(101);

    // Tattach(104): fid afid uname[s] aname[s] n_uname[4] → Rattach(105)
    await w.write(msg(104, 1, cat(u32(1), u32(0xffffffff), str("root"), str("/"), u32(0))));
    reply = await readUntil(r, wholeFrame);
    expect(reply[4]).toBe(105);

    // Twalk(110): fid newfid nwname[2] wname[s]... → Rwalk(111), 2 qids
    const nw = new Uint8Array(2);
    new DataView(nw.buffer).setUint16(0, 2, true);
    await w.write(msg(110, 2, cat(u32(1), u32(2), nw, str("Docs"), str("hi.txt"))));
    reply = await readUntil(r, wholeFrame);
    expect(reply[4]).toBe(111);
    expect(new DataView(reply.buffer, reply.byteOffset).getUint16(7, true)).toBe(2);

    detachAll();
    svc.unregister();
    w.close().catch(() => {});
  });
});

describe("connSurface", () => {
  test("adapts web streams to onData/write/onClose", async () => {
    const toGuest: Uint8Array[] = [];
    let pushIn: ReadableStreamDefaultController<Uint8Array> | undefined;
    const readable = new ReadableStream<Uint8Array>({
      start(c) {
        pushIn = c;
      },
    });
    const writable = new WritableStream<Uint8Array>({
      write(chunk) {
        toGuest.push(chunk);
      },
    });
    const surf = connSurface({ readable, writable });
    const got: string[] = [];
    let closed = false;
    surf.onData((b) => got.push(dec.decode(b)));
    surf.onClose(() => {
      closed = true;
    });
    required(pushIn, "Readable stream starts synchronously").enqueue(enc.encode("abc"));
    await new Promise((r) => setTimeout(r, 10));
    expect(got).toEqual(["abc"]);
    surf.write(enc.encode("xyz"));
    await new Promise((r) => setTimeout(r, 10));
    expect(toGuest.length).toBe(1);
    required(pushIn, "Readable stream starts synchronously").close();
    await new Promise((r) => setTimeout(r, 10));
    expect(closed).toBe(true);
  });
});
