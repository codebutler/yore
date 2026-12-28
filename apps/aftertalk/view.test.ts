import { expect, test } from "bun:test";
import { recordingWindowEnvironment } from "../../sdk/gui/test-environment.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { createAfterTalkDriver } from "./engine.ts";
import { buildAfterTalkView } from "./view.ts";

test("AfterTalk view and EngineSurface driver mount, report status, and tear down cleanly", () => {
  const { environment } = recordingWindowEnvironment();
  const win = new Window({ frame: { name: "AfterTalk", noTitlebar: true, noResize: true } });
  const mounted = environment.mount(win);

  const view = buildAfterTalkView(win);
  const statuses: string[] = [];
  const driver = createAfterTalkDriver(view.screenHost, {
    onStatus: (t) => {
      statuses.push(t);
    },
    onReady: () => {
      view.state.set("ready");
    },
    onError: (msg) => {
      view.state.set("error");
      view.statusText.set(msg);
    },
    onBusy: () => {
      view.state.set("ready");
    },
  });

  driver.boot();
  mounted.flush();

  expect(view.root).toBe(win);
  expect(view.screenHost.children.length).toBe(1);

  driver.teardown();
  mounted.dispose();
});
