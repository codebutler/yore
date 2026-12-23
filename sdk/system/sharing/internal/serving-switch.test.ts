import { expect, test } from "bun:test";
import { storageHost } from "../../../platform/storage-host.ts";
import { servingSwitch } from "./serving-switch.ts";

const KEY = "yore.test.serving";

test("it stands as it is at first until it is set, and hears another process", () => {
  const { local } = storageHost();
  local.delete(KEY);
  const serving = servingSwitch(KEY, "yore.test.serving.enabled", () => true);
  expect(serving.state.get()).toBe(true);
  serving.set(false);
  expect(local.get(KEY)).toBe("0");
  const stop = serving.follow();
  expect(serving.state.get()).toBe(false);
  local.set(KEY, "1");
  expect(serving.state.get()).toBe(true);
  stop();
  local.set(KEY, "0");
  expect(serving.state.get()).toBe(true);
  local.delete(KEY);
});
