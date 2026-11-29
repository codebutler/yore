// qemu-guest-agent client (apps/machines/guest-agent/qga.js) protocol tests against a
// scripted byte channel — sync/resync discard semantics, serialized requests,
// error mapping, timeouts, the no-response guest-shutdown shape, and the
// base64 exec/file surfaces.
import { test, expect, describe } from "bun:test";
import assert from "node:assert/strict";
import { parse } from "../../../sdk/std/json.ts";
import { required } from "../../../sdk/std/testing/required.ts";
import { createQgaClient, QgaError, QgaTimeoutError } from "./qga.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isRequest(
  value: unknown,
): value is { execute: string; arguments?: Record<string, unknown> } {
  return (
    isRecord(value) &&
    typeof value.execute === "string" &&
    (value.arguments === undefined || isRecord(value.arguments))
  );
}

/** Scripted channel: records requests, lets the test inject agent output. */
function makeChannel() {
  let onData: ((bytes: Uint8Array) => void) | null = null;
  const sent: Uint8Array[] = [];
  return {
    channel: {
      write(bytes: Uint8Array) {
        sent.push(bytes);
      },
      onData(cb: (bytes: Uint8Array) => void) {
        onData = cb;
      },
    },
    sent,
    /** All request bytes so far, decoded (0xFF sentinels shown as \xff). */
    sentText: () =>
      sent.map((b) => (b.length === 1 && b[0] === 0xff ? "\xff" : dec.decode(b))).join(""),
    /** Last JSON request object. */
    lastReq: () => {
      const lines = sent
        .filter((b) => !(b.length === 1 && b[0] === 0xff))
        .map((b) => dec.decode(b).trim());
      const request = parse(required(lines.at(-1), "Expected a request on the scripted channel"));
      assert(isRequest(request));
      return request;
    },
    reply: (obj: unknown) => {
      required(
        onData,
        "Channel data callback must be installed",
      )(enc.encode(JSON.stringify(obj) + "\n"));
    },
    replyRaw: (bytes: Uint8Array) => {
      required(onData, "Channel data callback must be installed")(bytes);
    },
  };
}

const tick = () =>
  new Promise<void>((r) => {
    setTimeout(r, 0);
  });

describe("qga client", () => {
  test("sync sends 0xFF + guest-sync-delimited and discards pre-sync residue", async () => {
    const { channel, sent, lastReq, reply, replyRaw } = makeChannel();
    const qga = createQgaClient(channel);
    const p = qga.sync({ timeoutMs: 1000 });
    await tick();
    expect(sent[0]).toEqual(Uint8Array.of(0xff));
    const req = lastReq();
    expect(req.execute).toBe("guest-sync-delimited");
    const token = required(req.arguments, "Sync request arguments").id;
    assert(typeof token === "number");
    // Stale bytes on the wire: boot noise, then an unrelated old response,
    // then the delimited sync reply. Only the token completes the sync.
    replyRaw(enc.encode("garbage not json\n"));
    reply({ return: { some: "stale response" } });
    replyRaw(Uint8Array.of(0xff));
    reply({ return: token });
    expect(await p).toBe(token);
    qga.dispose();
  });

  test("execute resolves return, maps error to QgaError, serializes requests", async () => {
    const { channel, lastReq, reply } = makeChannel();
    const qga = createQgaClient(channel);
    const p1 = qga.info();
    const p2 = qga.ping();
    await tick();
    // Only one in flight: the second request isn't sent until the first
    // response lands.
    expect(lastReq().execute).toBe("guest-info");
    reply({ return: { version: "8.2", supported_commands: [] } });
    expect((await p1).version).toBe("8.2");
    await tick();
    expect(lastReq().execute).toBe("guest-ping");
    reply({ error: { class: "CommandNotFound", desc: "nope" } });
    expect(p2).rejects.toBeInstanceOf(QgaError);
    await Promise.resolve();
    qga.dispose();
  });

  test("timeout rejects with QgaTimeoutError and a late reply is dropped", async () => {
    const { channel, reply } = makeChannel();
    const qga = createQgaClient(channel, { defaultTimeoutMs: 20 });
    expect(qga.ping()).rejects.toBeInstanceOf(QgaTimeoutError);
    await Promise.resolve();
    // Late response must not blow up or leak into the next request…
    reply({ return: {} });
    const p = qga.info({ timeoutMs: 1000 });
    await tick();
    reply({ return: { version: "x" } });
    expect((await p).version).toBe("x");
    qga.dispose();
  });

  test("shutdown resolves without a response; an immediate error rejects", async () => {
    const { channel, lastReq, reply } = makeChannel();
    const qga = createQgaClient(channel);
    const p = qga.shutdown();
    await tick();
    expect(lastReq()).toEqual({ execute: "guest-shutdown", arguments: { mode: "powerdown" } });
    await p; // resolves after the error window with no reply
    const p2 = qga.shutdown("reboot");
    await tick();
    reply({ error: { class: "Unsupported", desc: "no can do" } });
    expect(p2).rejects.toBeInstanceOf(QgaError);
    await Promise.resolve();
    qga.dispose();
  });

  test("exec + execStatus decode base64 output", async () => {
    const { channel, lastReq, reply } = makeChannel();
    const qga = createQgaClient(channel);
    const pExec = qga.exec("/bin/echo", ["hi"]);
    await tick();
    expect(required(lastReq().arguments, "Exec request arguments").path).toBe("/bin/echo");
    expect(required(lastReq().arguments, "Exec request arguments")["capture-output"]).toBe(true);
    reply({ return: { pid: 42 } });
    expect((await pExec).pid).toBe(42);

    const pStatus = qga.execStatus(42);
    await tick();
    reply({ return: { exited: true, exitcode: 0, "out-data": btoa("hi\n") } });
    const st = await pStatus;
    expect(st.exited).toBe(true);
    expect(dec.decode(st.outData)).toBe("hi\n");
    qga.dispose();
  });

  test("writeFile round-trips open/write/close with base64 payload", async () => {
    const { channel, lastReq, reply } = makeChannel();
    const qga = createQgaClient(channel);
    const data = enc.encode("hello guest");
    const p = qga.writeFile("/tmp/x", data);
    await tick();
    expect(lastReq()).toEqual({
      execute: "guest-file-open",
      arguments: { path: "/tmp/x", mode: "w" },
    });
    reply({ return: 7 });
    await tick();
    expect(lastReq().execute).toBe("guest-file-write");
    const encoded = required(lastReq().arguments, "Write request arguments")["buf-b64"];
    assert(typeof encoded === "string");
    expect(atob(encoded)).toBe("hello guest");
    reply({ return: { count: data.length } });
    await tick();
    expect(lastReq()).toEqual({ execute: "guest-file-close", arguments: { handle: 7 } });
    reply({ return: {} });
    await p;
    qga.dispose();
  });

  test("readFile drains chunks until eof", async () => {
    const { channel, lastReq, reply } = makeChannel();
    const qga = createQgaClient(channel);
    const p = qga.readFile("/etc/hostname");
    await tick();
    reply({ return: 3 }); // open
    await tick();
    expect(lastReq().execute).toBe("guest-file-read");
    reply({ return: { count: 4, "buf-b64": btoa("box\n"), eof: true } });
    await tick();
    reply({ return: {} }); // close
    expect(dec.decode(await p)).toBe("box\n");
    qga.dispose();
  });
});

test("setTime preserves RTC refresh without an argument and explicit zero timestamp", async () => {
  const { channel, lastReq, reply } = makeChannel();
  const qga = createQgaClient(channel);
  try {
    const refresh = qga.setTime();
    await tick();
    expect(lastReq()).toEqual({ execute: "guest-set-time" });
    reply({ return: {} });
    await refresh;
    const epoch = qga.setTime(0);
    await tick();
    expect(lastReq()).toEqual({ execute: "guest-set-time", arguments: { time: 0 } });
    reply({ return: {} });
    await epoch;
  } finally {
    qga.dispose();
  }
});
