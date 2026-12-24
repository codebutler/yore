import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import {
  bridged,
  bridgeScript,
  contentPolicy,
  documentUrl,
  formsAllowed,
  parseBridgeReports,
  postScript,
  sourcePlan,
  withContentPolicy,
} from "./web-content-policy.ts";

test("a sandbox withholds scripts and form submission through the document's policy", () => {
  expect(contentPolicy(undefined)).toBeNull();
  expect(contentPolicy({})).toBe("script-src 'none'; form-action 'none'");
  expect(contentPolicy({ scripts: true, forms: true })).toBeNull();
  expect(contentPolicy({ sameOrigin: true, forms: true })).toBe("script-src 'none'");
});

test("the policy is the first thing parsed, after a doctype", () => {
  const meta = `<meta http-equiv="Content-Security-Policy" content="script-src 'none'; form-action 'none'">`;
  expect(withContentPolicy("<p>x</p>", {})).toBe(meta + "<p>x</p>");
  expect(withContentPolicy("<!DOCTYPE html>\n<p>x</p>", {})).toBe(
    "<!DOCTYPE html>" + meta + "\n<p>x</p>",
  );
  expect(withContentPolicy("<p>x</p>", undefined)).toBe("<p>x</p>");
  expect(documentUrl("<p>é</p>", undefined)).toBe(
    "data:text/html;charset=utf-8,%3Cp%3E%C3%A9%3C%2Fp%3E",
  );
});

test("the embedder reaches into the page where the DOM's iframe can", () => {
  expect(bridged(undefined)).toBe(true);
  expect(bridged({ sameOrigin: true })).toBe(true);
  expect(bridged({ scripts: true })).toBe(true);
  expect(bridged({ forms: true })).toBe(false);
  expect(bridged({})).toBe(false);
  expect(formsAllowed(undefined)).toBe(true);
  expect(formsAllowed({ forms: true })).toBe(true);
  expect(formsAllowed({ sameOrigin: true })).toBe(false);
});

test("addresses: desktop blob/data are read, sandboxed remote pages are refused", () => {
  expect(sourcePlan("blob:http://x/1", {})).toEqual({ type: "read" });
  expect(sourcePlan("data:text/html,hi", undefined)).toEqual({ type: "read" });
  expect(sourcePlan("https://example.com", undefined)).toEqual({ type: "load" });
  expect(sourcePlan("https://example.com", { scripts: true }).type).toBe("refuse");
  expect(sourcePlan("https://example.com", { sameOrigin: true }).type).toBe("refuse");
});

test("a scriptless opaque-origin document cannot navigate Gecko by clicking a link", () => {
  let click: ((event: { target: unknown; preventDefault(): void }) => void) | undefined;
  const document = {
    addEventListener(type: string, handler: typeof click) {
      if (type === "click") click = handler;
    },
  };
  const window = { __yoreBridge: null as unknown[] | null };
  // Execute the exact generated bridge against the fixture DOM, never external source.
  // oxlint-disable-next-line typescript/no-implied-eval
  const runBridge = new Function("window", "document", `return ${bridgeScript(false, false)}`) as (
    host: typeof window,
    dom: typeof document,
  ) => unknown;
  runBridge(window, document);
  let prevented = false;
  requireFixture(
    click,
    "web-content-policy.test.ts:60: expected click",
  )({
    target: { closest: () => ({ getAttribute: () => "https://example.com" }) },
    preventDefault: () => {
      prevented = true;
    },
  });
  expect(prevented).toBe(true);
  expect(window.__yoreBridge).toEqual([]);
});

test("bridge reports are read strictly", () => {
  expect(
    parseBridgeReports(
      JSON.stringify([
        { type: "link", href: "/a" },
        { type: "form", verb: "POST", fields: { a: "1", b: 2 }, action: "/f" },
        { type: "message", data: { ok: [1] } },
        { type: "link" },
        { type: "form", verb: "PUT", fields: {}, action: "" },
        null,
      ]),
    ),
  ).toEqual([
    { type: "link", href: "/a" },
    { type: "form", verb: "POST", fields: { a: "1", b: "" }, action: "/f" },
    { type: "message", data: { ok: [1] } },
  ]);
  expect(parseBridgeReports("not json")).toEqual([]);
  expect(parseBridgeReports("{}")).toEqual([]);
});

test("a posted message keeps its shape, binary data included", () => {
  const buffer = new Uint8Array([1, 2, 255]).buffer;
  const script = postScript({ cmd: "load", rom: buffer, list: [true, null] });
  const posted: unknown[] = [];
  const window = {
    __yoreHostSends: 0,
    postMessage: (message: unknown) => posted.push(message),
  };
  // Execute the exact generated post bridge to verify structured payload restoration.
  // oxlint-disable-next-line typescript/no-implied-eval
  const runPost = new Function("window", `return ${script}`) as (host: typeof window) => unknown;
  runPost(window);
  expect(window.__yoreHostSends).toBe(1);
  const message = posted[0] as { cmd: string; rom: ArrayBuffer; list: unknown[] };
  expect(message.cmd).toBe("load");
  expect([...new Uint8Array(message.rom)]).toEqual([1, 2, 255]);
  expect(message.list).toEqual([true, null]);
});
