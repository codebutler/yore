import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import type {
  EngineSessionEvents,
  EngineSessionFactory,
} from "../../sdk/gui/internal/engine-sessions.ts";
import type { RenderCommand, RenderResult } from "../../sdk/platform/renderer/types.ts";
import { createSurfTab } from "./tab-view.ts";

/** A UI environment to mount in, whose host offers the stand-in Gecko: an
 *  engine session starts only for a surface whose host has the engine. */
let gecko: EngineSessionFactory | null = null;
const hosted = () =>
  recordingEnvironment(320, true, {
    host: {
      sessions: {
        engine: (kind) => (kind === "gecko" ? gecko : null),
        webContent: () => null,
        pdf: () => null,
      },
    },
  }).environment;

/** A renderer that answers layout measurements (the engine's canvas reads one). */
class MeasuringRenderer extends RecordingRenderer {
  override command(tree: Parameters<RecordingRenderer["command"]>[0], command: RenderCommand) {
    if (command.type === "measure-layout")
      return {
        type: "rect",
        rect: { left: 0, top: 0, right: 640, bottom: 480, width: 640, height: 480 },
      } satisfies RenderResult;
    return super.command(tree, command);
  }
}

/** A stand-in Gecko session: every address the surface hands it (the start's
 *  and later loads), and its navigation and parking. */
let engine: {
  loads: { url: string; opened?: number }[];
  calls: unknown[];
  events: EngineSessionEvents | null;
};
beforeEach(() => {
  engine = { loads: [], calls: [], events: null };
  gecko = {
    label: "Gecko",
    start: (_canvas, load, events) => {
      return fixturePromise(() => {
        engine.loads.push({
          url: load.url,
          ...(load.opened === undefined ? {} : { opened: load.opened }),
        });
        engine.events = events;
        return {
          dispose: async () => {},
          load: (next) => void engine.loads.push({ url: next.url }),
          back: () => void engine.calls.push("back"),
          forward: () => void engine.calls.push("forward"),
          park: (parked) => void engine.calls.push(parked ? "park" : "unpark"),
          ownsStatus: true,
        };
      });
    },
  };
});
afterEach(() => {
  gecko = null;
});

const loads = () => engine.loads;
const settle = async () => {
  for (let i = 0; i < 4; i += 1) await Promise.resolve();
};

function tab() {
  const opened: string[] = [];
  const view = createSurfTab({
    name: "t",
    openTab: (url) => opened.push(url),
    openPage: (url, page) => opened.push(`${url} #${String(page)}`),
    close: () => opened.push("closed"),
    frames: () => Promise.resolve(),
  });
  const renderer = new MeasuringRenderer();
  return { view, renderer, opened };
}

test("a page opened while its tab is hidden loads when the tab is first shown", async () => {
  const { view, renderer } = tab();
  view.pane.mount(renderer, "root", hosted());
  await view.navigate("http://example.test/");
  expect(loads()).toHaveLength(0);
  expect(view.loading.get()).toBe(true);
  view.setShown(true);
  await Promise.resolve();
  await Promise.resolve();
  expect(loads()).toHaveLength(1);
});

test("a shown tab whose pane is not mounted yet holds its load", async () => {
  const { view } = tab();
  view.setShown(true);
  await view.navigate("http://example.test/");
  expect(loads()).toHaveLength(0);
});

test("a shown, mounted tab loads straight away; hiding parks the engine", async () => {
  const { view, renderer } = tab();
  view.pane.mount(renderer, "root", hosted());
  view.setShown(true);
  await view.navigate("http://example.test/");
  expect(loads()).toHaveLength(1);
  await settle();
  expect(engine.calls).toEqual([]);
  view.setShown(false);
  expect(engine.calls).toEqual(["park"]);
  view.setShown(true);
  expect(engine.calls).toEqual(["park", "unpark"]);
});

test("a blank tab reads New Tab, and its title follows the page", async () => {
  const { view } = tab();
  expect(view.title.get()).toBe("New Tab");
  expect(view.icon.get()).toBe("globe");
  await view.navigate("gopher://old.test/");
  expect(view.title.get()).toBe("Unsupported address");
});

test("disposing the pane disposes the tab", () => {
  const { view, renderer } = tab();
  view.pane.mount(renderer, "root", hosted());
  view.pane.dispose();
  view.setShown(true);
  expect(view.pane.lifecycle).toBe("disposed");
});

test("a bare web domain loads as HTTPS", async () => {
  const { view, renderer } = tab();
  view.pane.mount(renderer, "root", hosted());
  view.setShown(true);
  await view.navigate("google.com");
  expect(view.currentUrl()).toBe("https://google.com");
  expect(loads()[0]).toEqual({ url: "https://google.com" });
  view.dispose();
});

test("history lists a tab's pages and selecting an entry uses engine session navigation", async () => {
  const { view, renderer } = tab();
  view.pane.mount(renderer, "root", hosted());
  view.setShown(true);
  for (const path of ["one", "two", "three"]) {
    await view.navigate(`https://example.test/${path}`);
    await settle();
  }
  expect(view.history.get()).toEqual({
    entries: ["one", "two", "three"].map((path) => ({ url: `https://example.test/${path}` })),
    currentIndex: 2,
  });
  await view.goToHistory(0);
  expect(view.history.get().currentIndex).toBe(0);
  expect(view.currentUrl()).toBe("https://example.test/one");
  expect(engine.calls.filter((call) => call === "back")).toHaveLength(2);
  await view.goToHistory(2);
  expect(view.history.get().currentIndex).toBe(2);
  expect(engine.calls.filter((call) => call === "forward")).toHaveLength(2);
  view.dispose();
});

test("Gecko location updates preserve the peer key separately from the friendly address", async () => {
  const { view, renderer } = tab();
  view.pane.mount(renderer, "root", hosted());
  view.setShown(true);
  await view.navigate("https://example.test/");
  await settle();
  const events = requiredFixtureValue(
    engine.events,
    "Gecko location updates preserve the peer key separately from the friendly address requires engine.events",
  );
  const pubkey = "0123456789abcdef".repeat(4);
  for (const [change, path] of [
    ["seed", "/"],
    ["redirect", "/docs?q=yore#top"],
    ["navigate", "/next"],
  ] as const) {
    events.location(
      { kind: "yore", url: `yore://alice${path}`, hostname: "alice", pubkey, path },
      change,
    );
    expect(view.address.get()).toBe(`yore://alice${path}`);
    expect(view.editAddress()).toBe(`yore://${pubkey}${path}`);
    expect(view.currentUrl()).toBe(`yore://${pubkey}${path}`);
  }
  events.location({ kind: "http", url: "https://example.test/away" }, "redirect");
  expect(view.address.get()).toBe("https://example.test/away");
  expect(view.editAddress()).toBe("https://example.test/away");
  view.dispose();
});

test("a view-source address shows the given source; Back returns to the page without a load", async () => {
  const { view, renderer } = tab();
  view.pane.mount(renderer, "root", hosted());
  view.setShown(true);
  await view.navigate("https://example.test/");
  await settle();
  requiredFixtureValue(
    engine.events,
    "a view-source address shows the given source; Back returns to the page without a load requires engine.events",
  ).title("Example");
  expect(view.hasPage.get()).toBe(true);
  expect(view.viewSourceAddress()).toBe("view-source:https://example.test/");

  await view.navigate("view-source:https://example.test/", { source: "<p>Hi &amp; bye</p>" });
  expect(view.hasPage.get()).toBe(false);
  expect(view.icon.get()).toBe("code");
  expect(view.title.get()).toBe("Source of https://example.test/");
  expect(view.address.get()).toBe("view-source:https://example.test/");
  expect(view.viewSourceAddress()).toBeNull();
  expect(view.canBack.get()).toBe(true);
  // The engine stays on the page, parked under the source.
  expect(engine.calls).toEqual(["park"]);

  await view.goBack();
  expect(view.hasPage.get()).toBe(true);
  expect(view.currentUrl()).toBe("https://example.test/");
  // The page's title comes back with it (the engine does not repeat it).
  expect(view.title.get()).toBe("Example");
  expect(loads()).toHaveLength(1);
  expect(engine.calls).toEqual(["park", "unpark"]);

  // Forward shows the same text again, fetching nothing.
  await view.goForward();
  expect(view.icon.get()).toBe("code");
  expect(view.currentUrl()).toBe("view-source:https://example.test/");
  view.dispose();
});

test("a typed view-source address fetches the source itself, and a refusal is a status screen", async () => {
  const realFetch = globalThis.fetch;
  const asked: string[] = [];
  globalThis.fetch = ((input: RequestInfo | URL) => {
    return fixturePromise(() => {
      const address = input instanceof Request ? input.url : String(input);
      asked.push(address);
      if (address.includes("closed")) throw new TypeError("Failed to fetch");
      return new Response("<h1>Raw</h1>");
    });
  }) as typeof fetch;
  try {
    const { view } = tab();
    await view.navigate("view-source:open.test/page.json");
    expect(asked).toEqual(["https://open.test/page.json"]);
    expect(view.title.get()).toBe("Source of https://open.test/page.json");
    expect(view.icon.get()).toBe("code");

    await view.navigate("view-source:https://closed.test/");
    expect(view.title.get()).toBe("Source unavailable");
    expect(view.icon.get()).toBe("globe");
    view.dispose();
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("Back from a source that could not be fetched steps to the page, not a page under its address", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (() => {
    return fixturePromise(() => {
      throw new TypeError("Failed to fetch");
    });
  }) as typeof fetch;
  try {
    const { view, renderer } = tab();
    view.pane.mount(renderer, "root", hosted());
    view.setShown(true);
    await view.navigate("https://closed.test/");
    await settle();
    // The stand-in engine cannot answer, so the tab asks the desktop, which is refused.
    await view.navigate("view-source:closed.test");
    expect(view.title.get()).toBe("Source unavailable");
    expect(view.currentUrl()).toBe("view-source:https://closed.test");
    expect(view.canBack.get()).toBe(true);
    await view.goBack();
    expect(view.currentUrl()).toBe("https://closed.test/");
    expect(view.address.get()).toBe("https://closed.test/");
    expect(view.hasPage.get()).toBe(true);
    expect(loads()).toHaveLength(1);
    view.dispose();
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("a page cannot open a view-source tab", async () => {
  const { view, renderer, opened } = tab();
  view.pane.mount(renderer, "root", hosted());
  view.setShown(true);
  await view.navigate("https://example.test/");
  await settle();
  requiredFixtureValue(
    engine.events,
    "a page cannot open a view-source tab requires engine.events",
  ).newWindow("view-source:file:///Home/Documents/secret.txt");
  requiredFixtureValue(
    engine.events,
    "a page cannot open a view-source tab requires engine.events",
  ).newWindow("https://example.test/next");
  await settle();
  expect(opened).toEqual(["https://example.test/next"]);
  view.dispose();
});

for (const fails of [false, true]) {
  test(`a page's new-tab callback retains opaque completion through disposal (${fails ? "reject" : "resolve"})`, async () => {
    const environment = hosted();
    const { promise: completion, resolve, reject } = Promise.withResolvers<{ tab: string }>();
    const admitted: Promise<unknown>[] = [];
    const own = environment.retirement.own.bind(environment.retirement);
    environment.retirement.own = (work) => {
      admitted.push(work);
      own(work);
    };
    const receivers: unknown[] = [];
    const opened: string[] = [];
    const options = {
      name: "new-window-completion",
      frames: () => Promise.resolve(),
      openTab(this: unknown, url: string) {
        receivers.push(this);
        opened.push(url);
        view.dispose();
        return completion;
      },
    };
    const view = createSurfTab(options);
    view.pane.mount(new MeasuringRenderer(), "root", environment);
    view.setShown(true);
    await view.navigate("https://example.test/");
    await settle();
    admitted.length = 0;
    requiredFixtureValue(engine.events, "The stand-in engine started").newWindow(
      "https://example.test/next",
    );
    expect(opened).toEqual(["https://example.test/next"]);
    expect(receivers).toEqual([options]);
    expect(view.pane.lifecycle).toBe("disposed");
    const adopted = requiredFixtureValue(
      admitted.at(0),
      "Surf admits the callback's adopting receipt",
    );
    let finished = false;
    const settled = environment.retirement.settled().then(
      () => {
        finished = true;
      },
      (error: unknown) => {
        finished = true;
        return error;
      },
    );
    await Promise.resolve();
    expect(finished).toBe(false);
    const result = { tab: "new-tab" };
    const failure = new Error("new tab failed");
    try {
      if (fails) {
        reject(failure);
        expect(await settled).toBe(failure);
      } else {
        resolve(result);
        expect(await adopted).toBe(result);
        await settled;
      }
    } finally {
      view.dispose();
      environment.dispose();
    }
  });
}

async function sourceTab(evaluate: () => Promise<string>) {
  gecko = {
    label: "Gecko source stand-in",
    start: () => Promise.resolve({ dispose: () => Promise.resolve(), evaluate }),
  };
  const view = createSurfTab({
    name: "source-response",
    openTab() {},
    frames: () => Promise.resolve(),
  });
  const environment = hosted();
  view.pane.mount(new MeasuringRenderer(), "root", environment);
  view.setShown(true);
  await view.navigate("https://example.test/");
  await settle();
  return { view, environment };
}

test("page source consumes text and remote errors while leaving unused fields opaque", async () => {
  let answer = JSON.stringify({ text: "<p>source</p>", status: "unused" });
  const { view, environment } = await sourceTab(() => Promise.resolve(answer));
  try {
    expect(await view.pageSource()).toBe("<p>source</p>");
    answer = JSON.stringify({ error: "page fetch failed" });
    expect(view.pageSource()).rejects.toThrow("page fetch failed");
    await Promise.resolve();
    answer = JSON.stringify({ text: 23 });
    expect(view.pageSource()).rejects.toThrow("The page did not answer");
    await Promise.resolve();
  } finally {
    view.dispose();
    environment.dispose();
  }
});

test("page source rejects malformed payloads without replacing engine failure identity", async () => {
  let answer = "null";
  const failure = new Error("native evaluation failed");
  let fail = false;
  const { view, environment } = await sourceTab(() =>
    fail ? Promise.reject(failure) : Promise.resolve(answer),
  );
  try {
    expect(view.pageSource()).rejects.toBeInstanceOf(TypeError);
    await Promise.resolve();
    answer = JSON.stringify({ error: { message: "not protocol text" } });
    expect(view.pageSource()).rejects.toBeInstanceOf(TypeError);
    await Promise.resolve();
    answer = "{";
    expect(view.pageSource()).rejects.toBeInstanceOf(SyntaxError);
    await Promise.resolve();
    fail = true;
    expect(view.pageSource()).rejects.toBe(failure);
    await Promise.resolve();
  } finally {
    view.dispose();
    environment.dispose();
  }
});

test("a page that opens another hands it over, and may close itself", async () => {
  const { view, renderer, opened } = tab();
  view.pane.mount(renderer, "root", hosted());
  view.setShown(true);
  await view.navigate("http://example.test/");
  await settle();
  engine.events?.newWindow("http://example.test/sign-in", 9);
  engine.events?.newWindow("http://example.test/other");
  engine.events?.closed?.();
  expect(opened).toEqual(["http://example.test/sign-in #9", "http://example.test/other", "closed"]);
});

test("a tab made for an opened page takes that page, not another at its address", async () => {
  const { view, renderer } = tab();
  view.pane.mount(renderer, "root", hosted());
  view.setShown(true);
  await view.showOpened("", 9);
  await settle();
  expect(engine.loads).toEqual([{ url: "about:blank", opened: 9 }]);
});

test("an opened page shows no address before the engine says where it is", async () => {
  const { view, renderer } = tab();
  view.pane.mount(renderer, "root", hosted());
  view.setShown(true);
  await view.showOpened("https://bank.test/", 9);
  await settle();
  expect(view.address.get()).toBe("about:blank");
  engine.events?.location({ kind: "http", url: "https://bank.test/" }, "seed");
  expect(view.address.get()).toBe("https://bank.test/");
});

test("a page that is at no site's address shows that, not the address before", async () => {
  const { view, renderer } = tab();
  view.pane.mount(renderer, "root", hosted());
  view.setShown(true);
  await view.navigate("https://bank.test/");
  await settle();
  engine.events?.location({ kind: "other", url: "blob:https://evil.test/1" }, "navigate");
  expect(view.address.get()).toBe("blob:https://evil.test/1");
  engine.events?.location({ kind: "other", url: "about:blank" }, "redirect");
  expect(view.address.get()).toBe("about:blank");
});
