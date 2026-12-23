// A web address from outside opens as the page it is, whatever it wraps.

import { afterEach, expect, test } from "bun:test";
import { bindPortableLinkBase } from "../platform/portable-link-base.ts";
import { bindAppRuntime, type AppManifest } from "./apps.ts";
import type { AppRuntime } from "./apps/internal/app-runtime.ts";
import { dispatchUrl, openWebUrl, toExternalLink } from "./urls.ts";

const releases: (() => void)[] = [];
afterEach(() => {
  for (const release of releases.splice(0)) release();
});

/** A desktop of two apps: a browser and one with a scheme of its own. */
function desktop(): string[] {
  const opened: string[] = [];
  const app = (schemes: string[]) =>
    ({ label: "App", kind: "app", icon: "px-app", schemes }) as unknown as AppManifest;
  releases.push(
    bindPortableLinkBase("https://desktop.test/"),
    bindAppRuntime({
      APPS: { browser: app(["http", "https"]), folders: app(["sync"]) },
      loadAppModule: (id: string) =>
        Promise.resolve({
          openUrl: (url: URL) => void opened.push(`${id} ${url.href}`),
        }),
    } as unknown as AppRuntime),
  );
  return opened;
}

test("a web address opens as the page it is, whatever it wraps", async () => {
  const opened = desktop();
  const wrapped = "https://elsewhere.test/#link=sync%3Ajoin%3Fs%3D1";
  expect(await openWebUrl(wrapped)).toBe(true);
  expect(await openWebUrl("HTTPS://desktop.test/#link=sync%3Ajoin")).toBe(true);
  expect(opened).toEqual([`browser ${wrapped}`, "browser https://desktop.test/#link=sync%3Ajoin"]);
});

test("the web opener refuses an app's own scheme", async () => {
  const opened = desktop();
  for (const url of ["sync:join?s=1", "browser:https://a.test", "javascript:0", "a.test", ""])
    expect(await openWebUrl(url)).toBe(false);
  expect(opened).toEqual([]);
});

test("an invite's web link still reaches its app", async () => {
  const opened = desktop();
  expect(await dispatchUrl(toExternalLink("sync:join?s=1"))).toBe(true);
  expect(opened).toEqual(["folders sync:join?s=1"]);
});
