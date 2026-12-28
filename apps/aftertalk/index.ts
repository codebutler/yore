// AfterTalk — Real Swift + Dear ImGui AppleTalk & AFP client/server suite
// running off-thread via `EngineSurface("aftertalk")` (`sdk/lib/aftertalk.ts`).

import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { createAfterTalkDriver, type AfterTalkDriver } from "./engine.ts";
import { buildAfterTalkView, type AfterTalkView } from "./view.ts";

export function create(context: AppFactoryContext) {
  let view: AfterTalkView | null = null;
  let driver: AfterTalkDriver | null = null;

  const app = toolkitApp<AfterTalkView>(
    context,
    {
      app: "aftertalk",
      title: "AfterTalk",
      label: "AfterTalk",
      singleton: true,
      minimized: true,
      width: 960,
      height: 640,
      minWidth: 640,
      minHeight: 440,
    },
    (window) => {
      view = buildAfterTalkView(window);
      driver = createAfterTalkDriver(view.screenHost, {
        onStatus: (text) => {
          if (text) view?.statusText.set(text);
        },
        onReady: () => {
          view?.state.set("ready");
        },
        onError: (message) => {
          view?.state.set("error");
          view?.statusText.set("AfterTalk failed to start: " + message.replace(/^Error:\s*/, ""));
        },
        onBusy: () => {
          view?.state.set("ready");
        },
      });
      return view;
    },
    {
      onShow: () => {
        boot();
      },
      onQuit: () => {
        teardown();
      },
    },
  );

  function boot(): void {
    if (!view || !driver) return;
    if (view.state.get() === "ready") return;
    view.state.set("idle");
    view.statusText.set("Loading AfterTalk…");
    driver.boot();
  }

  function teardown(): void {
    driver?.teardown();
    driver = null;
    view = null;
  }

  return {
    ...app,
    onQuit() {
      teardown();
      return app.onQuit();
    },
  };
}
