import { afterEach, beforeEach, expect, test } from "bun:test";
import { openLink } from "../sdk/platform/link-opener.ts";
import { bindPortableLinkBase } from "../sdk/platform/portable-link-base.ts";
import { bindAppRuntime } from "../sdk/system/apps.ts";
import type { AppRuntime } from "../sdk/system/apps/internal/app-runtime.ts";
import { toExternalLink } from "../sdk/system/urls.ts";
import { installLinkOpener } from "./link-opener.ts";

const INVITE = "sync:join?s=1";
const WRAPPED = `#link=${encodeURIComponent(INVITE)}`;
let opened: string[] = [];
let releases: (() => void)[] = [];

beforeEach(() => {
  opened = [];
  const app = (schemes: string[]) => ({ label: "App", kind: "app", icon: "px-app", schemes });
  releases = [
    bindPortableLinkBase("https://previews.test/pr-7/"),
    bindAppRuntime({
      APPS: { browser: app(["http", "https"]), folders: app(["sync"]) },
      loadAppModule: (id: string) =>
        Promise.resolve({ openUrl: (url: URL) => void opened.push(`${id} ${url.href}`) }),
    } as unknown as AppRuntime),
    installLinkOpener(),
  ];
});
afterEach(() => {
  for (const release of releases.reverse()) release();
});

async function click(href: string): Promise<string[]> {
  opened = [];
  openLink(href);
  await new Promise((resolve) => setTimeout(resolve, 0));
  return opened;
}

test("a web address that is not Yore's opens as the page it is", async () => {
  for (const page of [
    "https://evil.test/",
    "https://previews.test/pr-8/",
    "https://previews.test/pr-7/x",
    "https://previews.test/pr-7/?a=1",
    "https://yore.computer.evil.test/",
    "https://yore.computer@evil.test/",
    "http://yore.computer/",
  ])
    expect(await click(page + WRAPPED)).toEqual([`browser ${page}${WRAPPED}`]);
  expect(await click(` https://evil.test/${WRAPPED}`)).toEqual([
    `browser https://evil.test/${WRAPPED}`,
  ]);
  expect(await click("https://a.test/page#part")).toEqual(["browser https://a.test/page#part"]);
});

test("a link Yore made reaches its app: made here, or on the production site", async () => {
  expect(await click(toExternalLink(INVITE))).toEqual([`folders ${INVITE}`]);
  expect(await click(`https://yore.computer/${WRAPPED}`)).toEqual([`folders ${INVITE}`]);
  expect(await click(`https://yore.computer${WRAPPED}`)).toEqual([`folders ${INVITE}`]);
  expect(await click(INVITE)).toEqual([`folders ${INVITE}`]);
});
