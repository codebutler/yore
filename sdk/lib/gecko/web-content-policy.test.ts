import { expect, test } from "bun:test";
import { reportNavigation } from "../../platform/renderer/dom/web-view-navigation.ts";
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

/** A page in which the desktop hears of links, by `install`, and what a press in
 *  it comes to. */
function pressed(install: (document: unknown, window: unknown) => void) {
  const listeners: { listener: (event: unknown) => void; early: boolean }[] = [];
  const scrolled: unknown[] = [];
  const place = (top: number) => ({ getBoundingClientRect: () => ({ top }) });
  const window = {
    scrollBy: (_x: number, y: number) => void scrolled.push(["by", y]),
    scrollTo: (_x: number, y: number) => void scrolled.push(["to", y]),
  };
  install(
    {
      addEventListener(type: string, listener: (event: unknown) => void, early = false) {
        if (type === "click") listeners.push({ listener, early });
      },
      getElementById: (id: string) => (id === "the end" ? place(300) : null),
      getElementsByName: (name: string) => (name === "old" ? [place(-40)] : []),
      defaultView: window,
    },
    window,
  );
  /** A press on a link to `href`, inside a shadow root: from outside, the target
   *  is the root's host. `page`: what the page does with it when it hears of it. */
  return (href: string, page?: "answers" | "keeps") => {
    scrolled.length = 0;
    const link = {
      matches: (selector: string) => selector.split(", ").includes("a[href]"),
      getAttribute: (name: string) => (name === "href" ? href : null),
    };
    const host = { matches: () => false };
    const event = {
      target: host,
      defaultPrevented: false,
      composedPath: () => [{ matches: () => false }, link, {}, host, { matches: link }],
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
    const hear = (when: boolean) => {
      for (const { listener, early } of listeners) if (early === when) listener(event);
    };
    hear(true);
    if (page === "answers") event.preventDefault();
    if (page !== "keeps") hear(false);
    return { scrolled: [...scrolled], isPrevented: event.defaultPrevented };
  };
}

/** The bridge in a page of its own, and what it told of. */
function bridgeIn(report: boolean) {
  const told: { __yoreBridge: unknown[] | null } = { __yoreBridge: null };
  const press = pressed((document, window) => {
    // Execute the exact generated bridge against the fixture DOM, never external source.
    // oxlint-disable-next-line typescript/no-implied-eval
    const run = new Function("window", "document", `return ${bridgeScript(false, report)}`) as (
      host: unknown,
      dom: unknown,
    ) => unknown;
    run(Object.assign(window as object, { addEventListener() {} }, told), document);
    told.__yoreBridge = (window as typeof told).__yoreBridge;
  });
  return { press, told: () => told.__yoreBridge };
}

test("a scriptless opaque-origin document cannot navigate Gecko by clicking a link", () => {
  const { press, told } = bridgeIn(false);
  expect(press("https://example.com")).toEqual({ scrolled: [], isPrevented: true });
  expect(press("#old")).toEqual({ scrolled: [["by", -40]], isPrevented: true });
  expect(told()).toEqual([]);
});

test("a link goes where it goes in the browser's frame", () => {
  const reports: unknown[] = [];
  const inFrame = pressed((document) => {
    reportNavigation(document as Document, (navigation) => reports.push(navigation));
  });
  const { press, told } = bridgeIn(true);
  const places: Record<string, unknown[]> = {
    "#the%20end": [["by", 300]],
    "#old": [["by", -40]],
    "#": [["to", 0]],
    "#top": [["to", 0]],
    "#nowhere": [],
    "#100%": [],
    "/a": [],
  };
  for (const [href, scrolled] of Object.entries(places)) {
    expect(press(href)).toEqual({ scrolled, isPrevented: true });
    expect(inFrame(href)).toEqual({ scrolled, isPrevented: true });
  }
  // A button written as a link, which the page answers itself.
  expect(press("#", "answers")).toEqual({ scrolled: [], isPrevented: true });
  expect(inFrame("#", "answers")).toEqual({ scrolled: [], isPrevented: true });
  expect(told()).toEqual(reports);
  expect(reports).toHaveLength(8);
});

test("a page cannot keep a link from the app", () => {
  const { press, told } = bridgeIn(true);
  expect(press("/a", "keeps").isPrevented).toBe(true);
  expect(told()).toEqual([{ type: "link", href: "/a" }]);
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
