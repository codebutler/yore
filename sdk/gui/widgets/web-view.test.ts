import { expect, test } from "bun:test";
import { RecordingRenderer } from "../retained.ts";
import { RWebView } from "./web-view.ts";

test("WebView retains sandboxed document state and typed in-document navigation", () => {
  const renderer = new RecordingRenderer();
  const calls: unknown[] = [];
  const view = new RWebView()
    .sandbox("allow-same-origin allow-forms")
    .document("<p>Preview</p>")
    .onLink((href) => calls.push(["link", href]))
    .onForm((method, fields, action) => calls.push([method, fields, action]));
  view.mount(renderer, "preview");

  expect(view.snapshot()).toMatchObject({
    kind: "web-view",
    state: {
      content: {
        webSandbox: "allow-same-origin allow-forms",
        webDocument: "<p>Preview</p>",
      },
      interactions: { webViewNavigation: true },
    },
  });

  renderer.emit({
    type: "web-view-navigation",
    id: view.id,
    navigation: { type: "link", href: "/about.md" },
  });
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
});
