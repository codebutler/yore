import { expect, test } from "bun:test";
import { Box } from "../../../sdk/gui/toolkit.ts";
import { createAmpDriver } from "./amp-window.ts";
import { createAmpStore } from "./store.ts";

test("now-playing marquee clips overflowing track text to its host", () => {
  const driver = createAmpDriver(createAmpStore(), {
    onSeek() {},
    onPlayTrack() {},
    onReorder() {},
    onBackendMenu() {},
    onMuteToggle() {},
  });
  const host = new Box();

  driver.attachNowPlaying(host);

  expect(host.state.layout).toMatchObject({
    overflowX: "hidden",
    overflowY: "hidden",
  });
  driver.teardown();
});
