// Unit tests for the /Ctl protocol core + vsock binding (sdk/lib/emulator/internal/guest-ctl, nix-wasm#10
// option 3). The consumer's contract is the VsockConnection surface
// (onData/write/onClose/close) the host VsockVirtioDevice yields per connection,
// so we drive it with a fake conn + fake seams — the device↔guest vring mechanics
// are nix-wasm's (covered by runtime/virtio/vsock-device.test.js). One check below
// asserts the real device exposes the listen/unlisten API the consumer assumes.
import { test, expect, describe } from "bun:test";
import { handleCtlConnection, CTL_PORT, type CtlSeams } from "./protocol.ts";
import { serveCtlVsock } from "../../../../lib/emulator/internal/guest-ctl/vsock.ts";
import { VsockVirtioDevice } from "../../../../../vendor/linux-wasm/runtime/virtio/vsock-device.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

// A fake VsockConnection: capture writes, expose `feed` to push guest→host bytes
// and `fireClose` to simulate teardown.
function makeConn() {
  let onData: ((bytes: Uint8Array) => void) | null = null;
  let onClose: (() => void) | null = null;
  const writes: Uint8Array[] = [];
  let closed = false;
  const conn = {
    onData: (cb: (bytes: Uint8Array) => void) => {
      onData = cb;
    },
    onClose: (cb: () => void) => {
      onClose = cb;
    },
    write: (b: Uint8Array | ArrayBuffer) => {
      writes.push(b instanceof Uint8Array ? b : new Uint8Array(b));
    },
    close: () => {
      closed = true;
    },
  };
  return {
    conn,
    writes,
    feed: (bytes: string | Uint8Array) => {
      if (!onData) throw new Error("Connection data handler is not installed");
      onData(typeof bytes === "string" ? enc.encode(bytes) : bytes);
    },
    fireClose: () => {
      onClose?.();
    },
    isClosed: () => closed,
  };
}

// Default seams that record calls; clipboard is a mutable cell.
function makeSeams(over: Partial<CtlSeams> = {}) {
  const calls: [string, string][] = [];
  let clip = "initial-clip";
  const seams: CtlSeams = {
    openApp: (id) => calls.push(["openApp", id]),
    openPath: (p) => calls.push(["openPath", p]),
    isAppId: (s) => s === "calc" || s === "notes",
    getClipboard: () => clip,
    setClipboard: (s) => {
      clip = s;
      calls.push(["setClipboard", s]);
    },
    notify: (s) => calls.push(["notify", s]),
    ...over,
  };
  return { seams, calls, getClip: () => clip };
}

// Flush microtasks/timers so the consumer's async drain completes.
const flush = () => new Promise((r) => setTimeout(r, 0));

// Parse all framed responses out of the captured writes.
function parseResponses(writes: readonly Uint8Array[]) {
  let buf = new Uint8Array(0);
  for (const w of writes) {
    const out = new Uint8Array(buf.length + w.length);
    out.set(buf, 0);
    out.set(w, buf.length);
    buf = out;
  }
  const frames = [];
  let off = 0;
  while (off < buf.length) {
    const nl = buf.indexOf(0x0a, off);
    if (nl < 0) break;
    const [status, lenStr] = dec.decode(buf.subarray(off, nl)).split(" ");
    const len = Number(lenStr);
    const start = nl + 1;
    frames.push({ status, text: dec.decode(buf.subarray(start, start + len)) });
    off = start + len;
  }
  return frames;
}

function req(verb: string, payload = "") {
  return enc.encode(`${verb} ${String(enc.encode(payload).length)}\n${payload}`);
}

describe("guest-ctl protocol", () => {
  test("OPEN app id → openApp; OPEN path → openPath", async () => {
    const { seams, calls } = makeSeams();
    const c = makeConn();
    handleCtlConnection(c.conn, seams);
    c.feed(req("OPEN", "calc"));
    c.feed(req("OPEN", "/Home/Documents/x.txt"));
    await flush();
    expect(calls).toEqual([
      ["openApp", "calc"],
      ["openPath", "/Home/Documents/x.txt"],
    ]);
    const r = parseResponses(c.writes);
    expect(r).toEqual([
      { status: "OK", text: "" },
      { status: "OK", text: "" },
    ]);
  });

  test("empty OPEN / NOTIFY are no-ops but still ack OK", async () => {
    const { seams, calls } = makeSeams();
    const c = makeConn();
    handleCtlConnection(c.conn, seams);
    c.feed(req("OPEN", ""));
    c.feed(req("NOTIFY", "   "));
    await flush();
    expect(calls).toEqual([]);
    expect(parseResponses(c.writes)).toEqual([
      { status: "OK", text: "" },
      { status: "OK", text: "" },
    ]);
  });

  test("NOTIFY posts a toast", async () => {
    const { seams, calls } = makeSeams();
    const c = makeConn();
    handleCtlConnection(c.conn, seams);
    c.feed(req("NOTIFY", "build done"));
    await flush();
    expect(calls).toEqual([["notify", "build done"]]);
  });

  test("CLIPGET reads the clipboard; CLIPSET writes it", async () => {
    const { seams, getClip } = makeSeams();
    const c = makeConn();
    handleCtlConnection(c.conn, seams);
    c.feed(req("CLIPGET"));
    c.feed(req("CLIPSET", "hello world"));
    c.feed(req("CLIPGET"));
    await flush();
    expect(getClip()).toBe("hello world");
    expect(parseResponses(c.writes)).toEqual([
      { status: "OK", text: "initial-clip" },
      { status: "OK", text: "" },
      { status: "OK", text: "hello world" },
    ]);
  });

  test("CLIPSET empty clears the clipboard (literal data node)", async () => {
    const { seams, getClip } = makeSeams();
    const c = makeConn();
    handleCtlConnection(c.conn, seams);
    c.feed(req("CLIPSET", ""));
    await flush();
    expect(getClip()).toBe("");
  });

  test("payload is binary-safe — clipboard text with newlines round-trips", async () => {
    const { seams, getClip } = makeSeams();
    const c = makeConn();
    handleCtlConnection(c.conn, seams);
    const multiline = "line one\nline two\n\ntrailing";
    c.feed(req("CLIPSET", multiline));
    c.feed(req("CLIPGET"));
    await flush();
    expect(getClip()).toBe(multiline);
    const r = parseResponses(c.writes);
    expect(r[1]).toEqual({ status: "OK", text: multiline });
  });

  test("framing survives arbitrary chunk boundaries", async () => {
    const { seams, getClip } = makeSeams();
    const c = makeConn();
    handleCtlConnection(c.conn, seams);
    const bytes = req("CLIPSET", "chunked-value");
    // Deliver one byte at a time.
    for (const b of bytes) {
      c.feed(new Uint8Array([b]));
      await flush();
    }
    expect(getClip()).toBe("chunked-value");
    expect(parseResponses(c.writes)).toEqual([{ status: "OK", text: "" }]);
  });

  test("multiple pipelined frames in one chunk dispatch in order", async () => {
    const { seams, calls } = makeSeams();
    const c = makeConn();
    handleCtlConnection(c.conn, seams);
    const a = req("OPEN", "notes");
    const b = req("NOTIFY", "hi");
    const merged = new Uint8Array(a.length + b.length);
    merged.set(a, 0);
    merged.set(b, a.length);
    c.feed(merged);
    await flush();
    expect(calls).toEqual([
      ["openApp", "notes"],
      ["notify", "hi"],
    ]);
  });

  test("unknown verb → ERR, connection stays open", async () => {
    const { seams, calls } = makeSeams();
    const c = makeConn();
    handleCtlConnection(c.conn, seams);
    c.feed(req("BOGUS", "x"));
    c.feed(req("NOTIFY", "after"));
    await flush();
    const r = parseResponses(c.writes);
    expect(r[0].status).toBe("ERR");
    expect(r[0].text).toContain("unknown verb");
    expect(r[1]).toEqual({ status: "OK", text: "" });
    expect(calls).toEqual([["notify", "after"]]); // still processed
    expect(c.isClosed()).toBe(false);
  });

  test("a throwing handler → ERR, connection survives for the next request", async () => {
    const { seams, calls } = makeSeams({
      notify: () => {
        throw new Error("toast failed");
      },
    });
    const c = makeConn();
    handleCtlConnection(c.conn, seams);
    c.feed(req("NOTIFY", "boom"));
    c.feed(req("OPEN", "calc"));
    await flush();
    const r = parseResponses(c.writes);
    expect(r[0]).toEqual({ status: "ERR", text: "toast failed" });
    expect(r[1]).toEqual({ status: "OK", text: "" });
    expect(calls).toEqual([["openApp", "calc"]]);
  });

  test("malformed header → ERR + close (stream desync is unrecoverable)", async () => {
    const { seams } = makeSeams();
    const c = makeConn();
    handleCtlConnection(c.conn, seams);
    c.feed(enc.encode("OPEN notanumber\n"));
    await flush();
    const r = parseResponses(c.writes);
    expect(r[0].status).toBe("ERR");
    expect(r[0].text).toContain("malformed");
    expect(c.isClosed()).toBe(true);
  });

  test("CAGET returns the local CA PEM when seam is wired, or ERR when absent", async () => {
    const { seams } = makeSeams({
      getCaCert: () => "-----BEGIN CERTIFICATE-----\nTEST\n-----END CERTIFICATE-----\n",
    });
    const c = makeConn();
    handleCtlConnection(c.conn, seams);
    c.feed(req("CAGET"));
    await flush();
    expect(parseResponses(c.writes)).toEqual([
      { status: "OK", text: "-----BEGIN CERTIFICATE-----\nTEST\n-----END CERTIFICATE-----\n" },
    ]);

    const c2 = makeConn();
    handleCtlConnection(c2.conn, makeSeams().seams);
    c2.feed(req("CAGET"));
    await flush();
    expect(parseResponses(c2.writes)).toEqual([{ status: "ERR", text: "local CA unavailable" }]);
  });

  test("no work happens after onClose fires", async () => {
    const { seams, calls } = makeSeams();
    const c = makeConn();
    handleCtlConnection(c.conn, seams);
    c.fireClose();
    c.feed(req("OPEN", "calc"));
    await flush();
    expect(calls).toEqual([]);
  });
});

describe("serveCtlVsock wiring", () => {
  test("listens on CTL_PORT and binds each connection to the consumer", async () => {
    let listenedPort: number | null = null;
    const listener: { current?: Parameters<Parameters<typeof serveCtlVsock>[0]["listen"]>[1] } = {};
    let unlistened: number | null = null;
    const device: Parameters<typeof serveCtlVsock>[0] = {
      listen: (port, cb) => {
        listenedPort = port;
        listener.current = cb;
      },
      unlisten: (port) => {
        unlistened = port;
      },
    };
    const { seams, calls } = makeSeams();
    const stop = serveCtlVsock(device, seams);
    expect(listenedPort).toBe(CTL_PORT);

    // Simulate the device handing us a guest-initiated connection.
    const c = makeConn();
    if (!listener.current) throw new Error("Vsock listener was not installed");
    listener.current(c.conn);
    c.feed(req("OPEN", "calc"));
    await flush();
    expect(calls).toEqual([["openApp", "calc"]]);

    stop();
    expect(unlistened).toBe(CTL_PORT);
  });

  test("honors a custom port", () => {
    let listenedPort: number | null = null;
    serveCtlVsock({ listen: (p) => (listenedPort = p), unlisten: () => {} }, makeSeams().seams, {
      port: 9999,
    });
    expect(listenedPort).toBe(9999);
  });

  test("the real VsockVirtioDevice exposes the listen/unlisten API the consumer assumes", () => {
    expect(typeof VsockVirtioDevice.prototype.listen).toBe("function");
    expect(typeof VsockVirtioDevice.prototype.unlisten).toBe("function");
  });
});
