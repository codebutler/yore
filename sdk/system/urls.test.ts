// A web address with an app's address in it (`#link=…`) opens that app through
// the same door as the address itself, and says which site it names.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { bindPortableLinkBase } from "../platform/portable-link-base.ts";
import {
  bindAppRuntime,
  registerDynamicApp,
  unregisterDynamicApp,
  type AppManifest,
} from "./apps.ts";
import { createAppRuntime } from "./apps/internal/app-runtime.ts";
import { setDialogWorkerTransport } from "./dialog/internal/transport.ts";
import { setScreensaverWorkerTransport } from "./screensaver/internal/policy.ts";
import { dispatchUrl, fromExternalLink, toExternalLink } from "./urls.ts";

const INNER = "link-probe:join?s=1&k=2";
const opened: string[] = [];
const asked: { message: string; defaultButton: unknown }[] = [];
let answer = false;
let releases: Array<() => void> = [];
const previewed: string[] = [];
let started = 0;

/** The part of an app runtime that a link reaches. */
const runtime = () =>
  createAppRuntime({
    catalog: {},
    events: { processesChanged() {}, servicesChanged() {}, onWindowClosed: () => () => {} },
    scheduling: {
      setTimeout: (callback, ms) => setTimeout(callback, ms),
      clearTimeout: (timer) => {
        clearTimeout(timer);
      },
      setInterval: (callback, ms) => setInterval(callback, ms),
      clearInterval: (timer) => {
        clearInterval(timer);
      },
      scheduleFrame: () => () => {},
    },
    windows: { showHideMilliseconds: 0, close: () => Promise.resolve(true) },
    createFactoryContext: () => ({}) as never,
    loadDevelopmentHost: () => Promise.reject(new Error("unused")),
  });

/** A wallpaper or saver that counts its starts. */
const visual = (label: string, kind: string) =>
  ({
    label,
    kind,
    module: () =>
      Promise.resolve({
        create: () => ({ start: () => void started++, stop() {}, isActive: () => false }),
      }),
  }) as unknown as AppManifest;

beforeEach(() => {
  opened.length = 0;
  asked.length = 0;
  previewed.length = 0;
  started = 0;
  const unbind = bindAppRuntime(runtime());
  registerDynamicApp("saver-probe", visual("Rain", "saver"));
  registerDynamicApp("wallpaper-probe", visual("Fields", "wallpaper"));
  registerDynamicApp("link-probe", {
    label: "Probe",
    module: () =>
      Promise.resolve({
        create: () => ({ show() {}, openUrl: (url: URL) => void opened.push(url.href) }),
      }),
  } as unknown as AppManifest);
  releases = [
    unbind,
    setScreensaverWorkerTransport({
      previewSaver: (id: string) => previewed.push(id) > 0,
    } as unknown as Parameters<typeof setScreensaverWorkerTransport>[0]),
    bindPortableLinkBase("https://desktop.test/yore/"),
    setDialogWorkerTransport({
      confirm: (message: string, opts: { defaultButton?: unknown }) => {
        asked.push({ message, defaultButton: opts.defaultButton });
        return Promise.resolve(answer);
      },
    } as Parameters<typeof setDialogWorkerTransport>[0]),
  ];
});

afterEach(() => {
  for (const id of ["link-probe", "saver-probe", "wallpaper-probe"]) unregisterDynamicApp(id);
  for (const release of releases.reverse()) release();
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

test("the address of a saver or a wallpaper asks, and a saver plays as its preview does", async () => {
  answer = false;
  expect(await dispatchUrl("saver-probe:x")).toBe(true);
  expect(await dispatchUrl("wallpaper-probe:x")).toBe(true);
  expect(asked.map(({ defaultButton }) => defaultButton)).toEqual(["cancel", "cancel"]);
  expect(asked[0]?.message).toContain("Rain");
  expect(asked[1]?.message).toContain("Fields");
  expect([previewed, started]).toEqual([[], 0]);
  answer = true;
  await dispatchUrl("saver-probe:x");
  expect([previewed, started]).toEqual([["saver-probe"], 0]);
  await dispatchUrl("wallpaper-probe:x");
  expect([previewed, started]).toEqual([["saver-probe"], 1]);
});
