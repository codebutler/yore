import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  DBusError,
  type DBusConnection,
} from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { createMemoryBus } from "../../../sdk/platform/native/linux/dbus/memory-bus.ts";
import { NO_SUCH_UNIT } from "../../../sdk/platform/native/linux/systemd.ts";
import { bindTestStorage } from "../../../sdk/platform/storage-test-fixture.ts";
import { screenReaderOn, setScreenReader } from "../../../sdk/system/screen-reader.ts";
import { runScreenReader, type ScreenReaderOptions } from "./screen-reader.ts";

let calls: string[];
let installed: boolean;
let bus: DBusConnection;
let stop = () => {};
let releaseStorage = () => {};

const settled = () => new Promise((done) => setTimeout(done, 5));
const run = async (failed: ScreenReaderOptions["failed"] = () => {}) => {
  stop = await runScreenReader(bus, {
    keys: { serve: () => Promise.resolve(() => calls.push("keys back")), changed() {} },
    ready: Promise.resolve(),
    failed,
  });
  await settled();
};

beforeEach(async () => {
  calls = [];
  installed = true;
  releaseStorage = bindTestStorage(new Map(), { tellsWrites: true });
  const all = createMemoryBus();
  bus = all.connect();
  const system = all.connect();
  await system.own("org.freedesktop.systemd1");
  await system.own("org.a11y.Bus");
  const unit = (member: string) => ({
    in: "ss",
    out: "o",
    call([name]: readonly unknown[]) {
      if (!installed) throw new DBusError(NO_SUCH_UNIT, `Unit ${String(name)} not found.`);
      calls.push(`${member} ${String(name)}`);
      return ["/job"];
    },
  });
  system.serve("/org/freedesktop/systemd1", [
    {
      name: "org.freedesktop.systemd1.Manager",
      methods: { RestartUnit: unit("start"), StopUnit: unit("stop") },
    },
  ]);
  system.serve("/org/a11y/bus", [
    {
      name: "org.a11y.Status",
      properties: {
        IsEnabled: {
          signature: "b",
          read: () => true,
          write: (value) => calls.push(`read: ${String(value === true)}`),
        },
      },
    },
  ]);
});
afterEach(() => {
  stop();
  releaseStorage();
});

test("it runs while it is on, and programs are told when nobody reads them", async () => {
  await run();
  expect(calls).toEqual([]);
  setScreenReader(true);
  await settled();
  setScreenReader(false);
  await settled();
  expect(calls).toEqual(["start orca.service", "stop orca.service", "read: false"]);
});

test("a desktop that starts with it on starts it anew, and leaves it when it ends", async () => {
  setScreenReader(true);
  await run();
  expect(calls).toEqual(["start orca.service"]);
  stop();
  setScreenReader(false);
  await settled();
  expect(calls).toEqual(["start orca.service", "keys back"]);
});

test("one that is not installed is off again, and that is said", async () => {
  installed = false;
  const said: unknown[] = [];
  await run((why) => said.push(why));
  setScreenReader(true);
  await settled();
  expect(said).toEqual(["missing"]);
  expect(screenReaderOn()).toBe(false);
  expect(calls).toEqual([]);
});
