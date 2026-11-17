import { registerWebContentHost } from "../../web-content-host.ts";
import { fixturePromise } from "../../../std/testing/promise.ts";
import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { recordingEnvironment, testSessionHost } from "../../test-environment.ts";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { WebView } from "./web-view.ts";
import type { RenderCommand, RenderResult } from "../../../platform/renderer/types.ts";
import type {
  WebContentEvents,
  WebContentPage,
  WebContentSessionFactory,
} from "../engine-sessions.ts";
import { Canvas } from "./canvas.ts";
import { admitSkiaSnapshots } from "../../../platform/renderer/skia-capability-admission.ts";

/** A renderer that shows web pages itself, as the DOM's iframe does. */
class NativeWebRenderer extends RecordingRenderer {
  readonly nativeWebContent = true;
}

/** A renderer with no web content of its own (as Skia) that measures 320×200. */
class EngineWebRenderer extends RecordingRenderer {
  override command(tree: Parameters<RecordingRenderer["command"]>[0], command: RenderCommand) {
    if (command.type === "measure-layout")
      return {
        type: "rect",
        rect: { left: 0, top: 0, right: 320, bottom: 200, width: 320, height: 200 },
      } satisfies RenderResult;
    return super.command(tree, command);
  }
}

const settle = async () => {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
};

test("WebView retains sandboxed document state and typed in-document navigation", () => {
  const renderer = new NativeWebRenderer();
  const calls: unknown[] = [];
  let loads = 0;
  const view = new WebView()
    .sandbox({ sameOrigin: true, forms: true })
    .document("<p>Preview</p>")
    .onLink((href) => calls.push(["link", href]))
    .onForm((method, fields, action) => calls.push([method, fields, action]))
    .onLoad(() => loads++);
  widgetKernel(view).mount(renderer, "preview");

  expect(widgetKernel(view).snapshot()).toMatchObject({
    kind: "web-view",
    state: {
      content: {
        webSandbox: { sameOrigin: true, forms: true },
        webDocument: "<p>Preview</p>",
      },
      interactions: { webViewNavigation: true, webViewLoad: true },
    },
  });

  renderer.emit({
    type: "web-view-navigation",
    id: view.id,
    navigation: { type: "link", href: "/about.md" },
  });
  renderer.emit({ type: "web-view-load", id: view.id });
  renderer.emit({
    type: "web-view-navigation",
    id: view.id,
    navigation: {
      type: "form",
      verb: "POST",
      fields: { message: "hello" },
      action: "/guestbook.md",
    },
  });
  expect(calls).toEqual([
    ["link", "/about.md"],
    ["POST", { message: "hello" }, "/guestbook.md"],
  ]);
  expect(loads).toBe(1);
});

test("desktop chrome is a WebView request, not HTML authored by the caller", () => {
  const view = new WebView().document("<h1>Preview</h1>", { desktopChrome: true });
  expect(widgetKernel(view).snapshot().state.content).toMatchObject({
    webDocument: "<h1>Preview</h1>",
    webDesktopChrome: true,
  });
  view.document("<h1>Plain</h1>");
  expect(widgetKernel(view).snapshot().state.content).toMatchObject({
    webDocument: "<h1>Plain</h1>",
  });
  expect(widgetKernel(view).snapshot().state.content.webDesktopChrome).toBeUndefined();
  view.document("<h1>Preview again</h1>", { desktopChrome: true }).source("/plain.html");
  expect(widgetKernel(view).snapshot().state.content.webDesktopChrome).toBeUndefined();
});

test("WebView routes same-origin frame messages through closed renderer commands and events", () => {
  const renderer = new NativeWebRenderer();
  const calls: unknown[] = [];
  const view = new WebView().source("/player.html").onMessage((message) => calls.push(message));
  widgetKernel(view).mount(renderer, "player");

  view.postMessage({ cmd: "load" });
  expect(renderer.commands).toEqual([
    {
      type: "web-view-post-message",
      id: view.id,
      message: { cmd: "load" },
      transfer: [],
    },
  ]);
  expect(widgetKernel(view).snapshot().state.interactions).toMatchObject({ webViewMessage: true });

  renderer.emit({ type: "web-view-message", id: view.id, message: { type: "ready" } });
  expect(calls).toEqual([{ type: "ready" }]);
});

test("hosted leftover WebView.postMessage no-ops after dispose", () => {
  const { environment, renderer } = recordingEnvironment();
  const view = new WebView().source("/player.html");
  const mounted = environment.mount(view);
  mounted.dispose();
  expect(() => view.postMessage({ cmd: "load" })).not.toThrow();
  expect(renderer.commands).toEqual([]);
  environment.dispose();
});

test("without web content of its own, a WebView shows its page with the registered engine", async () => {
  const starts: { canvas: Canvas; page: WebContentPage }[] = [];
  const calls: unknown[] = [];
  let events: WebContentEvents | null = null;
  const readEvents = (): WebContentEvents | null => events;
  const webContent: WebContentSessionFactory = {
    label: "Test",
    start(canvas, page, reported) {
      return fixturePromise(() => {
        starts.push({ canvas, page });
        events = reported;
        return {
          show: (next) => void calls.push(["show", next]),
          postMessage: (message) => void calls.push(["post", message]),
          park: (parked) => void calls.push(["park", parked]),
          dispose: () => {
            calls.push(["dispose"]);
            return Promise.resolve();
          },
        };
      });
    },
  };
  {
    const renderer = new EngineWebRenderer();
    const seen: unknown[] = [];
    const view = new WebView()
      .sandbox({ sameOrigin: true, forms: true })
      .onLink((href) => seen.push(["link", href]))
      .onForm((verb, fields, action) => seen.push([verb, fields, action]))
      .onLoad(() => seen.push(["load"]))
      .onMessage((message) => seen.push(["message", message]));
    const host = recordingEnvironment(320, true, {
      host: { sessions: testSessionHost({ webContent }) },
    });
    widgetKernel(view).mount(renderer, "preview", host.environment);
    host.scheduler.flush();
    // Skia admits it: the page is drawn on a Canvas inside the view.
    expect(admitSkiaSnapshots([widgetKernel(view).snapshot()], "initial-snapshot").type).toBe(
      "admitted-for-current-checks",
    );
    await settle();
    expect(starts).toHaveLength(0); // nothing to show: no engine yet

    view.document("<p>One</p>");
    expect(starts).toHaveLength(1);
    expect(starts[0].page).toEqual({
      document: "<p>One</p>",
      sandbox: { sameOrigin: true, forms: true },
    });
    expect(starts[0].canvas).toBeInstanceOf(Canvas);
    await settle();

    view.document("<p>Two</p>");
    expect(calls).toEqual([
      ["show", { document: "<p>Two</p>", sandbox: { sameOrigin: true, forms: true } }],
    ]);
    view.document("<p>Preview</p>", { desktopChrome: true });
    expect(calls.at(-1)).toEqual([
      "show",
      {
        document: "<p>Preview</p>",
        sandbox: { sameOrigin: true, forms: true },
        desktopChrome: true,
      },
    ]);
    view.source(null);
    expect(calls.at(-1)).toEqual([
      "show",
      { document: "", sandbox: { sameOrigin: true, forms: true } },
    ]);
    view.postMessage({ cmd: "go" });
    expect(calls.at(-1)).toEqual(["post", { cmd: "go" }]);
    expect(renderer.commands.some((command) => command.type === "web-view-post-message")).toBe(
      false,
    );

    requiredFixtureValue(
      readEvents(),
      "without web content of its own, a WebView shows its page with the registered engine requires events",
    ).loaded();
    requiredFixtureValue(
      readEvents(),
      "without web content of its own, a WebView shows its page with the registered engine requires events",
    ).link("/about.md");
    requiredFixtureValue(
      readEvents(),
      "without web content of its own, a WebView shows its page with the registered engine requires events",
    ).form("POST", { a: "1" }, "/send");
    requiredFixtureValue(
      readEvents(),
      "without web content of its own, a WebView shows its page with the registered engine requires events",
    ).message({ ok: true });
    requiredFixtureValue(
      readEvents(),
      "without web content of its own, a WebView shows its page with the registered engine requires events",
    ).message(new ArrayBuffer(2)); // binary is not reported to onMessage
    expect(seen).toEqual([
      ["load"],
      ["link", "/about.md"],
      ["POST", { a: "1" }, "/send"],
      ["message", { ok: true }],
    ]);

    view.dispose();
    await settle();
    expect(calls.at(-1)).toEqual(["dispose"]);
  }
});

test("a renderer with web content of its own never starts the engine", async () => {
  let started = 0;
  const webContent: WebContentSessionFactory = {
    label: "Test",
    start() {
      return fixturePromise(() => {
        started++;
        throw new Error("unexpected");
      });
    },
  };
  const host = recordingEnvironment(320, true, {
    host: { sessions: testSessionHost({ webContent }) },
  });
  const view = new WebView().document("<p>Native</p>");
  widgetKernel(view).mount(new NativeWebRenderer(), "native", host.environment);
  await settle();
  expect(started).toBe(0);
});

test("where its host offers no web engine, the view says so instead of drawing nothing", async () => {
  const view = new WebView().document("<p>Nowhere</p>");
  const host = recordingEnvironment(320, true, { host: { sessions: testSessionHost() } });
  widgetKernel(view).mount(new EngineWebRenderer(), "none", host.environment);
  host.scheduler.flush();
  const error = console.error;
  console.error = () => {};
  try {
    await settle();
  } finally {
    console.error = error;
  }
  expect(JSON.stringify(widgetKernel(view).snapshot())).toContain(
    "This desktop has no web engine.",
  );
});

test("a view mounted with no UI environment never starts the engine, and says so", async () => {
  const view = new WebView().document("<p>Headless</p>");
  widgetKernel(view).mount(new EngineWebRenderer(), "recording");
  await settle();
  expect(JSON.stringify(widgetKernel(view).snapshot())).toContain(
    "This view needs a desktop to show a page.",
  );
});

test("a view with no session host says so too", async () => {
  const view = new WebView().document("<p>Sandboxed</p>");
  const host = recordingEnvironment();
  widgetKernel(view).mount(new EngineWebRenderer(), "sandbox", host.environment);
  host.scheduler.flush();
  const error = console.error;
  console.error = () => {};
  try {
    await settle();
  } finally {
    console.error = error;
  }
  expect(JSON.stringify(widgetKernel(view).snapshot())).toContain(
    "This desktop has no web engine.",
  );
});

test("replacing a host's factory affects new views while existing sessions retain their lifecycle", async () => {
  const calls: string[] = [];
  const factory = (label: string): WebContentSessionFactory => ({
    label,
    start(_canvas, _page, _events, signal) {
      calls.push(`${label}:start`);
      signal.addEventListener("abort", () => calls.push(`${label}:abort`));
      return fixturePromise(() => ({
        show: () => void calls.push(`${label}:show`),
        postMessage: () => {},
        park: () => {},
        dispose: () => {
          calls.push(`${label}:dispose`);
          return Promise.resolve();
        },
      }));
    },
  });
  const sessions = testSessionHost({ webContent: factory("Original") });
  const host = recordingEnvironment(320, true, { host: { sessions } });
  const original = new WebView().document("<p>Original</p>");
  widgetKernel(original).mount(new EngineWebRenderer(), "original", host.environment);
  host.scheduler.flush();
  await settle();
  registerWebContentHost(sessions, () => factory("Replacement"));
  original.document("<p>Still original</p>");
  const replacement = new WebView().document("<p>Replacement</p>");
  widgetKernel(replacement).mount(new EngineWebRenderer(), "replacement", host.environment);
  host.scheduler.flush();
  await settle();
  expect(calls).toEqual(["Original:start", "Original:show", "Replacement:start"]);
  original.dispose();
  replacement.dispose();
  await settle();
  expect(calls).toEqual([
    "Original:start",
    "Original:show",
    "Replacement:start",
    "Original:abort",
    "Original:dispose",
    "Replacement:abort",
    "Replacement:dispose",
  ]);
  host.environment.dispose();
});

test("disposing a view while its web factory starts disposes the late session", async () => {
  let complete: (() => void) | null = null;
  const readCompletion = () => complete;
  let disposed = 0;
  let signal: AbortSignal | null = null;
  const readSignal = () => signal;
  const webContent: WebContentSessionFactory = {
    label: "Pending",
    start(_canvas, _page, _events, starting) {
      signal = starting;
      return new Promise((resolve) => {
        complete = () => {
          resolve({
            show: () => {},
            postMessage: () => {},
            park: () => {},
            dispose: () => {
              disposed++;
              return Promise.resolve();
            },
          });
        };
      });
    },
  };
  const host = recordingEnvironment(320, true, {
    host: { sessions: testSessionHost({ webContent }) },
  });
  const view = new WebView().document("<p>Pending</p>");
  widgetKernel(view).mount(new EngineWebRenderer(), "pending", host.environment);
  host.scheduler.flush();
  view.dispose();
  expect(readSignal()?.aborted).toBe(true);
  requiredFixtureValue(readCompletion(), "the web factory must have started")();
  await settle();
  expect(disposed).toBe(1);
  host.environment.dispose();
});
