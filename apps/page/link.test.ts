import { expect, test } from "bun:test";
import { Window } from "../../sdk/gui/toolkit.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { bindPortableLinkBase } from "../../sdk/platform/portable-link-base.ts";
import { bindAppRuntime } from "../../sdk/system/apps.ts";
import type { AppRuntime } from "../../sdk/system/apps/internal/app-runtime.ts";
import { toExternalLink } from "../../sdk/system/urls.ts";
import { createPageDriver, type PageEntry } from "./driver.ts";
import { buildPageView } from "./view.ts";

const INVITE = "sync:join?s=1";
const FOREIGN = `https://evil.test/#link=${encodeURIComponent(INVITE)}`;

test("a document's web link opens the page, not the URL a stranger put in it", async () => {
  const opened: string[] = [];
  const app = (schemes: string[]) => ({ label: "App", kind: "app", icon: "px-app", schemes });
  const releases = [
    bindPortableLinkBase("https://desktop.test/"),
    bindAppRuntime({
      APPS: { browser: app(["http", "https"]), folders: app(["sync"]) },
      loadAppModule: (id: string) =>
        Promise.resolve({ openUrl: (url: URL) => void opened.push(`${id} ${url.href}`) }),
    } as unknown as AppRuntime),
  ];
  const host = recordingEnvironment(800);
  const win = new Window({ frame: { name: "page-link" } });
  const none = () => {};
  const view = buildPageView(win, {
    onCmd: none,
    onBlockStyle: none,
    onFontFamily: none,
    onFontSize: none,
    onLink: none,
    onFancyText: none,
    onClipart: none,
    onFind: none,
    onReplace: none,
    onPrint: none,
    onShare: none,
    canShare: true,
    onColor: none,
    onColorOpen: none,
    onShareStatusClick: none,
  });
  host.environment.mount(win);
  try {
    const driver = createPageDriver({
      win,
      view: view.handle,
      driver: null,
      // (A page with no file yet: a link needs none.)
      id: null,
      path: "/Home/Documents/Page/x.page",
      surface: null,
      history: null,
      saveTimer: null,
      writable: true,
      isPeer: false,
      shareMod: null,
      shareInfo: null,
      unfollow: null,
    } as unknown as PageEntry);
    // The load that follows needs a real renderer; a link does not.
    driver.ready.catch(none);
    for (const href of [FOREIGN, toExternalLink(INVITE), INVITE]) {
      const id = view.handle.editor.id;
      expect(host.renderer.emit({ type: "rich-text-link", id, href })).toEqual({ type: "consume" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(opened).toEqual([`browser ${FOREIGN}`, `folders ${INVITE}`, `folders ${INVITE}`]);
    driver.cancelPendingUi();
  } finally {
    view.dispose();
    host.environment.dispose();
    for (const release of releases.reverse()) release();
  }
});
