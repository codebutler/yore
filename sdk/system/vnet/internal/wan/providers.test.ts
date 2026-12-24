import { fixturePromise } from "../../../../std/testing/promise.ts";
import { required as requireFixture } from "../../../../std/testing/required.ts";
import { test, expect } from "bun:test";
import {
  WAN_PROVIDERS,
  getProvider,
  providerIdForUrl,
  resolvePuter,
  udpCapability,
  validateWispUrl,
  CUSTOM_PROVIDER_ID,
  DEFAULT_PROVIDER_ID,
  PUTER_API_ORIGIN,
} from "./providers.ts";

test("the demo providers resolve to their fixed v1 endpoints", async () => {
  const mercury = await requireFixture(
    getProvider("demo-mercury"),
    'providers.test.ts:15: expected getProvider("demo-mercury")',
  ).resolve();
  expect(mercury).toEqual({ url: "wss://wisp.mercurywork.shop/", wispVersion: 1 });
  const anura = await requireFixture(
    getProvider("demo-anura"),
    'providers.test.ts:17: expected getProvider("demo-anura")',
  ).resolve();
  expect(anura).toEqual({ url: "wss://anura.pro/", wispVersion: 1 });
  // Anura is flagged TCP-only for the UI.
  expect(
    requireFixture(
      getProvider("demo-anura"),
      'providers.test.ts:20: expected getProvider("demo-anura")',
    ).udp,
  ).toBe(false);
  expect(
    requireFixture(
      getProvider("demo-mercury"),
      'providers.test.ts:21: expected getProvider("demo-mercury")',
    ).udp,
  ).toBe(true);
});

test("only Puter requires a credential", () => {
  expect(WAN_PROVIDERS.filter((p) => p.requiresAuth).map((p) => p.id)).toEqual(["puter"]);
  expect(
    requireFixture(getProvider("puter"), 'providers.test.ts:26: expected getProvider("puter")')
      .credentialLabel,
  ).toBe("Puter API token");
});

test("udpCapability derives a scannable line from the udp flag", () => {
  const mercury = udpCapability(
    requireFixture(
      getProvider("demo-mercury"),
      'providers.test.ts:30: expected getProvider("demo-mercury")',
    ),
  );
  expect(mercury.ok).toBe(true);
  expect(mercury.text).toMatch(/UDP/);
  const anura = udpCapability(
    requireFixture(
      getProvider("demo-anura"),
      'providers.test.ts:33: expected getProvider("demo-anura")',
    ),
  );
  expect(anura.ok).toBe(false);
  expect(anura.text).toMatch(/TCP only/);
});

test("providerIdForUrl migrates known legacy endpoints", () => {
  expect(providerIdForUrl("wss://anura.pro/")).toBe("demo-anura");
  expect(providerIdForUrl("wss://wisp.mercurywork.shop/")).toBe(DEFAULT_PROVIDER_ID);
  expect(providerIdForUrl("garbage")).toBe(DEFAULT_PROVIDER_ID);
  // A self-hosted endpoint is a CUSTOM relay, not "close enough to the default".
  expect(providerIdForUrl("wss://relay.example.com/")).toBe(CUSTOM_PROVIDER_ID);
});

test("the custom provider resolves the user's own endpoint", async () => {
  const custom = requireFixture(
    getProvider(CUSTOM_PROVIDER_ID),
    "providers.test.ts:47: expected getProvider(CUSTOM_PROVIDER_ID)",
  );
  expect(custom.needsEndpoint).toBe(true);
  expect(custom.requiresAuth).toBe(false);
  expect(
    await custom.resolve(undefined, { custom: { url: "ws://127.0.0.1:9/", wispVersion: 1 } }),
  ).toEqual({
    url: "ws://127.0.0.1:9/",
    wispVersion: 1,
  });
  // v2 is honoured; anything else is v1.
  expect(
    await custom.resolve(undefined, {
      custom: { url: "wss://relay.example.com/", wispVersion: 2 },
    }),
  ).toEqual({ url: "wss://relay.example.com/", wispVersion: 2 });
});

test("the custom provider rejects a missing / non-WebSocket endpoint with a human message", async () => {
  const custom = requireFixture(
    getProvider(CUSTOM_PROVIDER_ID),
    "providers.test.ts:65: expected getProvider(CUSTOM_PROVIDER_ID)",
  );
  {
    expect(custom.resolve()).rejects.toThrow(/ws:\/\/ or wss:\/\//);
    await Promise.resolve();
  }
  {
    expect(
      custom.resolve(undefined, { custom: { url: "ftp://relay.example.com/", wispVersion: 1 } }),
    ).rejects.toThrow(/ws:\/\/ or wss:\/\//);
    await Promise.resolve();
  }
});

test("validateWispUrl normalizes what people actually paste", () => {
  // A bare host gains the trailing slash `new URL` implies.
  expect(validateWispUrl("wss://relay.example.com")).toEqual({
    ok: true,
    url: "wss://relay.example.com/",
  });
  // Surrounding whitespace from a copy/paste.
  expect(validateWispUrl("  ws://127.0.0.1:6001/wisp/  ")).toEqual({
    ok: true,
    url: "ws://127.0.0.1:6001/wisp/",
  });
  // An http(s) URL read out of a browser upgrades to the WebSocket scheme.
  expect(validateWispUrl("https://relay.example.com/wisp/")).toEqual({
    ok: true,
    url: "wss://relay.example.com/wisp/",
  });
  expect(validateWispUrl("http://127.0.0.1:6001/")).toEqual({
    ok: true,
    url: "ws://127.0.0.1:6001/",
  });
  // Failures explain themselves.
  const empty = validateWispUrl("   ");
  expect(empty.ok).toBe(false);
  if (empty.ok) throw new Error("Expected the empty URL to be rejected");
  expect(empty.error).toMatch(/ws:\/\//);
  expect(validateWispUrl("relay.example.com").ok).toBe(false); // no scheme → not a URL
  expect(validateWispUrl("ftp://relay.example.com/").ok).toBe(false);
});

test("udpCapability reports an unknown-capability relay honestly", () => {
  const cap = udpCapability(
    requireFixture(
      getProvider(CUSTOM_PROVIDER_ID),
      "providers.test.ts:101: expected getProvider(CUSTOM_PROVIDER_ID)",
    ),
  );
  expect(cap.ok).toBe(true); // not a warning — we simply don't know
  expect(cap.text).toMatch(/depends on your relay/);
});

// A minimal Response-like stub — enough for resolvePuter (ok/status/json).
function fakeResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => fixturePromise(() => body),
  } as Response;
}

test("resolvePuter mints a v1 token-in-path URL from the relay-token response", async () => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fakeFetch = ((url: string | URL | Request, init?: RequestInit) => {
    return fixturePromise(() => {
      const requestUrl = url instanceof Request ? url.url : url instanceof URL ? url.href : url;
      calls.push({ url: requestUrl, init });
      return fakeResponse(200, { token: "JWT123", server: "wss://relay.puter.com/" });
    });
  }) as typeof fetch;

  const resolved = await resolvePuter("api-token", fakeFetch);
  // Token-in-path (trailing slash on the relay host is normalized away).
  expect(resolved).toEqual({ url: "wss://relay.puter.com/JWT123/", wispVersion: 1 });

  // The account token is sent as a Bearer to the relay-token endpoint.
  expect(calls.length).toBe(1);
  expect(calls[0].url).toBe(`${PUTER_API_ORIGIN}/wisp/relay-token/create`);
  const headers = calls[0].init?.headers as Record<string, string>;
  expect(headers.Authorization).toBe("Bearer api-token");
});

test("resolvePuter surfaces a friendly error on a rejected token", async () => {
  const fakeFetch = (() => fixturePromise(() => fakeResponse(401, {}))) as typeof fetch;
  {
    expect(resolvePuter("bad", fakeFetch)).rejects.toThrow(/did not accept this token/);
    await Promise.resolve();
  }
});

test("resolvePuter requires a token and validates the response shape", async () => {
  {
    expect(resolvePuter("")).rejects.toThrow(/Enter a Puter API token/);
    await Promise.resolve();
  }
  const missingFields = (() =>
    fixturePromise(() => fakeResponse(200, { server: "wss://r/" }))) as typeof fetch;
  {
    expect(resolvePuter("t", missingFields)).rejects.toThrow(/did not answer as expected/);
    await Promise.resolve();
  }
});
