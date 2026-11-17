import { fixturePromise } from "../std/testing/promise.ts";
import { expect, test } from "bun:test";
import { bindWebDocumentHost, webDocumentHost, type WebDocumentHost } from "./web-document-host.ts";

test("a web document host has one owner and its release cannot clear a later owner", () => {
  const first: WebDocumentHost = {
    prepare: (html) => html,
    rewriteLinks: (html) => html,
    serveAsset: () => fixturePromise(() => ({ status: 404, body: "Not Found" })),
  };
  const second: WebDocumentHost = {
    prepare: (html) => html,
    rewriteLinks: (html) => html,
    serveAsset: () => fixturePromise(() => ({ status: 503, body: "Unavailable" })),
  };
  expect(() => webDocumentHost()).toThrow("not bound");
  const releaseFirst = bindWebDocumentHost(first);
  try {
    expect(webDocumentHost()).toBe(first);
    expect(() => bindWebDocumentHost(second)).toThrow("already bound");
  } finally {
    releaseFirst();
  }
  const releaseSecond = bindWebDocumentHost(second);
  try {
    releaseFirst();
    expect(webDocumentHost()).toBe(second);
  } finally {
    releaseSecond();
  }
  expect(() => webDocumentHost()).toThrow("not bound");
});
