import { expect, test } from "bun:test";

const swUrl = new URL("../../sw.js", import.meta.url).href;

async function runSwScript(source: string) {
  const child = Bun.spawn([process.execPath, "--eval", source], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [status, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
  return stdout;
}

function harnessPreamble(): string {
  return `
import { strict as assert } from "node:assert";
const listeners = new Map();
globalThis.self = Object.assign(globalThis, {
  location: new URL("https://yore.computer/sw.js"),
  addEventListener(type, fn) {
    if (!listeners.has(type)) listeners.set(type, []);
    listeners.get(type).push(fn);
  },
  skipWaiting: async () => {},
  clients: { claim: async () => {} },
});
let fetchImpl = async () => new Response("", { status: 200 });
globalThis.fetch = (req, init) => fetchImpl(req, init);
await import(${JSON.stringify(swUrl)});
function dispatchFetch(request) {
  let promise = null;
  let responded = false;
  const event = {
    request,
    respondWith(p) {
      responded = true;
      promise = Promise.resolve(p);
    },
  };
  for (const fn of listeners.get("fetch") ?? []) fn(event);
  return { responded, promise };
}
`;
}

test("sw bounds concurrent upstream fetches to stay under HTTP/3 stream limits", async () => {
  await runSwScript(`
${harnessPreamble()}
let inFlight = 0;
let maxInFlight = 0;
const waiters = [];
fetchImpl = () => {
  inFlight++;
  if (inFlight > maxInFlight) maxInFlight = inFlight;
  return new Promise((resolve) => {
    waiters.push(() => {
      inFlight--;
      resolve(new Response("export const x: number = 1;", { status: 200 }));
    });
  });
};
const pending = [];
let settled = 0;
for (let i = 0; i < 60; i++) {
  const req = new Request("https://yore.computer/mod-" + i + ".ts");
  const { responded, promise } = dispatchFetch(req);
  assert.equal(responded, true);
  pending.push(promise);
  void promise.finally(() => {
    settled++;
  });
}
while (settled < 60) {
  await new Promise((r) => setTimeout(r, 1));
  while (waiters.length > 0) waiters.shift()();
}
const responses = await Promise.all(pending);
assert.equal(responses.length, 60);
assert.equal(maxInFlight, 24);
for (const res of responses) {
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Content-Type"), "text/javascript");
  assert.equal(res.headers.get("Cross-Origin-Embedder-Policy"), "require-corp");
  assert.equal(res.headers.get("Cross-Origin-Opener-Policy"), "same-origin");
  assert.equal(res.headers.get("Cross-Origin-Resource-Policy"), "cross-origin");
  const body = await res.text();
  assert.equal(body.includes("export const x = 1"), true);
}
`);
});

test("sw retries transient TypeError failures on both fetch and response body reads", async () => {
  await runSwScript(`
${harnessPreamble()}
// 1. Two transient TypeError failures during fetch(), 3rd succeeds
let fetchAttempts = 0;
fetchImpl = async () => {
  fetchAttempts++;
  if (fetchAttempts <= 2) throw new TypeError("Load failed");
  return new Response("export const ok: boolean = true;", { status: 200 });
};
const first = dispatchFetch(new Request("https://yore.computer/retry-fetch.ts"));
const res1 = await first.promise;
assert.equal(fetchAttempts, 3);
assert.equal(res1.status, 200);
assert.equal((await res1.text()).includes("export const ok = true"), true);

// 2. Transient TypeError during res.text() mid-stream read retries
let bodyAttempts = 0;
fetchImpl = async () => {
  bodyAttempts++;
  if (bodyAttempts === 1) {
    return {
      ok: true,
      status: 200,
      text: async () => {
        throw new TypeError("Load failed");
      },
    };
  }
  return new Response("export const bodyOk: boolean = true;", { status: 200 });
};
const second = dispatchFetch(new Request("https://yore.computer/retry-body.ts"));
const res2 = await second.promise;
assert.equal(bodyAttempts, 2);
assert.equal(res2.status, 200);
assert.equal((await res2.text()).includes("export const bodyOk = true"), true);

// 3. Exhausting retries propagates TypeError
let alwaysFail = 0;
fetchImpl = async () => {
  alwaysFail++;
  throw new TypeError("Load failed");
};
const third = dispatchFetch(new Request("https://yore.computer/exhaust.ts"));
await assert.rejects(third.promise, TypeError);
assert.equal(alwaysFail, 4);
`);
});

test("sw does not retry non-ok responses or aborts and preserves fast paths", async () => {
  await runSwScript(`
${harnessPreamble()}
// 404 is returned immediately without retry
let calls = 0;
fetchImpl = async () => {
  calls++;
  return new Response("missing", { status: 404 });
};
const notFound = dispatchFetch(new Request("https://yore.computer/missing.ts"));
const res404 = await notFound.promise;
assert.equal(res404.status, 404);
assert.equal(calls, 1);

// Aborted request is not retried
calls = 0;
const ac = new AbortController();
fetchImpl = async () => {
  calls++;
  ac.abort();
  throw new TypeError("aborted during fetch");
};
const aborted = dispatchFetch(new Request("https://yore.computer/aborted.ts", { signal: ac.signal }));
await assert.rejects(aborted.promise, TypeError);
assert.equal(calls, 1);

// AbortError is not retried
calls = 0;
fetchImpl = async () => {
  calls++;
  throw new DOMException("The operation was aborted", "AbortError");
};
const abortErr = dispatchFetch(new Request("https://yore.computer/abort-err.js"));
await assert.rejects(abortErr.promise, (e) => e.name === "AbortError");
assert.equal(calls, 1);

// only-if-cached + non-same-origin is ignored (browser forbids fetching it)
const cachedReq = {
  url: "https://yore.computer/foo.js",
  method: "GET",
  cache: "only-if-cached",
  mode: "cors",
  destination: "script",
};
assert.equal(dispatchFetch(cachedReq).responded, false);

// .wasm with empty destination passes straight through
const wasmReq = {
  url: "https://yore.computer/vendor/canvaskit/canvaskit.wasm",
  method: "GET",
  cache: "default",
  mode: "same-origin",
  destination: "",
};
assert.equal(dispatchFetch(wasmReq).responded, false);

// ?profile-probe=1 returns 204 locally without hitting upstream fetch
calls = 0;
const probe = dispatchFetch(new Request("https://yore.computer/sw.js?profile-probe=1"));
assert.equal(probe.responded, true);
const probeRes = await probe.promise;
assert.equal(probeRes.status, 204);
assert.equal(calls, 0);
`);
});

test("sw handles null-body statuses and re-fetches leaked 304s for non-conditional requests", async () => {
  await runSwScript(`
${harnessPreamble()}
const emptyStream = () => new ReadableStream({ start(c) { c.close(); } });
const mockNullBody = (status, statusText) => ({
  ok: status >= 200 && status < 300,
  status,
  statusText,
  type: "basic",
  headers: new Headers(),
  body: emptyStream(),
});

// 1. Non-conditional GET / receiving a leaked 304 retries once with cache: "reload"
let calls = 0;
let reloadSeen = null;
fetchImpl = async (_req, init) => {
  calls++;
  if (calls === 1) return mockNullBody(304, "Not Modified");
  reloadSeen = init?.cache ?? null;
  return new Response("<!doctype html><title>Yore</title>", {
    status: 200,
    headers: { "Content-Type": "text/html" },
  });
};
const rootFetch = dispatchFetch(new Request("https://yore.computer/"));
assert.equal(rootFetch.responded, true);
const rootRes = await rootFetch.promise;
assert.equal(calls, 2);
assert.equal(reloadSeen, "reload");
assert.equal(rootRes.status, 200);
assert.equal(rootRes.headers.get("Cross-Origin-Embedder-Policy"), "require-corp");
assert.equal(rootRes.headers.get("Cross-Origin-Opener-Policy"), "same-origin");
assert.equal(rootRes.headers.get("Cross-Origin-Resource-Policy"), "cross-origin");
assert.equal((await rootRes.text()).includes("<title>Yore</title>"), true);

// 2. Non-conditional GET /mod.ts receiving a leaked 304 retries with cache: "reload" and transpiles
calls = 0;
reloadSeen = null;
fetchImpl = async (_req, init) => {
  calls++;
  if (calls === 1) return mockNullBody(304, "Not Modified");
  reloadSeen = init?.cache ?? null;
  return new Response("export const v: number = 7;", { status: 200 });
};
const tsFetch = dispatchFetch(new Request("https://yore.computer/mod.ts"));
assert.equal(tsFetch.responded, true);
const tsRes = await tsFetch.promise;
assert.equal(calls, 2);
assert.equal(reloadSeen, "reload");
assert.equal(tsRes.status, 200);
assert.equal(tsRes.headers.get("Content-Type"), "text/javascript");
assert.equal((await tsRes.text()).includes("export const v = 7"), true);

// 3. Conditional GET with If-None-Match keeps 304 without re-fetching and strips non-null body
calls = 0;
fetchImpl = async () => {
  calls++;
  return mockNullBody(304, "Not Modified");
};
const condReq = new Request("https://yore.computer/package.json", {
  headers: { "If-None-Match": '"abc"' },
});
const condFetch = dispatchFetch(condReq);
assert.equal(condFetch.responded, true);
const condRes = await condFetch.promise;
assert.equal(calls, 1);
assert.equal(condRes.status, 304);
assert.equal(condRes.headers.get("Cross-Origin-Embedder-Policy"), "require-corp");
assert.equal(condRes.headers.get("Cross-Origin-Opener-Policy"), "same-origin");
assert.equal(condRes.headers.get("Cross-Origin-Resource-Policy"), "cross-origin");

// 4. 204 No Content with non-null ReadableStream body succeeds without TypeError
calls = 0;
fetchImpl = async () => {
  calls++;
  return mockNullBody(204, "No Content");
};
const noContentFetch = dispatchFetch(new Request("https://yore.computer/ping"));
assert.equal(noContentFetch.responded, true);
const noContentRes = await noContentFetch.promise;
assert.equal(calls, 1);
assert.equal(noContentRes.status, 204);
assert.equal(noContentRes.headers.get("Cross-Origin-Embedder-Policy"), "require-corp");
assert.equal(noContentRes.headers.get("Cross-Origin-Opener-Policy"), "same-origin");
assert.equal(noContentRes.headers.get("Cross-Origin-Resource-Policy"), "cross-origin");
`);
});

test("sw serves media only to be read, shown or played, and never as a page", async () => {
  await runSwScript(`
${harnessPreamble()}
fetchImpl = async () =>
  new Response("<p>page</p>", { status: 200, headers: { "Content-Type": "text/html" } });
const stored = new Response("<p>page</p>", { headers: { "Content-Type": "text/html" } });
const sha = "a".repeat(64);
globalThis.caches = {
  open: async () => ({
    keys: async () => [new Request("https://yore.computer/media/" + sha)],
    match: async () => stored.clone(),
  }),
};
for (const path of ["media-proxy?url=https%3A%2F%2Fexample.com%2Fa", "media/" + sha]) {
  const res = await dispatchFetch(new Request("https://yore.computer/" + path)).promise;
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Content-Security-Policy"), "sandbox");
  assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(await res.text(), "<p>page</p>");
  let fetched = 0;
  const upstream = fetchImpl;
  fetchImpl = async () => {
    fetched++;
    return upstream();
  };
  for (const destination of ["document", "iframe", "frame", "fencedframe", "script", "worker",
    "sharedworker", "serviceworker", "audioworklet", "paintworklet", "style", "font", "json",
    "object", "embed", "xslt", "manifest", "report", "something-new"]) {
    const request = new Request("https://yore.computer/" + path);
    Object.defineProperty(request, "destination", { value: destination });
    assert.equal((await dispatchFetch(request).promise).status, 403, destination);
  }
  assert.equal(fetched, 0);
  fetchImpl = upstream;
  for (const destination of ["", "image", "audio", "video", "track"]) {
    const request = new Request("https://yore.computer/" + path);
    Object.defineProperty(request, "destination", { value: destination });
    assert.equal((await dispatchFetch(request).promise).status, 200, destination || "fetch");
  }
}
`);
});

test("sw fetches what is elsewhere at one path only", async () => {
  await runSwScript(`
${harnessPreamble()}
const went = [];
fetchImpl = async (it) => {
  went.push(typeof it === "string" ? it : it.url);
  return new Response("x", { status: 200 });
};
for (const path of ["sdk/media-proxy", "xmedia-proxy"])
  await dispatchFetch(new Request("https://yore.computer/" + path + "?url=https%3A%2F%2Fexample.com%2Fa"))?.promise;
assert.ok(went.every((it) => it.startsWith("https://yore.computer/")), went.join(" "));
`);
});
