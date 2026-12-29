import { expect, test } from "bun:test";
import { recordingWindowEnvironment } from "../../sdk/gui/test-environment.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { buildAfterTalkView } from "./view.ts";

test("AfterTalk view mounts loading panel and transitions cleanly on clearLoading", () => {
  const { environment } = recordingWindowEnvironment();
  const win = new Window({ frame: { name: "AfterTalk", noTitlebar: true, noResize: true } });
  const mounted = environment.mount(win);

  const view = buildAfterTalkView(win, "AfterTalk", "Downloading AfterTalk…");
  mounted.flush();

  expect(view.root).toBe(win);
  view.setStatus("Starting Swift + Dear ImGui…");
  view.clearLoading();
  mounted.flush();

  view.setError("Network unavailable");
  mounted.flush();

  mounted.dispose();
});
