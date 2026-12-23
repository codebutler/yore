import { fixturePromise } from "../../../std/testing/promise.ts";
// Integration: unknown / IP Host → directory HTML; known Host still routes.
import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { handleConnection } from "./proxy.ts";
import type { ProxyConn } from "../../vnet/internal/proxy/types.ts";
import { toIpv6, IDENTITY_YORE } from "../../vnet/internal/yore6-addr.ts";
import {
  rebuildProxyTable,
  resetProxyRegistryForTests,
} from "../../vnet/internal/proxy/registry.ts";

const KEY = "a1b2c3d4e5f6789012345678abcdef01a1b2c3d4e5f6789012345678abcdef01";

function duplexFromRequest(req: string) {
  const readable = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(new TextEncoder().encode(req));
      c.close();
    },
  });
  const chunks: Uint8Array[] = [];
  const writable = new WritableStream<Uint8Array>({
    write(c) {
      chunks.push(c);
    },
  });
  return {
    readable,
    writable,
    out: () => {
      let n = 0;
      for (const c of chunks) n += c.length;
      const out = new Uint8Array(n);
      let o = 0;
      for (const c of chunks) {
        out.set(c, o);
        o += c.length;
      }
      return new TextDecoder().decode(out);
    },
  };
}

function connFor(req: string, destAddr: string): { conn: ProxyConn; out: () => string } {
  const d = duplexFromRequest(req);
  return {
    out: d.out,
    conn: {
      peerKey: "",
      port: 80,
      protocol: "http",
      destAddr,
      ownSide: true,
      socket: { readable: d.readable, writable: d.writable },
    },
  };
}

beforeEach(() => {
  resetProxyRegistryForTests();
  rebuildProxyTable({
    server: {
      proxy: {
        identity: IDENTITY_YORE,
        listen: [{ port: 80, protocol: "http" }],
        dns: { zone: "yore.internal" },
        module: () => fixturePromise(() => ({ handleConnection })),
      },
    },
  });
});

afterEach(() => {
  resetProxyRegistryForTests();
});

describe("proxy directory fallback", () => {
  test("IPv4 Host on gateway :80 serves the directory", async () => {
    const { conn, out } = connFor("GET / HTTP/1.1\r\nHost: 10.0.2.1\r\n\r\n", "");
    await handleConnection(conn);
    const text = out();
    expect(text.startsWith("HTTP/1.1 200 ")).toBe(true);
    expect(text).toContain("Surf directory");
    // Roster may be empty under bun test (net-web façade needs DOM); the
    // page chrome still lands. Populated rows are covered in directory-page.test.
    expect(text).toContain("content-type: text/html");
  });

  test("yore6 literal Host serves the directory", async () => {
    const v6 = toIpv6(IDENTITY_YORE, KEY);
    const { conn, out } = connFor(`GET / HTTP/1.1\r\nHost: [${v6}]\r\n\r\n`, v6);
    await handleConnection(conn);
    expect(out()).toContain("Surf directory");
  });

  test("missing Host serves the directory", async () => {
    const { conn, out } = connFor("GET / HTTP/1.1\r\n\r\n", "");
    await handleConnection(conn);
    expect(out()).toContain("Surf directory");
  });

  test("GET and HEAD /.yore/ca.pem serve the Local CA PEM; POST returns 405", async () => {
    const { conn: getConn, out: getOut } = connFor(
      "GET /.yore/ca.pem HTTP/1.1\r\nHost: 10.0.2.1\r\n\r\n",
      "",
    );
    await handleConnection(getConn);
    expect(getOut()).toContain("HTTP/1.1 200 OK");
    expect(getOut()).toContain("content-type: application/x-pem-file");
    expect(getOut()).toContain("-----BEGIN CERTIFICATE-----");

    const { conn: headConn, out: headOut } = connFor(
      "HEAD /.yore/ca.pem HTTP/1.1\r\nHost: 10.0.2.1\r\n\r\n",
      "",
    );
    await handleConnection(headConn);
    expect(headOut()).toContain("HTTP/1.1 200 OK");
    expect(headOut()).not.toContain("-----BEGIN CERTIFICATE-----");

    const { conn: postConn, out: postOut } = connFor(
      "POST /.yore/ca.pem HTTP/1.1\r\nHost: 10.0.2.1\r\n\r\n",
      "",
    );
    await handleConnection(postConn);
    expect(postOut()).toContain("HTTP/1.1 405 Method Not Allowed");
  });
});
