import net from "node:net";
import tls from "node:tls";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { fixturePromise } from "../../../std/testing/promise.ts";
import { required as requireFixture } from "../../../std/testing/required.ts";
import { bindTestStorage } from "../../../platform/storage-test-fixture.ts";
import {
  handleConnection,
  setDocumentRendererForTests,
  setNetWebForTests,
  setSelfKeyForTests,
} from "./proxy.ts";
import {
  dispatchProxyConnection,
  getProxyBinding,
  getLocalCaPem,
  LOCAL_CA_HTTP_PATH,
  rebuildProxyTable,
  resetLocalCaForTests,
  resetProxyRegistryForTests,
} from "../../vnet/internal/proxy/index.ts";
import { IDENTITY_YORE, splitPubkeyDnsLabels, toIpv6 } from "../../vnet/internal/yore6-addr.ts";
import { attachAll, detachAll, type TcpConn } from "../../vnet/internal/services.ts";
import { ownSide } from "../../vnet/internal/own-side.ts";

const ALICE_KEY = "a1b2c3d4e5f6789012345678abcdef01fedcba9876543210abcdef0123456789";
const ALICE_V6 = toIpv6(IDENTITY_YORE, ALICE_KEY);
const ALICE_LABELS = splitPubkeyDnsLabels(ALICE_KEY);
const ALICE_HOST = `alice-${ALICE_LABELS.a}.${ALICE_LABELS.b}.yore.internal`;

const memStorage = new Map<string, string>();
let releaseStorage = () => {};

const GUEST = "fdcb:0:0:2::100";
const NEIGHBOR = toIpv6(IDENTITY_YORE, "ffeeddccbbaa9988".repeat(4));
/** Who the next connections come from. */
let sender = GUEST;

function nodeSocketToTcpConn(sock: net.Socket, localAddress: string, localPort: number): TcpConn {
  const readable = new ReadableStream<Uint8Array>({
    start(controller) {
      sock.on("data", (chunk: Buffer) => {
        controller.enqueue(new Uint8Array(chunk));
      });
      sock.on("end", () => {
        try {
          controller.close();
        } catch {
          /* ignore */
        }
      });
      sock.on("error", (err) => {
        try {
          controller.error(err);
        } catch {
          /* ignore */
        }
      });
    },
    cancel() {
      sock.destroy();
    },
  });
  const writable = new WritableStream<Uint8Array>({
    write(chunk) {
      return new Promise<void>((resolve, reject) => {
        sock.write(chunk, (err) => {
          if (err) reject(err);
          else resolve();
        });
      });
    },
    close() {
      return new Promise<void>((resolve) => {
        sock.end(() => {
          resolve();
        });
      });
    },
    abort() {
      sock.destroy();
    },
  });
  return {
    readable,
    writable,
    local: { address: localAddress, port: localPort },
    remote: { address: sender, port: 51443 },
  };
}

const unused = () => Promise.reject(new Error("no listener in this test"));

let fetched: { method: string; pubkey: string; path: string; body?: Record<string, string> }[] = [];

beforeEach(async () => {
  sender = GUEST;
  // No service listens here; the senders are told apart as on a running LAN.
  await attachAll(
    { tcp: { listen: unused }, udp: { open: unused } },
    ownSide({
      pubkey: () => ALICE_KEY,
      gatewayCidr: "10.0.2.1/24",
      gatewayCidr6: "fdcb:0:0:2::1/64",
    }),
  );
  memStorage.clear();
  releaseStorage = bindTestStorage(memStorage);
  resetLocalCaForTests();
  resetProxyRegistryForTests();
  fetched = [];
  setSelfKeyForTests(null);
  setDocumentRendererForTests((html) => html);
  setNetWebForTests({
    ensureNetworkForBrowse() {},
    fetchPage(pubkey, path) {
      return fixturePromise(() => {
        fetched.push({ method: "GET", pubkey, path });
        return { body: `<h1>Hello from ${path}</h1>` };
      });
    },
    fetchPost(pubkey, path, body) {
      return fixturePromise(() => {
        fetched.push({ method: "POST", pubkey, path, body });
        return { body: `<p>Posted ${body["msg"] ?? ""}</p>` };
      });
    },
    fetchHead() {
      return fixturePromise(() => ({ body: "" }));
    },
    getServers() {
      return [{ hostname: "alice", pubkey: ALICE_KEY }];
    },
  });
  rebuildProxyTable({
    "settings-yorenet": {
      proxy: {
        identity: IDENTITY_YORE,
        listen: [
          { port: 80, protocol: "http" },
          { port: 443, protocol: "https" },
        ],
        dns: { zone: "yore.internal" },
        module: () => fixturePromise(() => ({ handleConnection })),
      },
    },
  });
});

afterEach(() => {
  detachAll();
  setNetWebForTests(null);
  setDocumentRendererForTests(null);
  setSelfKeyForTests(null);
  resetProxyRegistryForTests();
  resetLocalCaForTests();
  releaseStorage();
});

async function withProxyServer(
  bindingPort: 80 | 443,
  localAddr: string,
  run: (listenPort: number) => Promise<void>,
): Promise<void> {
  const binding = requireFixture(
    getProxyBinding(bindingPort),
    `expected binding ${String(bindingPort)}`,
  );
  const server = net.createServer((sock) => {
    dispatchProxyConnection(nodeSocketToTcpConn(sock, localAddr, bindingPort), binding);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("expected TCP address");
  try {
    await run(addr.port);
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  }
}

function httpOverPlainTcp(port: number, rawRequest: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host: "127.0.0.1", port }, () => {
      sock.write(rawRequest);
    });
    let out = "";
    sock.on("data", (d: Buffer) => {
      out += d.toString("utf8");
    });
    sock.on("end", () => {
      resolve(out);
    });
    sock.on("error", reject);
  });
}

function httpsOverTls(opts: {
  port: number;
  ca: string;
  servername: string;
  rawRequest: string;
}): Promise<{
  authorized: boolean;
  protocol: string | null;
  alpn: string | false | null;
  response: string;
}> {
  return new Promise((resolve, reject) => {
    const client = tls.connect(
      {
        host: "127.0.0.1",
        port: opts.port,
        ca: opts.ca,
        servername: opts.servername,
        ALPNProtocols: ["http/1.1"],
        rejectUnauthorized: true,
      },
      () => {
        const meta = {
          authorized: client.authorized,
          protocol: client.getProtocol(),
          alpn: client.alpnProtocol,
        };
        let response = "";
        client.on("data", (d: Buffer) => {
          response += d.toString("utf8");
        });
        client.on("end", () => {
          resolve({ ...meta, response });
        });
        client.write(opts.rawRequest);
      },
    );
    client.on("error", reject);
  });
}

describe("yore6 HTTPS (:443) + HTTP (:80) end-to-end proxy interop", () => {
  test("fetches Local CA over :80 /.yore/ca.pem and completes verified HTTPS GET & POST over :443", async () => {
    // 1. Fetch the per-profile Root CA over plain HTTP :80 (just like a guest running curl).
    let localCaPem = "";
    await withProxyServer(80, "10.0.2.1", async (httpPort) => {
      const caResp = await httpOverPlainTcp(
        httpPort,
        `GET ${LOCAL_CA_HTTP_PATH} HTTP/1.1\r\nHost: 10.0.2.1\r\n\r\n`,
      );
      expect(caResp).toContain("HTTP/1.1 200 OK");
      expect(caResp).toContain("content-type: application/x-pem-file");
      const sep = caResp.indexOf("\r\n\r\n");
      expect(sep).toBeGreaterThan(0);
      localCaPem = caResp.slice(sep + 4);
      expect(localCaPem).toContain("-----BEGIN CERTIFICATE-----");
      expect(localCaPem).toContain("-----END CERTIFICATE-----");

      // Plain HTTP :80 peer routing continues working unchanged.
      const plainPage = await httpOverPlainTcp(
        httpPort,
        `GET /plain HTTP/1.1\r\nHost: ${ALICE_HOST}\r\n\r\n`,
      );
      expect(plainPage).toContain("HTTP/1.1 200 OK");
      expect(plainPage).toContain("<h1>Hello from /plain</h1>");
    });

    // 2. Connect over real TLS 1.3 (:443) trusting ONLY that fetched Local CA!
    await withProxyServer(443, ALICE_V6, async (httpsPort) => {
      const getRes = await httpsOverTls({
        port: httpsPort,
        ca: localCaPem,
        servername: ALICE_HOST,
        rawRequest: `GET /hello HTTP/1.1\r\nHost: ${ALICE_HOST}\r\n\r\n`,
      });
      expect(getRes.authorized).toBe(true);
      expect(getRes.protocol).toBe("TLSv1.3");
      expect(getRes.alpn).toBe("http/1.1");
      expect(getRes.response).toContain("HTTP/1.1 200 OK");
      expect(getRes.response).toContain("<h1>Hello from /hello</h1>");

      const postBody = "msg=encrypted-hello";
      const postRes = await httpsOverTls({
        port: httpsPort,
        ca: localCaPem,
        servername: ALICE_HOST,
        rawRequest: `POST /submit HTTP/1.1\r\nHost: ${ALICE_HOST}\r\nOrigin: https://${ALICE_HOST}\r\nContent-Length: ${String(postBody.length)}\r\n\r\n${postBody}`,
      });
      expect(postRes.authorized).toBe(true);
      expect(postRes.response).toContain("HTTP/1.1 200 OK");
      expect(postRes.response).toContain("<p>Posted encrypted-hello</p>");
    });

    expect(fetched).toEqual([
      { method: "GET", pubkey: ALICE_KEY, path: "/plain" },
      { method: "GET", pubkey: ALICE_KEY, path: "/hello" },
      { method: "POST", pubkey: ALICE_KEY, path: "/submit", body: { msg: "encrypted-hello" } },
    ]);
  });

  test("over TLS too, a neighbor gets the published site and nothing else", async () => {
    const ca = await getLocalCaPem();
    setSelfKeyForTests(ALICE_KEY);
    sender = NEIGHBOR;
    await withProxyServer(443, ALICE_V6, async (port) => {
      const request = async (servername: string, rawRequest: string) =>
        (await httpsOverTls({ port, ca, servername, rawRequest })).response;
      expect(
        await request(ALICE_HOST, `GET /hello HTTP/1.1\r\nHost: ${ALICE_HOST}\r\n\r\n`),
      ).toContain("<h1>Hello from /hello</h1>");
      const local = "local.yore.internal";
      const forged = `Origin: https://${local}\r\nReferer: https://${local}/\r\n`;
      for (const raw of [
        `GET /Home/diary.txt HTTP/1.1\r\nHost: ${local}\r\n${forged}\r\n`,
        // No Host: the name is taken from TLS.
        `GET /Home/diary.txt HTTP/1.1\r\n${forged}\r\n`,
        `POST /Home/Site/book.md HTTP/1.1\r\nHost: ${local}\r\n${forged}Content-Length: 3\r\n\r\na=b`,
      ])
        expect(await request(local, raw)).toStartWith("HTTP/1.1 403");
      expect(
        await request(
          ALICE_HOST,
          `POST /submit HTTP/1.1\r\nHost: ${ALICE_HOST}\r\nOrigin: https://${ALICE_HOST}\r\nContent-Length: 3\r\n\r\na=b`,
        ),
      ).toStartWith("HTTP/1.1 403");
    });
    expect(fetched).toEqual([{ method: "GET", pubkey: ALICE_KEY, path: "/hello" }]);
  });

  test("rejects non-.yore.internal SNI before invoking HTTP proxy handler", async () => {
    let localCaPem = "";
    await withProxyServer(80, "10.0.2.1", async (httpPort) => {
      const caResp = await httpOverPlainTcp(
        httpPort,
        `GET ${LOCAL_CA_HTTP_PATH} HTTP/1.1\r\nHost: 10.0.2.1\r\n\r\n`,
      );
      localCaPem = caResp.slice(caResp.indexOf("\r\n\r\n") + 4);
    });

    await withProxyServer(443, ALICE_V6, async (httpsPort) => {
      const err = await httpsOverTls({
        port: httpsPort,
        ca: localCaPem,
        servername: "example.com",
        rawRequest: "GET / HTTP/1.1\r\nHost: example.com\r\n\r\n",
      }).then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).not.toBeNull();
    });

    expect(fetched).toEqual([]);
  });

  test("serves the Surf directory over HTTPS for yore.internal apex", async () => {
    let localCaPem = "";
    await withProxyServer(80, "10.0.2.1", async (httpPort) => {
      const caResp = await httpOverPlainTcp(
        httpPort,
        `GET ${LOCAL_CA_HTTP_PATH} HTTP/1.1\r\nHost: 10.0.2.1\r\n\r\n`,
      );
      localCaPem = caResp.slice(caResp.indexOf("\r\n\r\n") + 4);
    });

    await withProxyServer(443, "10.0.2.1", async (httpsPort) => {
      const res = await httpsOverTls({
        port: httpsPort,
        ca: localCaPem,
        servername: "yore.internal",
        rawRequest: "GET / HTTP/1.1\r\nHost: yore.internal\r\n\r\n",
      });
      expect(res.authorized).toBe(true);
      expect(res.response).toContain("HTTP/1.1 200 OK");
      expect(res.response).toContain("Surf directory");
      expect(res.response).toContain("/.yore/ca.pem");
    });
  });
});
