import { expect, test } from "bun:test";
import { reportNavigation } from "../../platform/renderer/dom/web-view-navigation.ts";
import {
  bridged,
  bridgeScript,
  contentPolicy,
  documentUrl,
  formsAllowed,
  HEED_BRIDGE,
  HUSH_BRIDGE,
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

const PAGE = "https://document.invalid/";

interface FakePage {
  /** The page's `<base>`. */
  base?: string;
  /** What the page does at its document, where it listens after the desktop. */
  page?: "answers" | "keeps";
  /** Its markup has these names, each before the document's own. */
  names?: string[];
  /** The page changed what scrolls it. */
  broken?: boolean;
}

/** A press on a link to `href` in a page where `install` listens. */
function press(
  install: (window: object, document: object) => void,
  href: string,
  { base = PAGE, page, names = [], broken = false }: FakePage = {},
) {
  const scrolled: unknown[] = [];
  const early: ((event: unknown) => void)[] = [];
  const late: ((event: unknown) => void)[] = [];
  class Node {
    get baseURI() {
      return base;
    }
  }
  class Element extends Node {
    constructor(readonly attributes: Record<string, string> = {}) {
      super();
    }
    matches(selector: string) {
      return selector.split(", ").includes("a[href]") && "href" in this.attributes;
    }
    getAttribute(name: string) {
      return this.attributes[name] ?? null;
    }
    getBoundingClientRect() {
      return { top: Number(this.attributes.top) };
    }
  }
  class Document extends Node {
    get URL() {
      return PAGE;
    }
    getElementById(id: string) {
      return id === "the end" ? new Element({ top: "300" }) : null;
    }
    getElementsByName(name: string) {
      return name === "old" ? [new Element({ top: "-40" })] : [];
    }
  }
  const document = new Document();
  for (const name of names) Object.defineProperty(document, name, { value: new Element() });
  // What the window has by a name in the markup comes after all of its own.
  const window = Object.assign(Object.create({ __yoreBridge: new Element() }) as object, {
    document,
    Document,
    Element,
    HTMLFormElement: class extends Element {},
    Node,
    addEventListener(type: string, listener: (event: unknown) => void, capture = false) {
      if (type === "click") (capture ? early : late).push(listener);
    },
    scrollBy(_x: number, y: number) {
      if (broken) throw new Error("no more");
      scrolled.push(["by", y]);
    },
    scrollTo: (_x: number, y: number) => void scrolled.push(["to", y]),
  });
  install(window, document);
  // Inside a shadow root: from outside, the target is the root's host.
  const host = new Element();
  const event = {
    target: host,
    defaultPrevented: false,
    composedPath: () => [new Element(), new Element({ href }), {}, host, document, window],
    preventDefault() {
      this.defaultPrevented = true;
    },
  };
  for (const listener of early) listener(event);
  if (page === "answers") event.preventDefault();
  if (page !== "keeps") for (const listener of late) listener(event);
  return { scrolled, isPrevented: event.defaultPrevented };
}

/** The same in the browser's frame and in the other engines, which have to
 *  agree; `told` is what the app heard. */
function pressBoth(href: string, options?: FakePage) {
  const told: unknown[] = [];
  const inFrame = press(
    (window) => {
      reportNavigation(window as Window & typeof globalThis, (navigation) => told.push(navigation));
    },
    href,
    options,
  );
  const here = pressBridged(href, options);
  expect(here).toEqual({ ...inFrame, told });
  return here;
}

/** Presses a link in a page with the bridge, once the page has run `after` too. */
function pressBridged(href: string, options?: FakePage, report = true, after = "") {
  let bridge: { __yoreBridge?: unknown } = {};
  const pressed = press(
    (window, document) => {
      bridge = window;
      // Execute the exact generated bridge against the fixture DOM, never external source.
      // oxlint-disable-next-line typescript/no-implied-eval
      const run = new Function("window", "document", `return ${bridgeScript(false, report)}`) as (
        host: unknown,
        dom: unknown,
      ) => unknown;
      run(window, document);
      // oxlint-disable-next-line typescript/no-implied-eval
      const runAfter = new Function("window", after) as (host: unknown) => unknown;
      runAfter(window);
    },
    href,
    options,
  );
  return { ...pressed, told: bridge.__yoreBridge };
}

test("a page that another takes the place of tells of no link, and still refuses them", () => {
  const pressed = pressBridged("https://example.com", {}, true, HUSH_BRIDGE);
  expect(pressed).toMatchObject({ scrolled: [], isPrevented: true });
  expect(JSON.stringify(pressed.told)).toBe("[]");
  // The new page is in the same document.
  const again = pressBridged("https://example.com", {}, true, `${HUSH_BRIDGE};${HEED_BRIDGE}`);
  expect(again).toMatchObject({
    isPrevented: true,
    told: [{ type: "link", href: "https://example.com" }],
  });
});

test("a scriptless opaque-origin document cannot navigate Gecko by clicking a link", () => {
  expect(pressBridged("https://example.com", {}, false)).toEqual({
    scrolled: [],
    isPrevented: true,
    told: [],
  });
  expect(pressBridged("#old", {}, false).scrolled).toEqual([["by", -40]]);
});

test("a link to a place in the page scrolls to it", () => {
  const places: Record<string, unknown[]> = {
    "#the%20end": [["by", 300]],
    "#old": [["by", -40]],
    "#": [["to", 0]],
    "#top": [["to", 0]],
    "#nowhere": [],
    "#100%": [],
    "/a": [],
  };
  for (const base of [PAGE, "https://elsewhere.example/"])
    for (const [href, scrolled] of Object.entries(places))
      expect(pressBoth(href, { base })).toEqual({
        scrolled,
        isPrevented: true,
        told: [{ type: "link", href }],
      });
  // A button written as a link, which the page answers itself.
  expect(pressBoth("#", { page: "answers" })).toMatchObject({ scrolled: [], isPrevented: true });
});

test("nothing in a page lets its links take it elsewhere", () => {
  const base = "https://elsewhere.example/";
  const names = ["getElementById", "getElementsByName", "addEventListener", "baseURI", "URL"];
  expect(pressBoth("#old", { base, names })).toMatchObject({
    scrolled: [["by", -40]],
    isPrevented: true,
  });
  expect(pressBoth("#old", { base, broken: true })).toMatchObject({
    scrolled: [],
    isPrevented: true,
    told: [{ type: "link", href: "#old" }],
  });
  // Nor one that the page keeps from the window.
  for (const href of ["#old", "/a"])
    expect(pressBridged(href, { base, page: "keeps" })).toMatchObject({
      isPrevented: true,
      told: [{ type: "link", href }],
    });
  expect(pressBridged("/a", { page: "keeps" }).isPrevented).toBe(true);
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
