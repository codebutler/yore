// A stack's web links open the page, never an address a stranger put in one.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { bindPortableLinkBase } from "../../sdk/platform/portable-link-base.ts";
import { required } from "../../sdk/std/testing/required.ts";
import { bindAppRuntime } from "../../sdk/system/apps.ts";
import type { AppRuntime } from "../../sdk/system/apps/internal/app-runtime.ts";
import { toExternalLink } from "../../sdk/system/urls.ts";
import { setWindowInstance } from "../../sdk/system/windows/state.ts";
import { executeLink } from "./link.ts";
import { createScriptSession, type ScriptVmFactory } from "./script.ts";
import { slideWindowInstanceKey, type SlideEntry, type SlideWin } from "./slide-window.ts";

const INVITE = "sync:join?s=1";
const FOREIGN = `https://evil.test/#link=${encodeURIComponent(INVITE)}`;
let opened: string[] = [];
let releases: (() => void)[] = [];

beforeEach(() => {
  opened = [];
  const app = (schemes: string[]) => ({ label: "App", kind: "app", icon: "px-app", schemes });
  releases = [
    bindPortableLinkBase("https://desktop.test/"),
    bindAppRuntime({
      APPS: { browser: app(["http", "https"]), folders: app(["sync"]) },
      loadAppModule: (id: string) =>
        Promise.resolve({ openUrl: (url: URL) => void opened.push(`${id} ${url.href}`) }),
    } as unknown as AppRuntime),
  ];
});
afterEach(() => {
  for (const release of releases.reverse()) release();
});

test("a button's web link opens the page, not the URL a stranger put in it", async () => {
  const win = {} as unknown as SlideWin;
  setWindowInstance(win, slideWindowInstanceKey, { stack: { cards: [{}] } } as SlideEntry);
  await executeLink(win, { kind: "url", url: FOREIGN });
  await executeLink(win, { kind: "url", url: toExternalLink(INVITE) });
  await executeLink(win, { kind: "url", url: INVITE });
  expect(opened).toEqual([`browser ${FOREIGN}`, `folders ${INVITE}`, `folders ${INVITE}`]);
});

test("a script's Slide.openUrl opens the page, not the URL a stranger put in it", async () => {
  const options: Parameters<ScriptVmFactory>[0][] = [];
  const session = createScriptSession({ go() {}, count: 1, current: () => 0 }, (given) => {
    options.push(given);
    return Promise.resolve({
      id: 1,
      interpret: () => Promise.resolve(0),
      dispose: () => Promise.resolve(),
    });
  });
  await session.run("ignored()");
  const openUrl = required(options[0]?.methods?.openUrl, "Slide's openUrl host method");
  await openUrl(` ${FOREIGN} `);
  await openUrl(toExternalLink(INVITE));
  expect(opened).toEqual([`browser ${FOREIGN}`, `folders ${INVITE}`]);
  await session.dispose();
});
