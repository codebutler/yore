import { expect, test } from "bun:test";
import { contextMenuItems, type GeckoChromeActions } from "./gecko-chrome.ts";

test("menu actions retain their owner and forward asynchronous completion verbatim", async () => {
  const completion = Promise.resolve("reloaded");
  const actions: GeckoChromeActions = {
    back() {},
    forward() {},
    reload() {
      expect(this).toBe(actions);
      return completion;
    },
    selectAll() {},
    copyText() {},
    cut() {},
    paste() {},
    navigate() {},
    newWindow() {},
    saveUrl() {},
  };
  const items = contextMenuItems(
    { x: 0, y: 0, pageUrl: "https://example.test/", canBack: false, canForward: false, flags: {} },
    actions,
  );
  const reload = items.find((item) => item.label === "Reload");
  if (!reload?.action) throw new Error("Reload action missing");
  expect(reload.action()).toBe(completion);
  expect(await completion).toBe("reloaded");
});
