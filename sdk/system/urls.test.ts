// A web address with an app's address in it (`#link=…`) opens that app through
// the same door as the address itself, and says which site it names.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { bindPortableLinkBase } from "../platform/portable-link-base.ts";
import { bindAppRuntime, registerDynamicApp, type AppManifest } from "./apps.ts";
import type { AppFactoryContext } from "./apps/internal/app-registry-types.ts";
import { createAppRuntime } from "./apps/internal/app-runtime.ts";
import { setDialogWorkerTransport } from "./dialog/internal/transport.ts";
import { dispatchUrl, fromExternalLink, toExternalLink } from "./urls.ts";

const INNER = "link-probe:join?s=1&k=2";
const opened: string[] = [];
const asked: { message: string; defaultButton: unknown }[] = [];
let answer = false;
let releases: Array<() => void> = [];

/** The apps of a desktop with none installed: the tests add the one they open. */
const noApps = () =>
  createAppRuntime({
    catalog: {},
    events: { processesChanged() {}, servicesChanged() {}, onWindowClosed: () => () => {} },
    scheduling: {
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      scheduleFrame: () => () => {},
    },
    windows: { showHideMilliseconds: 0, close: () => Promise.resolve(true) },
    createFactoryContext: (scope) => ({ appId: scope.appId }) as AppFactoryContext,
    loadDevelopmentHost: () => Promise.reject(new Error("No development host")),
  });

beforeEach(() => {
  opened.length = 0;
  asked.length = 0;
  releases = [bindAppRuntime(noApps())];
  registerDynamicApp("link-probe", {
    label: "Probe",
    module: () =>
      Promise.resolve({
        create: () => ({ show() {}, openUrl: (url: URL) => void opened.push(url.href) }),
      }),
  } as unknown as AppManifest);
  releases.push(
    bindPortableLinkBase("https://desktop.test/yore/"),
    setDialogWorkerTransport({
      confirm: (message: string, opts: { defaultButton?: unknown }) => {
        asked.push({ message, defaultButton: opts.defaultButton });
        return Promise.resolve(answer);
      },
    } as Parameters<typeof setDialogWorkerTransport>[0]),
  );
});

afterEach(() => {
  for (const release of releases) release();
});

test("this desktop's links and Yore's go straight to the app, which asks itself", async () => {
  for (const link of [
    INNER,
    toExternalLink(INNER),
    `https://yore.computer/#link=${encodeURIComponent(INNER)}`,
  ])
    await dispatchUrl(link);
  expect(opened).toEqual([INNER, INNER, INNER]);
  expect(asked).toEqual([]);
});

test("a link that names another site opens no app until the user agrees, and Enter does not", async () => {
  const link = `https://news.example/today#link=${encodeURIComponent(INNER)}`;
  answer = false;
  expect(await dispatchUrl(link)).toBe(true);
  expect(opened).toEqual([]);
  expect(asked).toHaveLength(1);
  expect(asked[0]?.message).toContain("news.example");
  expect(asked[0]?.message).toContain("Probe");
  expect(asked[0]?.defaultButton).toBe("cancel");
  answer = true;
  await dispatchUrl(link);
  expect(opened).toEqual([INNER]);
  // A name before the site is not the site.
  await dispatchUrl(`https://yore.computer@news.example/#link=${encodeURIComponent(INNER)}`);
  expect(asked).toHaveLength(3);
  expect(asked[2]?.message).toContain("the website news.example,");
});

test("only a web address carries one, and never another web address", () => {
  expect(fromExternalLink(`notes#link=${INNER}`)).toBeNull();
  expect(fromExternalLink(`link-probe:x#link=${INNER}`)).toBeNull();
  expect(fromExternalLink("https://a.example/#link=https%3A%2F%2Fb.example%2F")).toBeNull();
  expect(fromExternalLink("https://a.example/#link=nobody%3Ax")).toBeNull();
  expect(fromExternalLink("https://a.example/#section")).toBeNull();
});
