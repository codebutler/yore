import { required } from "../../../std/testing/required.ts";
import { loadTcpipTestModule, type NetworkStack, type TcpipTestModule } from "./tcpip-test.ts";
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
  openWayIn,
  detachAll,
  listServices,
  connSurface,
  unregisterService,
  trackOpener,
  noteUdpOpener,
  type TcpConn,
} from "./services.ts";
import { heldAddress } from "./own-side.ts";
import { parseIp } from "./wan/codecs.ts";
import type { Opener, ServiceName } from "./reach.ts";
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

/** Only loopback is up on these stacks. */
const held = heldAddress(() => []);

/** A connection of this computer's own, opened for `opener`. */
function connectAs(stack: NetworkStack, opener: Opener, port: number, host = "127.0.0.1") {
  const connecting = stack.tcp.connect({ host, port });
  trackOpener(stack, opener, connecting);
  return connecting;
}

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
      service: "program",
      label: "echo",
      onConnection(conn) {
        seen.push(conn);
      },
    });
    await attachAll(stack, held);
    expect(listServices().find((s) => s.port === 7801)?.listening).toBe(true);

    const c = await connectAs(stack, "program", 7801);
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

  test("a port that is given up and taken again is served by the new one", async () => {
    const stack = await createStack();
    const served: string[] = [];
    const listen = (label: string) =>
      registerService({
        port: 7803,
        service: "program",
        label,
        onConnection: () => served.push(label),
      });
    const connect = async () => {
      const conn = await connectAs(stack, "program", 7803);
      await new Promise((r) => setTimeout(r, 50));
      return conn;
    };
    const first = listen("first");
    await attachAll(stack, held);
    await connect();
    first.unregister();
    await new Promise((r) => setTimeout(r, 0));
    // Nobody listens any more.
    expect(await connect().catch((error: unknown) => error)).toMatchObject({
      code: "ECONNREFUSED",
    });
    const second = listen("second");
    await new Promise((r) => setTimeout(r, 0));
    await connect();
    await connect();
    expect(served).toEqual(["first", "second", "second"]);
    // An old registration does not take the port from the new one.
    first.unregister();
    await connect();
    expect(served).toHaveLength(4);
    expect(listServices().find((s) => s.port === 7803)?.listening).toBe(true);
    // Nor does a stack that takes over leave it with the one before.
    const next = await createStack();
    await attachAll(next, held);
    await connectAs(next, "program", 7803);
    await new Promise((r) => setTimeout(r, 50));
    expect(served).toHaveLength(5);
    second.unregister();
    detachAll();
  });

  test("a port given up and taken again in one go is served by the new one", async () => {
    const stack = await createStack();
    await attachAll(stack, held);
    const served: string[] = [];
    const listen = (label: string) =>
      registerService({
        port: 7805,
        service: "program",
        label,
        onConnection: () => served.push(label),
      });
    const hear = (label: string) =>
      registerUdpService({
        port: 7805,
        service: "program",
        label,
        onDatagram: () => void served.push(`${label} datagram`),
      });
    listen("first").unregister();
    hear("first").unregister();
    const second = [listen("second"), hear("second")];
    await new Promise((r) => setTimeout(r, 20));
    expect(
      listServices()
        .filter((s) => s.port === 7805)
        .map((s) => s.listening),
    ).toEqual([true, true]);

    await connectAs(stack, "program", 7805);
    const client = await stack.udp.open();
    noteUdpOpener(client.local.port, "program");
    await client.writable
      .getWriter()
      .write({ host: "127.0.0.1", port: 7805, data: enc.encode("hello") });
    await new Promise((r) => setTimeout(r, 50));
    expect(served.sort()).toEqual(["second", "second datagram"]);

    for (const service of second) service.unregister();
    detachAll();
    await client.close();
  });

  test("setServiceHandler rebinds without a second listen", async () => {
    const stack = await createStack();
    const first = [];
    const second = [];
    const svc = registerService({
      port: 7802,
      service: "program",
      label: "a",
      onConnection(conn) {
        first.push(conn);
      },
    });
    await attachAll(stack, held);
    setServiceHandler(7802, (conn) => second.push(conn), "b");
    expect(listServices().find((s) => s.port === 7802)?.label).toBe("b");

    const c = await connectAs(stack, "program", 7802);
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
      service: "program",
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
    await attachAll(stack, held);
    const status = listServices().find((s) => s.protocol === "udp" && s.port === 7803);
    expect(status).toMatchObject({ label: "UDP echo", listening: true });

    const client = await stack.udp.open();
    noteUdpOpener(client.local.port, "program");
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

  test("a UDP service answers on after a datagram that could not be sent", async () => {
    const stack = await createStack();
    const failed: unknown[] = [];
    const failure = (sending: Promise<void>) =>
      sending.catch((error: unknown) => {
        failed.push(error);
      });
    const svc = registerUdpService({
      port: 7806,
      service: "program",
      label: "UDP echo",
      async onDatagram(datagram) {
        await failure(datagram.reply(new Uint8Array(70_000)));
        await failure(svc.send("203.0.113.1", 9, datagram.data));
        await datagram.reply(datagram.data);
      },
    });
    await attachAll(stack, held);
    const client = await stack.udp.open();
    noteUdpOpener(client.local.port, "program");
    const answers = client.readable.getReader();
    for (const said of ["one", "two"]) {
      await client.send({ host: "127.0.0.1", port: 7806, data: enc.encode(said) });
      const { value } = await answers.read();
      expect(dec.decode(required(value, "a UDP answer").data)).toBe(said);
    }
    expect(failed).toMatchObject([
      { code: "EMSGSIZE" },
      { code: "ENETUNREACH" },
      { code: "EMSGSIZE" },
      { code: "ENETUNREACH" },
    ]);
    svc.unregister();
    detachAll();
    await client.close();
  });
});

describe("who opened a connection", () => {
  /** A listener for guests that counts whom it served. */
  async function guestsOnly(port: number) {
    const stack = await createStack();
    let served = 0;
    const svc = registerService({
      port,
      service: "ctl",
      label: "guests only",
      onConnection() {
        served++;
      },
    });
    await attachAll(stack, held);
    return {
      stack,
      served: () => served,
      async close() {
        detachAll();
        svc.unregister();
        await stack.dispose();
      },
    };
  }
  const settle = () => new Promise((r) => setTimeout(r, 50));

  test("the listener refuses what it cannot tell, whatever went before", async () => {
    const at = await guestsOnly(7810);
    // Nobody noted this one.
    await at.stack.tcp.connect({ host: "127.0.0.1", port: 7810 });
    await settle();
    expect(at.served()).toBe(0);
    await connectAs(at.stack, "guest", 7810);
    await settle();
    expect(at.served()).toBe(1);
    // The note was for that connection only.
    await at.stack.tcp.connect({ host: "127.0.0.1", port: 7810 });
    await connectAs(at.stack, "program", 7810);
    await settle();
    expect(at.served()).toBe(1);
    await at.close();
  });

  test("a connection accepted before it is noted waits for the note", async () => {
    const at = await guestsOnly(7811);
    const late = (opener: Opener) => {
      const connecting = at.stack.tcp.connect({ host: "127.0.0.1", port: 7811 });
      let answer = () => {};
      const held = new Promise<void>((resolve) => {
        answer = resolve;
      });
      trackOpener(
        at.stack,
        opener,
        held.then(() => connecting),
      );
      return answer;
    };
    const guest = late("guest");
    const program = late("program");
    await settle();
    expect(at.served()).toBe(0);
    program();
    await settle();
    expect(at.served()).toBe(0);
    guest();
    await settle();
    expect(at.served()).toBe(1);
    await at.close();
  });

  test("a listener without a service answers nobody", async () => {
    const stack = await createStack();
    let served = 0;
    const svc = registerService({
      port: 7812,
      label: "unnamed",
      onConnection() {
        served++;
      },
    });
    await attachAll(stack, held);
    for (const opener of ["guest", "terminal", "desktop", "shipped", "program"] as const)
      await connectAs(stack, opener, 7812);
    await settle();
    expect(served).toBe(0);
    detachAll();
    svc.unregister();
    await stack.dispose();
  });
});

/** A stack that accepts the connections it is told to. */
function scriptedStack() {
  const accepted = new TransformStream<TcpConn & { close(): Promise<void> }>();
  const writer = accepted.writable.getWriter();
  const unused = () => Promise.reject(new Error("no datagrams here"));
  return {
    stack: {
      tcp: {
        listen: () =>
          Promise.resolve({
            close: () => Promise.resolve(),
            async *[Symbol.asyncIterator]() {
              const reader = accepted.readable.getReader();
              for (;;) {
                const next = await reader.read();
                if (next.done) return;
                yield next.value;
              }
            },
          }),
      },
      udp: { open: unused },
    },
    /** A connection from `from` to `to`, on ports that name it. */
    accept: async (from: string, fromPort: number, to: string, toPort: number) => {
      let closed = false;
      await writer.write({
        readable: new ReadableStream(),
        writable: new WritableStream(),
        remote: { address: from, port: fromPort },
        local: { address: to, port: toPort },
        close: () => {
          closed = true;
          return Promise.resolve();
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 5));
      return closed;
    },
  };
}

/** A TCP packet in its Ethernet frame. */
function tcpFrame(from: string, fromPort: number, to: string, toPort: number, flags = 0x02) {
  const [src, dst] = [parseIp(from), parseIp(to)];
  const v4 = src.length === 4;
  const header = v4 ? 20 : 40;
  const frame = new Uint8Array(14 + header + 20);
  const view = new DataView(frame.buffer);
  view.setUint16(12, v4 ? 0x0800 : 0x86dd);
  frame[14] = v4 ? 0x45 : 0x60;
  frame[14 + (v4 ? 9 : 6)] = 6;
  frame.set(src, 14 + (v4 ? 12 : 8));
  frame.set(dst, 14 + (v4 ? 16 : 24));
  view.setUint16(14 + header, fromPort);
  view.setUint16(14 + header + 2, toPort);
  frame[14 + header + 13] = flags;
  return frame;
}

describe("the way a connection came in", () => {
  const GATEWAY = "10.0.2.1";
  const GATEWAY_LINK = "fe80::5054:ff:fecb:1";
  const PORT = 7820;

  async function listening(service: ServiceName = "ctl") {
    const { stack, accept } = scriptedStack();
    const served: Opener[] = [];
    const svc = registerService({
      port: PORT,
      label: service,
      service,
      onConnection: (_conn, opener) => served.push(opener),
    });
    await attachAll(
      stack,
      heldAddress(() => [`${GATEWAY}/24`, GATEWAY_LINK]),
    );
    const card = openWayIn("guest");
    return {
      served,
      card,
      accept: (from: string, fromPort: number, to: string) => accept(from, fromPort, to, PORT),
      close() {
        card.close();
        detachAll();
        svc.unregister();
      },
    };
  }

  test("a guest is whoever a machine's network card brought in, whatever its address", async () => {
    const at = await listening();
    let port = 40000;
    for (const [from, to] of [
      ["10.0.2.15", GATEWAY],
      ["192.168.7.7", GATEWAY],
      ["fdcb:0:0:2::50", "fdcb:0:0:2::1"],
      ["fe80::5054:ff:fecb:7701", GATEWAY_LINK],
    ] as const) {
      port++;
      // The address alone is not enough.
      expect(await at.accept(from, port, to)).toBe(true);
      // An answer to somebody is not a connection asked for.
      at.card.frame(tcpFrame(from, port, to, PORT, 0x12));
      at.card.frame(tcpFrame(from, port, to, PORT, 0x10));
      // Nor is one asked for from or at another port, or of another address.
      at.card.frame(tcpFrame(from, port - 1, to, PORT));
      at.card.frame(tcpFrame(from, port, to, PORT + 1));
      at.card.frame(tcpFrame(to, port, from, PORT));
      expect(await at.accept(from, port, to)).toBe(true);
      expect(at.served).toEqual([]);
      at.card.frame(tcpFrame(from, port, to, PORT));
      expect(await at.accept(from, port, to)).toBe(false);
      expect(at.served.splice(0)).toEqual(["guest"]);
    }
    // The stack may name the interface a link-local address belongs to.
    at.card.frame(tcpFrame("fe80::9", 41000, GATEWAY_LINK, PORT));
    expect(await at.accept("fe80::9%2", 41000, `${GATEWAY_LINK}%2`)).toBe(false);
    at.close();
  });

  test("this computer's own addresses are nobody's to send from", async () => {
    const at = await listening();
    let port = 42000;
    for (const own of [GATEWAY, "127.0.0.1", "::1", GATEWAY_LINK])
      for (const to of [own, GATEWAY]) {
        port++;
        at.card.frame(
          own.includes(":") === to.includes(":")
            ? tcpFrame(own, port, to, PORT)
            : tcpFrame(own, port, own, PORT),
        );
        expect([own, to, await at.accept(own, port, to)]).toEqual([own, to, true]);
      }
    expect(at.served).toEqual([]);
    at.close();
  });

  test("a connection both of whose ends are this computer is known by its note", async () => {
    const { stack, accept } = scriptedStack();
    const served: Opener[] = [];
    const svc = registerService({
      port: PORT,
      label: "shell",
      service: "shell",
      onConnection: (_conn, opener) => served.push(opener),
    });
    await attachAll(
      stack,
      // Even where the list of addresses knows nothing.
      () => false,
    );
    const open = (address: string, port: number, opener: Opener) => {
      trackOpener(
        stack,
        opener,
        Promise.resolve({
          readable: new ReadableStream<Uint8Array>(),
          writable: new WritableStream<Uint8Array>(),
          local: { address, port },
          remote: { address, port: PORT },
        }),
      );
    };
    let port = 43000;
    for (const address of [GATEWAY, "::1", GATEWAY_LINK, "fdcb:a000::5"]) {
      port += 3;
      open(address, port, "program");
      expect([address, await accept(address, port, address, PORT)]).toEqual([address, true]);
      open(address, port + 1, "terminal");
      expect([address, await accept(address, port + 1, address, PORT)]).toEqual([address, false]);
      expect([address, await accept(address, port + 2, address, PORT)]).toEqual([address, true]);
    }
    expect(served).toEqual(["terminal", "terminal", "terminal", "terminal"]);
    detachAll();
    svc.unregister();
  });

  test("a machine that has gone away is nobody", async () => {
    const at = await listening();
    at.card.frame(tcpFrame("10.0.2.15", 44000, GATEWAY, PORT));
    at.card.close();
    expect(await at.accept("10.0.2.15", 44000, GATEWAY)).toBe(true);
    // Another machine with the same address starts afresh.
    const next = openWayIn("guest");
    expect(await at.accept("10.0.2.15", 44000, GATEWAY)).toBe(true);
    next.frame(tcpFrame("10.0.2.15", 44000, GATEWAY, PORT));
    expect(await at.accept("10.0.2.15", 44000, GATEWAY)).toBe(false);
    next.close();
    at.close();
  });

  test("a neighbor is whoever came in from YoreNet", async () => {
    const at = await listening("http");
    const yoreNet = openWayIn("neighbor");
    const arrive = (from: string, port: number) => {
      yoreNet.packet(tcpFrame(from, port, "fdcb:a000::1", PORT).subarray(14));
      return at.accept(from, port, "fdcb:a000::1");
    };
    expect(await arrive("fdcb:a000::9", 45000)).toBe(false);
    // With a guest's address it is a neighbor all the same.
    expect(await arrive("fdcb:0:0:2::50", 45001)).toBe(false);
    expect(at.served).toEqual(["neighbor", "neighbor"]);
    // Of two ways in for one flow, the last counts, whichever was opened first.
    at.card.frame(tcpFrame("fdcb:a000::9", 45002, "fdcb:a000::1", PORT));
    expect(await arrive("fdcb:a000::9", 45002)).toBe(false);
    expect(at.served).toEqual(["neighbor", "neighbor", "neighbor"]);
    yoreNet.close();
    at.close();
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
    await attachAll(stack, held);

    const c = await connectAs(stack, "guest", CTL_PORT);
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
    await attachAll(stack, held);

    const c = await connectAs(stack, "guest", NINEP_TCP_PORT);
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

  test("says when what was written has gone out", async () => {
    let go = () => {};
    const writable = new WritableStream<Uint8Array>({
      write: () =>
        new Promise<void>((resolve) => {
          go = resolve;
        }),
    });
    const surf = connSurface({ readable: new ReadableStream<Uint8Array>(), writable });
    const gone: string[] = [];
    surf.write(enc.encode("abc"), () => void gone.push("abc"));
    surf.write(enc.encode("de"), () => void gone.push("de"));
    const settle = () => new Promise((r) => setTimeout(r, 10));
    await settle();
    expect(gone).toEqual([]);
    go();
    await settle();
    expect(gone).toEqual(["abc"]);
    go();
    await settle();
    expect(gone).toEqual(["abc", "de"]);
    surf.close();
  });

  test("closing while it is paused sends what is left and reads to the end", async () => {
    let source: ReadableStreamDefaultController<Uint8Array> | undefined;
    const readable = new ReadableStream<Uint8Array>({
      start(c) {
        source = c;
      },
    });
    const wrote: string[] = [];
    const writable = new WritableStream<Uint8Array>({
      write: (b) => void wrote.push(new TextDecoder().decode(b)),
      close: () => void wrote.push("end"),
    });
    const settle = () => new Promise((r) => setTimeout(r, 10));
    const surf = connSurface({ readable, writable });
    surf.pause();
    surf.write(enc.encode("last"));
    surf.close();
    await settle();
    expect(wrote).toEqual(["last", "end"]);
    source?.enqueue(enc.encode("late"));
    await settle();
    // It was read: the stream has room again.
    expect(source?.desiredSize).toBe(1);
  });

  test("reads nothing while it is paused, and goes on where it was", async () => {
    let taken = 0;
    const readable = new ReadableStream<Uint8Array>(
      {
        pull(c) {
          // It ends some time: a connection that is closed is read to its end.
          if (taken === 9) c.close();
          else c.enqueue(Uint8Array.of(++taken));
        },
      },
      { highWaterMark: 0 },
    );
    const surf = connSurface({ readable, writable: new WritableStream<Uint8Array>() });
    const got: number[] = [];
    surf.onData(([n = 0]) => {
      got.push(n);
      if (n % 3 === 0) surf.pause();
    });
    const settle = () => new Promise((r) => setTimeout(r, 10));
    await settle();
    expect([got, taken]).toEqual([[1, 2, 3], 3]);
    surf.resume();
    await settle();
    expect([got, taken]).toEqual([[1, 2, 3, 4, 5, 6], 6]);
    surf.close();
  });
});
