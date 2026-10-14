import { expect, test } from "bun:test";
import { recordingEnvironment } from "../../test-environment.ts";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { WebView } from "./web-view.ts";

test("WebView retains sandboxed document state and typed in-document navigation", () => {
  const renderer = new RecordingRenderer();
  const calls: unknown[] = [];
  let loads = 0;
  const view = new WebView()
    .sandbox({ sameOrigin: true, forms: true })
    .document("<p>Preview</p>")
    .onLink((href) => calls.push(["link", href]))
    .onForm((method, fields, action) => calls.push([method, fields, action]))
    .onLoad(() => loads++);
  view.mount(renderer, "preview");

  expect(view.snapshot()).toMatchObject({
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

test("WebView routes same-origin frame messages through closed renderer commands and events", () => {
  const renderer = new RecordingRenderer();
  const calls: unknown[] = [];
  const view = new WebView().source("/player.html").onMessage((message) => calls.push(message));
  view.mount(renderer, "player");

  view.postMessage({ cmd: "load" });
  expect(renderer.commands).toEqual([
    {
      type: "web-view-post-message",
      id: view.id,
      message: { cmd: "load" },
      transfer: [],
    },
  ]);
  expect(view.snapshot().state.interactions).toMatchObject({ webViewMessage: true });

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
