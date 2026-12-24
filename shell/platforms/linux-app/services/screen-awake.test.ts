import { expect, test } from "bun:test";
import type { DBusCall } from "../../../../sdk/platform/native/linux/dbus/connection.ts";
import { screenHold } from "./screen-awake.ts";

test("a hold is asked for by the app's name, and given back by the number it got", async () => {
  const calls: unknown[] = [];
  const bus = {
    call({ member, body }: DBusCall) {
      calls.push([member, body]);
      return Promise.resolve(member === "Inhibit" ? [7] : []);
    },
  };
  const release = screenHold(() => Promise.resolve(bus), "Archiver")("Playing a video");
  release();
  await Bun.sleep(1);
  expect(calls).toEqual([
    ["Inhibit", ["Archiver", "Playing a video"]],
    ["UnInhibit", [7]],
  ]);
});
