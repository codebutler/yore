// Against a real bus where the machine has one to run (`dbus-daemon`).
import { afterAll, expect, test } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { YoreError } from "../../../std/errors.ts";
import { RemoteAppGone, type RemoteAppCall } from "../../remote-apps.ts";
import { connectDBus, type DBusConnection } from "./dbus/connection.ts";
import { appBusName, linuxRemoteApps, serveScripting, shareScriptEvents } from "./scripting-bus.ts";

test("every app has a bus name of its own, whatever its id", () => {
  expect(appBusName("calc")).toBe("computer.yore.App.calc");
  expect(appBusName("settings-network")).toBe("computer.yore.App.settings-network");
  const ids = ["2048", "_2048", "wap.a..b", "wap.a.b", "a_2e_b", "a.b"];
  for (const id of ids) expect(appBusName(id)).toMatch(/^computer\.yore\.App\.[A-Za-z_-][\w-]*$/);
  expect(new Set(ids.map(appBusName)).size).toBe(ids.length);
});

const folder = mkdtempSync(join(tmpdir(), "yore-scripts-"));
let daemon: ChildProcess | null = null;
const open: DBusConnection[] = [];
afterAll(() => {
  for (const each of open) each.close();
  daemon?.kill();
  rmSync(folder, { recursive: true, force: true });
});
const address = await new Promise<string | null>((resolve) => {
  const started = spawn("dbus-daemon", [
    "--session",
    `--address=unix:path=${join(folder, "bus")}`,
    "--print-address",
    "--nofork",
  ]);
  daemon = started;
  started.once("error", () => {
    resolve(null);
  });
  started.stdout.once("data", (bytes: Buffer) => {
    resolve(bytes.toString().trim());
  });
  started.once("exit", () => {
    resolve(null);
  });
});
const connect = async () => {
  const bus = await connectDBus(address ?? "");
  open.push(bus);
  return bus;
};
const everybody = () => Promise.resolve(true);

test.skipIf(address === null)("an app is started, asked, and gone", async () => {
  const caller = await connect();
  const asked: RemoteAppCall[] = [];
  const started: string[] = [];
  let app: DBusConnection | null = null;
  const host = linuxRemoteApps({
    bus: () => Promise.resolve(caller),
    place: () => "elsewhere",
    trusts: everybody,
    async start(id, told) {
      started.push(`${id} ${told ? "told" : "shown"}`);
      const bus = (app = await connect());
      await serveScripting(bus, id, {
        trusts: everybody,
        answer: (call) => {
          asked.push(call);
          if (call.operation === "fail")
            return Promise.reject(new YoreError("not that", "UNKNOWN_VERB"));
          if (call.operation === "die") {
            bus.close();
            return new Promise(() => {});
          }
          return Promise.resolve({ value: { got: call.args }, bytes: new Uint8Array([1, 2]) });
        },
      });
    },
  });
  expect([...(await host.running(["calc"]))]).toEqual([]);
  expect(await host.call("calc", { operation: "x", args: [] }, false).catch(String)).toContain(
    "calc is not running",
  );
  await host.start("calc", true);
  expect(started).toEqual(["calc told"]);
  expect([...(await host.running(["calc", "text"]))]).toEqual(["calc"]);
  const bytes = new Uint8Array([9]);
  expect(await host.call("calc", { operation: "tell", args: ["é", null], bytes }, true)).toEqual({
    value: { got: ["é", null] },
    bytes: new Uint8Array([1, 2]),
  });
  expect(asked[0]?.bytes).toEqual(bytes);
  // What went wrong there is what went wrong here.
  expect(
    await host
      .call("calc", { operation: "fail", args: [] }, false)
      .catch((error: unknown) => error),
  ).toMatchObject({ code: "UNKNOWN_VERB", message: "not that" });
  expect(
    await host.call("calc", { operation: "die", args: [] }, false).catch((error: unknown) => error),
  ).toBeInstanceOf(RemoteAppGone);
  expect(app).not.toBeNull();
});

test.skipIf(address === null)("nobody else calls an app, or answers for one", async () => {
  const [server, stranger] = [await connect(), await connect()];
  let ran = 0;
  await serveScripting(server, "mail", {
    trusts: () => Promise.resolve(false),
    answer: () => {
      ran++;
      return Promise.resolve({ value: null });
    },
  });
  const place = () => "elsewhere" as const;
  const start = () => Promise.resolve();
  const bus = () => Promise.resolve(stranger);
  const trusting = linuxRemoteApps({ bus, place, start, trusts: everybody });
  expect(
    await trusting.call("mail", { operation: "tell", args: [] }, false).catch(String),
  ).toContain("Only Yore's own programs");
  const wary = linuxRemoteApps({ bus, place, start, trusts: () => Promise.resolve(false) });
  expect(await wary.call("mail", { operation: "tell", args: [] }, false).catch(String)).toContain(
    "mail is not running",
  );
  expect(ran).toBe(0);
});

test.skipIf(address === null)(
  "an event is heard by the others, in order, and not by itself",
  async () => {
    const [a, b, c] = [await connect(), await connect(), await connect()];
    const heard: string[] = [];
    const share = (bus: DBusConnection, name: string, trusts = everybody) =>
      shareScriptEvents(bus, {
        trusts,
        heard: ({ topic, payload }) => heard.push(`${name} ${topic} ${JSON.stringify(payload)}`),
      });
    const from = share(a, "a");
    share(b, "b");
    share(c, "c", () => Promise.resolve(false));
    // The match rules are in place once the bus has answered something later.
    await Promise.all([a, b, c].map((bus) => bus.own(`x.y.z${String(bus.name.length)}`)));
    from.tell({ topic: "script.one", payload: { é: 1 }, property: false });
    from.tell({ topic: "script.two", payload: null, property: false });
    for (let i = 0; i < 100 && heard.length < 2; i++) await Bun.sleep(5);
    expect(heard).toEqual(['b script.one {"é":1}', "b script.two null"]);
  },
);
