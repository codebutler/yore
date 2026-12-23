import { fixturePromise } from "../../../std/testing/promise.ts";
import { required as requireFixture } from "../../../std/testing/required.ts";
// Self-divert (L4): requests addressed to this Yore computer's OWN key are served as
// SELF — by named Host, by raw [v6] Host literal, or with no Host at all —
// with zero peers online (the fetch seam is mocked; resolvePeer's SELF
// loopback is covered by client.ts / the network layer).
import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import {
  handleConnection,
  setNetWebForTests,
  setSelfKeyForTests,
  setDocumentRendererForTests,
  setAppLinkHandlerForTests,
} from "./proxy.ts";
import type { ProxyConn } from "../../vnet/internal/proxy/types.ts";
import { toIpv6, IDENTITY_YORE, splitPubkeyDnsLabels } from "../../vnet/internal/yore6-addr.ts";
import { formatProxyNodeUrl } from "../../vnet/internal/proxy/dns.ts";
import {
  rebuildProxyTable,
  resetProxyRegistryForTests,
} from "../../vnet/internal/proxy/registry.ts";
import { bindAppRuntime } from "../../apps.ts";
import { YoreError } from "../../../std/errors.ts";
import { PAGE_FAILED } from "../protocol.ts";
import { bindWebDocumentHost } from "../../../platform/web-document-host.ts";

const MY_KEY = "a1b2c3d4e5f6789012345678abcdef01a1b2c3d4e5f6789012345678abcdef01";
const OTHER_KEY = "ffeeddccbbaa99887766554433221100ffeeddccbbaa99887766554433221100";
const MY_V6 = toIpv6(IDENTITY_YORE, MY_KEY);
/**
 * The Host shape the system actually emits: a 64-hex key spans TWO labels.
 * Building fixtures as a single `name-<64hex>` label passes pubkeyFromDnsLabel
 * but is not a legal DNS label and is never produced by formatProxyNodeUrl —
 * that fixture hid a routing bug where only labels[0] was parsed, yielding
 * half a key.
 */
const MY_LABELS = splitPubkeyDnsLabels(MY_KEY);
const MY_HOST = `mypc-${MY_LABELS.a}.${MY_LABELS.b}.yore.internal`;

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

/** What the engine sends with an address it goes to. */
const GOING = "Upgrade-Insecure-Requests: 1\r\nPriority: u=0, i\r\n";

let fetched: { pubkey: string; path: string }[] = [];
let servers: { hostname: string; pubkey: string }[] = [];

beforeEach(() => {
  rebuildProxyTable({
    server: {
      proxy: {
        identity: IDENTITY_YORE,
        listen: [{ port: 80, protocol: "http" }],
        dns: { zone: "yore.internal" },
        module: () => Promise.resolve({ handleConnection }),
      },
    },
  });
  setAppLinkHandlerForTests(null);
  setDocumentRendererForTests((html) => html);
  fetched = [];
  servers = [{ hostname: "MyPC", pubkey: MY_KEY }];
  setSelfKeyForTests(MY_KEY);
  setNetWebForTests({
    ensureNetworkForBrowse() {},
    fetchPage(pubkey, path) {
      return fixturePromise(() => {
        fetched.push({ pubkey, path });
        return { body: "<html>my own site</html>" };
      });
    },
    fetchPost(pubkey, path) {
      return fixturePromise(() => {
        fetched.push({ pubkey, path });
        return { body: "<html>posted</html>" };
      });
    },
    fetchHead() {
      return fixturePromise(() => {
        return { body: "" };
      });
    },
    getServers() {
      return servers;
    },
  });
});

test("page fetching awaits an injected asynchronous network hook", async () => {
  const entered = Promise.withResolvers<undefined>();
  const gate = Promise.withResolvers<undefined>();
  setNetWebForTests({
    ensureNetworkForBrowse() {
      entered.resolve(undefined);
      return gate.promise;
    },
    fetchPage(pubkey, path) {
      return fixturePromise(() => {
        fetched.push({ pubkey, path });
        return { body: "network ready" };
      });
    },
    fetchPost() {
      return fixturePromise(() => ({ body: "" }));
    },
    fetchHead() {
      return fixturePromise(() => ({ body: "" }));
    },
    getServers() {
      return servers;
    },
  });
  const { conn, out } = connFor(`GET /index HTTP/1.1\r\nHost: ${MY_HOST}\r\n\r\n`, MY_V6);
  const completion = handleConnection(conn);
  try {
    await entered.promise;
    expect(fetched).toEqual([]);
    expect(out()).toBe("");
  } finally {
    gate.resolve(undefined);
    await completion;
  }
  expect(fetched).toEqual([{ pubkey: MY_KEY, path: "/index" }]);
  expect(out()).toContain("network ready");
});

test("only this computer's own side is told why a page failed", async () => {
  const why = "Line 3: no variable named secretPlan";
  const fail = () =>
    Promise.reject(new YoreError(`The script in this page did not run. ${why}.`, "ERENDER"));
  setNetWebForTests({
    ensureNetworkForBrowse() {},
    fetchPage: fail,
    fetchPost: fail,
    fetchHead: fail,
    getServers: () => servers,
  });
  for (const ownSide of [true, false]) {
    const { conn, out } = connFor(`GET / HTTP/1.1\r\nHost: ${MY_HOST}\r\n\r\n`, MY_V6);
    conn.ownSide = ownSide;
    await handleConnection(conn);
    expect(out()).toContain("HTTP/1.1 500");
    expect(out().includes("secretPlan")).toBe(ownSide);
    expect(out().includes(PAGE_FAILED)).toBe(!ownSide);
  }
});

test("app-scheme links dispatch without replacing the peer page", async () => {
  const opened: string[] = [];
  setAppLinkHandlerForTests((url) => {
    return fixturePromise(() => {
      opened.push(url);
    });
  });
  const target = "mail:compose?to=someone";
  const { conn, out } = connFor(
    `GET /.yore/open/${encodeURIComponent(target)} HTTP/1.1\r\nHost: ${MY_HOST}\r\n${GOING}\r\n`,
    MY_V6,
  );
  await handleConnection(conn);
  expect(opened).toEqual([target]);
  expect(out()).toContain("204 No Content");
  expect(out()).not.toContain("location:");
  expect(fetched).toHaveLength(0);
});

test("local pages can dispatch app links through the same gateway", async () => {
  const opened: string[] = [];
  setAppLinkHandlerForTests((url) => {
    return fixturePromise(() => {
      opened.push(url);
    });
  });
  const target = "unknownapp:thing";
  const { conn, out } = connFor(
    `GET /.yore/open/${encodeURIComponent(target)} HTTP/1.1\r\nHost: local.yore.internal\r\n${GOING}\r\n`,
    "10.0.2.1",
  );
  await handleConnection(conn);
  expect(opened).toEqual([target]);
  expect(out()).toContain("204 No Content");
});

afterEach(() => {
  resetProxyRegistryForTests();
  setSelfKeyForTests(null);
  setNetWebForTests(null);
  setDocumentRendererForTests(null);
});

test("a link holds no other link that would open unasked", async () => {
  const opened: string[] = [];
  const release = bindAppRuntime({
    APPS: { memo: { id: "memo", label: "Memo", kind: "app" } },
    loadAppModule: () =>
      Promise.resolve({ openUrl: (url: unknown) => void opened.push(String(url)) }),
  } as never);
  try {
    for (const outer of ["nobodys:", "http://a.example/", ""]) {
      const target = `${outer}#link=${encodeURIComponent("memo:join?s=1")}`;
      const { conn, out } = connFor(
        `GET /.yore/open/${encodeURIComponent(target)} HTTP/1.1\r\nHost: ${MY_HOST}\r\n${GOING}\r\n`,
        MY_V6,
      );
      await handleConnection(conn);
      expect(out()).not.toContain("204 No Content");
    }
    expect(opened).toEqual([]);
  } finally {
    release();
  }
});

describe("the hosts this gateway answers for", () => {
  const ask = async (host: string, line = "GET /index", more = "") => {
    const { conn, out } = connFor(`${line} HTTP/1.1\r\nHost: ${host}\r\n${more}\r\n`, "10.0.2.1");
    await handleConnection(conn);
    return out();
  };

  test("another Internet name gets nothing, whatever it holds or says", async () => {
    const { a, b } = MY_LABELS;
    for (const host of [
      "www.example.com",
      `x-${a}.${b}.example.com`,
      `${a}.${b}.pk.example.com`,
      "local.yore.internal.example.com",
      "yore.internal.example.com:80",
      "notyore.internal",
      "www.example.com.",
    ]) {
      const from = `Origin: http://${host}\r\nReferer: http://${host}/\r\nContent-Length: 0\r\n`;
      for (const line of [
        "GET /index",
        "POST /book",
        "GET /.yore/ca.pem",
        "GET /.yore/open/memo%3Aa",
      ])
        expect(await ask(host, line, from + GOING)).toBe(
          "HTTP/1.1 421 Misdirected Request\r\ncontent-length: 0\r\nconnection: close\r\n\r\n",
        );
    }
    expect(fetched).toEqual([]);
  });

  test("a full name may end in a dot", async () => {
    expect(await ask(`${MY_HOST}.`)).toContain("my own site");
  });

  test("addresses, the zones and the user's own records are answered", async () => {
    for (const host of ["10.0.2.1", "yore.internal", "gateway.internal"])
      expect(await ask(host)).toContain("Surf directory");
  });

  test("a site whose computer calls itself like an Internet name is not at it", async () => {
    servers.push({ hostname: "www.example.com", pubkey: OTHER_KEY });
    expect(await ask("www.example.com")).toStartWith("HTTP/1.1 421 ");
    expect(fetched).toEqual([]);
  });
});

describe("self-divert (own key served locally)", () => {
  test("bundled document assets are supplied by the selected host", async () => {
    const release = bindWebDocumentHost({
      prepare: (html) => html,
      rewriteLinks: (html) => html,
      serveAsset: (path, method) =>
        fixturePromise(() => ({
          status: path === "/.yore/fonts.css" && method === "GET" ? 200 : 404,
          headers: { "content-type": "text/css" },
          body: "host-fonts",
        })),
    });
    try {
      const { conn, out } = connFor(
        `GET /.yore/fonts.css HTTP/1.1\r\nHost: ${MY_HOST}\r\n\r\n`,
        MY_V6,
      );
      await handleConnection(conn);
      expect(out()).toContain("200 OK");
      expect(out()).toContain("host-fonts");
    } finally {
      release();
    }
  });

  test("Host with own full key on yore6 dest serves SELF", async () => {
    const { conn, out } = connFor(`GET /index HTTP/1.1\r\nHost: ${MY_HOST}\r\n\r\n`, MY_V6);
    await handleConnection(conn);
    expect(fetched).toEqual([{ pubkey: MY_KEY, path: "/index" }]);
    expect(conn.peerKey).toBe(MY_KEY);
    expect(out()).toContain("my own site");
  });

  test("raw [v6] Host literal of own address serves SELF, not the directory", async () => {
    const { conn, out } = connFor(`GET / HTTP/1.1\r\nHost: [${MY_V6}]\r\n\r\n`, MY_V6);
    await handleConnection(conn);
    expect(fetched).toEqual([{ pubkey: MY_KEY, path: "/" }]);
    expect(out()).toContain("my own site");
    expect(out()).not.toContain("Surf directory");
  });

  test("missing Host on own yore6 dest serves SELF", async () => {
    const { conn, out } = connFor("GET / HTTP/1.1\r\n\r\n", MY_V6);
    await handleConnection(conn);
    expect(fetched.length).toBe(1);
    expect(out()).toContain("my own site");
  });

  test("[v6] Host literal alone (empty destAddr) selects SELF too", async () => {
    const { conn, out } = connFor(`GET / HTTP/1.1\r\nHost: [${MY_V6}]\r\n\r\n`, "");
    await handleConnection(conn);
    expect(fetched).toEqual([{ pubkey: MY_KEY, path: "/" }]);
    expect(out()).toContain("my own site");
  });

  test("someone else's v6 literal still gets the directory", async () => {
    const otherV6 = toIpv6(IDENTITY_YORE, OTHER_KEY);
    const { conn, out } = connFor(`GET / HTTP/1.1\r\nHost: [${otherV6}]\r\n\r\n`, otherV6);
    await handleConnection(conn);
    expect(fetched.length).toBe(0);
    expect(out()).toContain("Surf directory");
  });

  test("no identity yet → directory (no false self-match)", async () => {
    setSelfKeyForTests(null); // getIdentitySync() is null headless
    const { conn, out } = connFor(`GET / HTTP/1.1\r\nHost: [${MY_V6}]\r\n\r\n`, MY_V6);
    await handleConnection(conn);
    expect(fetched.length).toBe(0);
    expect(out()).toContain("Surf directory");
  });
});

describe("split-label hosts (the shape formatProxyNodeUrl emits)", () => {
  test("the Host from a generated node URL routes to the full key", async () => {
    const url = formatProxyNodeUrl({ hostname: "MyPC", pubkey: MY_KEY, zone: "yore.internal" });
    const host = new URL(url).hostname;
    expect(host).toBe(MY_HOST);
    const { conn } = connFor(`GET / HTTP/1.1\r\nHost: ${host}\r\n\r\n`, MY_V6);
    await handleConnection(conn);
    // The full 64-hex key, not the 32-hex first half.
    expect(conn.peerKey).toBe(MY_KEY);
    expect(fetched).toEqual([{ pubkey: MY_KEY, path: "/" }]);
  });

  test("the nameless .pk form routes too", async () => {
    const url = formatProxyNodeUrl({ hostname: "  ", pubkey: MY_KEY, zone: "yore.internal" });
    const host = new URL(url).hostname;
    expect(host).toBe(`${MY_LABELS.a}.${MY_LABELS.b}.pk.yore.internal`);
    const { conn } = connFor(`GET / HTTP/1.1\r\nHost: ${host}\r\n\r\n`, MY_V6);
    await handleConnection(conn);
    expect(conn.peerKey).toBe(MY_KEY);
  });

  test("half a key in one label does not route", async () => {
    const { conn, out } = connFor(
      `GET / HTTP/1.1\r\nHost: mypc-${MY_LABELS.a}.yore.internal\r\n\r\n`,
      MY_V6,
    );
    await handleConnection(conn);
    expect(conn.peerKey).toBe("");
    expect(out()).toContain("Surf directory");
  });
});

test("explicit Yore GET form redirect resolves the full key and decodes fields", async () => {
  const target = encodeURIComponent(`yore://${MY_KEY}/next.md?old=1`);
  const { conn, out } = connFor(
    `GET /.yore/submit/${target}?note=hello+world%2B HTTP/1.1\r\nHost: ${MY_HOST}\r\n\r\n`,
    MY_V6,
  );
  await handleConnection(conn);
  expect(fetched).toHaveLength(0);
  expect(out()).toContain("307 Temporary Redirect");
  const location = requireFixture(
    /^location: (.+)\r$/m.exec(out()),
    "proxy-self.test.ts:268: expected /^location: (.+)\\r$/m.exec(out())",
  )[1];
  const url = new URL(location);
  expect(url.pathname).toBe("/next.md");
  expect(url.searchParams.get("note")).toBe("hello world+");
  expect(url.searchParams.has("old")).toBe(false);
});

test("explicit Yore POST action uses a method-preserving redirect", async () => {
  const target = encodeURIComponent(`yore://${MY_KEY}/next.md`);
  const { conn, out } = connFor(
    `POST /.yore/submit/${target} HTTP/1.1\r\nHost: ${MY_HOST}\r\nOrigin: http://${MY_HOST}\r\nContent-Length: 3\r\n\r\na=b`,
    MY_V6,
  );
  await handleConnection(conn);
  expect(out()).toContain("307 Temporary Redirect");
  expect(fetched).toHaveLength(0);
});

test("gateway page responses allow scripts while restricting objects and base URLs", async () => {
  const { conn, out } = connFor(`GET / HTTP/1.1\r\nHost: ${MY_HOST}\r\n\r\n`, MY_V6);
  await handleConnection(conn);
  expect(out()).toContain(
    "content-security-policy: object-src 'none'; base-uri 'none'; sandbox allow-same-origin allow-forms allow-scripts",
  );
});

test("Yore paths beginning with two slashes cannot change the redirect authority", async () => {
  const target = encodeURIComponent(`yore://${MY_KEY}//outside.example/path`);
  const { conn, out } = connFor(
    `GET /.yore/open/${target} HTTP/1.1\r\nHost: ${MY_HOST}\r\n\r\n`,
    MY_V6,
  );
  await handleConnection(conn);
  const url = new URL(
    requireFixture(
      /^location: (.+)\r$/m.exec(out()),
      "proxy-self.test.ts:301: expected /^location: (.+)\\r$/m.exec(out())",
    )[1],
  );
  expect(url.hostname).toContain(MY_LABELS.a);
  expect(url.pathname).toBe("//outside.example/path");
});

test("empty GET forms replace the action query with an empty query", async () => {
  const target = encodeURIComponent(`yore://${MY_KEY}/next.md?old=1`);
  const { conn, out } = connFor(
    `GET /.yore/submit/${target} HTTP/1.1\r\nHost: ${MY_HOST}\r\n\r\n`,
    MY_V6,
  );
  await handleConnection(conn);
  expect(
    new URL(
      requireFixture(
        /^location: (.+)\r$/m.exec(out()),
        "proxy-self.test.ts:313: expected /^location: (.+)\\r$/m.exec(out())",
      )[1],
    ).search,
  ).toBe("");
});

describe("friendly HTTP hosts", () => {
  test("case-insensitive friendly Host with port routes on its identity address", async () => {
    const { conn, out } = connFor("GET /index HTTP/1.1\r\nHost: MYPC:80\r\n\r\n", MY_V6);
    await handleConnection(conn);
    expect(conn.peerKey).toBe(MY_KEY);
    expect(fetched).toEqual([{ pubkey: MY_KEY, path: "/index" }]);
    expect(out()).toContain("my own site");
  });

  test("a discovered friendly host also routes through the IPv4 gateway", async () => {
    servers.push({ hostname: "Other", pubkey: OTHER_KEY });
    const { conn } = connFor("GET /next HTTP/1.1\r\nHost: other\r\n\r\n", "10.0.2.1");
    await handleConnection(conn);
    expect(fetched).toEqual([{ pubkey: OTHER_KEY, path: "/next" }]);
  });

  test("friendly Host cannot select a different identity from the IPv6 destination", async () => {
    const { conn, out } = connFor(
      "GET / HTTP/1.1\r\nHost: mypc\r\n\r\n",
      toIpv6(IDENTITY_YORE, OTHER_KEY),
    );
    await handleConnection(conn);
    expect(conn.peerKey).toBe("");
    expect(fetched).toEqual([]);
    expect(out()).toContain("Surf directory");
  });

  test("an unknown Host on our own IPv6 address still gets the directory", async () => {
    const { conn, out } = connFor("GET / HTTP/1.1\r\nHost: unknown\r\n\r\n", MY_V6);
    await handleConnection(conn);
    expect(fetched).toEqual([]);
    expect(out()).toContain("Surf directory");
  });

  test("IPv6 destination disambiguates duplicate friendly names", async () => {
    servers.push({ hostname: "mypc", pubkey: OTHER_KEY });
    const { conn } = connFor("GET / HTTP/1.1\r\nHost: mypc\r\n\r\n", MY_V6);
    await handleConnection(conn);
    expect(fetched).toEqual([{ pubkey: MY_KEY, path: "/" }]);
  });

  test("ambiguous gateway Host does not arbitrarily choose a peer", async () => {
    servers.push({ hostname: "mypc", pubkey: OTHER_KEY });
    const { conn, out } = connFor("GET / HTTP/1.1\r\nHost: mypc\r\n\r\n", "10.0.2.1");
    await handleConnection(conn);
    expect(fetched).toEqual([]);
    expect(out()).toContain("Surf directory");
  });

  test("a mismatched key-bearing Host cannot fall back to a matching friendly name", async () => {
    servers.push({ hostname: MY_HOST, pubkey: OTHER_KEY });
    const { conn, out } = connFor(
      `GET / HTTP/1.1\r\nHost: ${MY_HOST}\r\n\r\n`,
      toIpv6(IDENTITY_YORE, OTHER_KEY),
    );
    await handleConnection(conn);
    expect(fetched).toEqual([]);
    expect(out()).toContain("Surf directory");
  });
});

test("another computer's links and forms are not looked up or sent on for it", async () => {
  const looked: string[] = [];
  setNetWebForTests({
    ensureNetworkForBrowse() {
      looked.push("network");
    },
    fetchPage: () => Promise.reject(new Error("not asked for")),
    fetchPost: () => Promise.reject(new Error("not asked for")),
    fetchHead: () => Promise.reject(new Error("not asked for")),
    getServers() {
      looked.push("servers");
      return servers;
    },
  });
  const site = encodeURIComponent(`yore://${OTHER_KEY}/page`);
  for (const path of [
    `/.yore/open/${site}`,
    `/.yore/submit/${site}`,
    `/.yore/open/${encodeURIComponent("mail:compose")}`,
    "/.yore/open/",
    "/.yore/submit",
  ])
    for (const method of ["GET", "HEAD", "POST"]) {
      const { conn, out } = connFor(
        `${method} ${path} HTTP/1.1\r\nHost: ${MY_HOST}\r\nOrigin: http://${MY_HOST}\r\n\r\n`,
        MY_V6,
      );
      conn.ownSide = false;
      await handleConnection(conn);
      expect(out()).toStartWith("HTTP/1.1 403");
      expect(out()).not.toContain("location");
    }
  expect(looked).toEqual([]);
});
