import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PrintChoice, PrintingState, PrintJob } from "../../../printing.ts";
import { DBusError, type DBusConnection } from "../dbus/connection.ts";
import { createMemoryBus } from "../dbus/memory-bus.ts";
import { text } from "../dbus/objects.ts";
import { openCups, type CupsOptions } from "./cups.ts";
import { followCups } from "./running.ts";
import {
  decodeAnswer,
  encodeRequest,
  numberOf,
  OPERATION,
  textOf,
  type IppAttribute,
  type IppRequest,
} from "./ipp.ts";

const AVAHI = "org.freedesktop.Avahi";
let home: string;
let undo: Array<() => unknown> = [];
/** What CUPS was asked, by its operation. */
let asked: ReturnType<typeof decodeAnswer>[];
let bodies: string[];
let queues: Map<string, IppAttribute[]>;
let jobs: IppAttribute[][];
/** How the printer on the network is. */
let reasons: string[];
let daemon: DBusConnection;
let avahi: DBusConnection;
let user: DBusConnection;

const bytes = (text: string) => new TextEncoder().encode(text);

/** Whether the printer is switched on. */
let isOn = true;
/** The number it says it has. */
let uuid = "one";
/** How often it was asked, and what it answers instead of how it is. */
let times = 0;
let instead: (() => Response) | null = null;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "yore-cups-"));
  asked = [];
  bodies = [];
  queues = new Map();
  jobs = [];
  reasons = ["none"];
  const answer = (given: Partial<IppRequest>, status = 0) =>
    new Response(encodeRequest({ operation: status, about: [], ...given }));
  /** Several groups of one kind, as a list of printers or jobs is. */
  const many = (kind: "printer" | "job", all: readonly IppAttribute[][]) => {
    const parts = all.map((each) =>
      encodeRequest({ operation: 0, about: [], [kind]: each }).slice(8, -1),
    );
    return new Response(
      Buffer.concat([Uint8Array.of(2, 0, 0, 0, 0, 0, 0, 1), ...parts, Uint8Array.of(3)]),
    );
  };
  const cups = Bun.serve({
    unix: join(home, "cups.sock"),
    async fetch(request) {
      const body = new Uint8Array(await request.arrayBuffer());
      // A request is built as an answer is; its operation is where the status is.
      const read = decodeAnswer(body);
      asked.push(read);
      bodies.push(new TextDecoder().decode(body.slice(-5)));
      const about = (name: string) => textOf(read.operation, name);
      switch (read.status) {
        case OPERATION.getPrinters:
          return queues.size ? many("printer", [...queues.values()]) : answer({}, 0x0406);
        case OPERATION.getJobs:
          return many("job", jobs);
        case OPERATION.getDefault:
          return answer({}, 0x0406);
        case OPERATION.createPrinterSubscriptions:
          return answer({ subscription: [["integer", "notify-subscription-id", 5]] });
        case OPERATION.createLocalPrinter: {
          const name = textOf(read.printers[0] ?? new Map(), "printer-name");
          // It is stopped at first.
          queues.set(name, [
            ["name", "printer-name", name],
            ["enum", "printer-state", 5],
            ["boolean", "printer-is-temporary", true],
          ]);
          return answer({
            printer: [["uri", "printer-uri-supported", `ipp://localhost/printers/${name}`]],
          });
        }
        case OPERATION.getPrinterAttributes: {
          const name = about("printer-uri").split("/").at(-1) ?? "";
          const queue = queues.get(name) ?? [];
          queues.set(
            name,
            queue.map((each) =>
              each[1] === "printer-state" ? ["enum", "printer-state", 3] : each,
            ),
          );
          return answer({ printer: queue });
        }
        case OPERATION.getJobAttributes:
          return answer({ job: [["enum", "job-state", 8]] });
        default:
          return answer({});
      }
    },
  });
  const printer = Bun.serve({
    port: 0,
    fetch: () => {
      times++;
      if (instead) return instead();
      return answer({
        printer: [
          ["text", "printer-make-and-model", "Example Laser 9"],
          ["enum", "printer-state", 3],
          ["keyword", "printer-state-reasons", ...reasons],
          ["keyword", "media-supported", "iso_a4_210x297mm", "iso_a5_148x210mm"],
          ["keyword", "media-ready", "iso_a5_148x210mm"],
        ],
      });
    },
  });
  isOn = true;
  uuid = "one";
  times = 0;
  instead = null;
  const bus = createMemoryBus();
  avahi = bus.connect();
  daemon = bus.connect();
  user = bus.connect();
  void avahi.own(AVAHI);
  avahi.serve("/", [
    {
      name: `${AVAHI}.Server`,
      methods: {
        ServiceBrowserNew: {
          in: "iissu",
          out: "o",
          call: ([, , type]) => {
            if (type === "_ipp._tcp" && isOn) hears("ItemNew");
            return ["/b"];
          },
        },
        ResolveService: {
          in: "iisssiu",
          out: "iissssisqaayu",
          call: ([, , name, type, domain]) => [
            2,
            0,
            name ?? "",
            type ?? "",
            domain ?? "",
            "study.local",
            0,
            "127.0.0.1",
            printer.port ?? 0,
            [
              bytes("rp=ipp/print"),
              bytes("ty=Example Laser 9"),
              bytes("pdl=image/urf"),
              bytes(`UUID=${uuid}`),
            ],
            0,
          ],
        },
      },
    },
  ]);
  avahi.serve("/b", [
    { name: `${AVAHI}.ServiceBrowser`, methods: { Free: { in: "", out: "", call: () => [] } } },
  ]);
  undo = [() => printer.stop(true), () => cups.stop(true)];
});
afterEach(async () => {
  for (const each of undo.splice(0).reverse()) await Promise.resolve(each());
  rmSync(home, { recursive: true });
});

const hears = (member: "ItemNew" | "ItemRemove") => {
  avahi.emit("/b", `${AVAHI}.ServiceBrowser`, member, {
    signature: "iisssu",
    body: [2, 0, "Study 2", "_ipp._tcp", "local", 0],
  });
};
const news = () => {
  daemon.emit("/org/cups/cupsd/Notifier", "org.cups.cupsd.Notifier", "JobState");
};

function open(options: Partial<CupsOptions> = {}) {
  const host = openCups({
    bus: () => Promise.resolve(user),
    socket: join(home, "cups.sock"),
    home,
    config: join(home, "config"),
    locale: "de_DE",
    ...options,
  });
  undo.push(
    host.subscribe(() => {}),
    () => {
      host.dispose();
    },
  );
  const until = async (what: (state: PrintingState | null) => boolean) => {
    for (let tries = 0; tries < 300 && !what(host.read()); tries++) await Bun.sleep(10);
    expect(what(host.read())).toBeTrue();
    return host.read();
  };
  return { host, until };
}
const CHOICE: PrintChoice = {
  printer: "Study_2",
  copies: 2,
  pages: [{ first: 2, last: 3 }],
  paper: "iso_a4_210x297mm",
  orientation: "portrait",
  twoSided: "long-edge",
  color: false,
};

test("one is found, added, made the default, printed on, and removed", async () => {
  const { host, until } = open();
  undo.push(host.look());
  const found = await until((state) => state?.found.length === 1);
  expect(found?.found[0]).toMatchObject({ id: "Study_2", label: "Study 2", works: true });
  await host.add("Study_2");
  await host.setDefault("Study_2");
  expect(readFileSync(join(home, ".cups/lpoptions"), "utf8")).toBe("Default Study_2\n");
  expect(host.read()?.found).toEqual([]);
  expect(host.read()?.printers[0]).toMatchObject({
    label: "Study 2",
    isDefault: true,
    isOwn: true,
    loaded: "iso_a5_148x210mm",
    state: "ready",
  });
  await host.print(bytes("%PDF!"), "Garden Book", CHOICE);
  const at = asked.findIndex(({ status }) => status === OPERATION.printJob);
  expect(bodies[at]).toBe("%PDF!");
  const job = asked[at]?.jobs[0] ?? new Map();
  expect([numberOf(job, "copies"), textOf(job, "media"), textOf(job, "sides")]).toEqual([
    2,
    "iso_a4_210x297mm",
    "two-sided-long-edge",
  ]);
  expect(job.get("page-ranges")).toEqual([[2, 3]]);
  expect(host.lastChoice("Study_2")).toEqual({
    paper: "iso_a4_210x297mm",
    twoSided: "long-edge",
    color: false,
  });
  // CUPS's queue for it is not another printer.
  expect(host.read()?.printers).toHaveLength(1);
  await host.remove("Study_2");
  expect([host.read()?.printers, host.lastChoice("Study_2")]).toEqual([[], {}]);
  expect(readFileSync(join(home, ".cups/lpoptions"), "utf8")).toBe("");
});

test("one is printed on while nobody follows the printers", async () => {
  const { host, until } = open();
  const stopLooking = host.look();
  await until((state) => state?.found.length === 1);
  await host.add("Study_2");
  stopLooking();
  const later = openCups({
    bus: () => Promise.resolve(user),
    socket: join(home, "cups.sock"),
    home,
    config: join(home, "config"),
    locale: "de_DE",
  });
  await later.print(bytes("%PDF!"), "Garden Book", CHOICE);
  expect(asked.some(({ status }) => status === OPERATION.printJob)).toBeTrue();
  later.dispose();
});

test("one that goes away is there, and does not answer", async () => {
  const { host, until } = open({ heardWithin: 100 });
  undo.push(host.look());
  await until((state) => state?.found.length === 1);
  reasons = ["media-needed-report"];
  await host.add("Study_2");
  expect(host.read()?.printers[0]?.trouble).toBe("It is out of paper.");
  isOn = false;
  hears("ItemRemove");
  await Bun.sleep(20);
  const why = await host.print(bytes("x"), "x", CHOICE).catch(String);
  expect(why).toContain("does not answer");
});

test("another printer of the same name is not printed on", async () => {
  const { host, until } = open({ heardWithin: 100 });
  undo.push(host.look());
  await until((state) => state?.found.length === 1);
  await host.add("Study_2");
  await host.setDefault("Study_2");
  hears("ItemRemove");
  uuid = "two";
  hears("ItemNew");
  const state = await until((now) => now?.found.length === 1);
  expect(state?.printers[0]).toMatchObject({ state: "away", isDefault: true });
  expect(state?.printers[0]?.trouble).toContain("another printer with the same name");
  expect(await host.print(bytes("x"), "x", CHOICE).catch(String)).toContain("does not answer");
  expect(asked.some(({ status }) => status === OPERATION.printJob)).toBeFalse();
  // It can be added next to the first.
  const id = state?.found[0]?.id ?? "";
  expect(id).toMatch(/^Study_2_[0-9a-f]{8}$/);
  await host.add(id);
  expect(host.read()?.printers.map((each) => [each.id, each.state])).toEqual([
    ["Study_2", "away"],
    [id, "ready"],
  ]);
});

test("what a printer answers is short, and from itself", async () => {
  const { host, until } = open();
  undo.push(host.look());
  await until((state) => state?.found.length === 1);
  let elsewhere = 0;
  const other = Bun.serve({
    port: 0,
    fetch: () => {
      elsewhere++;
      return new Response();
    },
  });
  undo.push(() => other.stop(true));
  instead = () => Response.redirect(`http://127.0.0.1:${String(other.port)}/`, 307);
  expect(await host.add("Study_2").catch(String)).toContain("does not answer");
  instead = () => new Response(new Uint8Array(2 * 1024 * 1024));
  expect(await host.add("Study_2").catch(String)).toContain("does not answer");
  expect(elsewhere).toBe(0);
});

test("the computer's own queues are there, and are not the user's to remove", async () => {
  queues.set("Office", [
    ["name", "printer-name", "Office"],
    ["text", "printer-info", "The office"],
    ["enum", "printer-state", 5],
    ["keyword", "printer-state-reasons", "paused"],
    ["uri", "device-uri", "ipp://Study%202._ipp._tcp.local/"],
  ]);
  const { host, until } = open();
  undo.push(host.look());
  const state = await until((now) => now?.printers.length === 1);
  expect(state?.printers[0]).toMatchObject({
    label: "The office",
    isOwn: false,
    // The only one.
    isDefault: true,
    state: "stopped",
    trouble: "It is paused.",
  });
  await Bun.sleep(50);
  // The network's is this one.
  expect(host.read()?.found).toEqual([]);
});

test("a desktop follows what is printed only while CUPS runs, and hears of one that failed", async () => {
  let runs = (_on: boolean) => {};
  const failed: PrintJob[] = [];
  const { host, until } = open({
    onlyWhile: (tell) => {
      runs = tell;
      return () => {};
    },
    failed: (job) => failed.push(job),
  });
  await Bun.sleep(30);
  expect([host.read(), asked.length]).toEqual([null, 0]);
  jobs = [
    [
      ["integer", "job-id", 7],
      ["name", "job-name", "Garden Book"],
      ["enum", "job-state", 5],
      ["uri", "job-printer-uri", "ipp://localhost/printers/Office"],
    ],
  ];
  runs(true);
  expect((await until((state) => state?.jobs.length === 1))?.jobs[0]).toEqual({
    id: 7,
    title: "Garden Book",
    printer: "Office",
    state: "printing",
    pages: 0,
    trouble: null,
  });
  jobs = [];
  news();
  await until((state) => state?.jobs.length === 0);
  for (let tries = 0; tries < 100 && !failed.length; tries++) await Bun.sleep(10);
  expect(failed.map((job) => job.title)).toEqual(["Garden Book"]);
  // It ended by itself: a request, a goodbye included, would start it again.
  news();
  await Bun.sleep(20);
  runs(false);
  const before = asked.length;
  await Bun.sleep(300);
  expect(asked.length).toBe(before);
  expect(host.read()).toBeNull();
  expect(existsSync(join(home, "config"))).toBeFalse();
});

test("a desktop that waits for something to print asks no printer how it is", async () => {
  const { host, until } = open();
  const stopLooking = host.look();
  await until((state) => state?.found.length === 1);
  await host.add("Study_2");
  stopLooking();
  host.dispose();
  // What it had asked last may still be on its way.
  await Bun.sleep(500);
  const before = times;
  const desktop = open({
    onlyWhile: (tell) => {
      tell(true);
      return () => {};
    },
  });
  await desktop.until((state) => state !== null);
  await Bun.sleep(100);
  expect(times).toBe(before);
  // It prints for other programs, though.
  await desktop.host.print(bytes("%PDF!"), "Garden Book", CHOICE);
  expect(asked.some(({ status }) => status === OPERATION.printJob)).toBeTrue();
});

test("a list of printers that cannot be read is not written over", async () => {
  mkdirSync(join(home, "config/yore"), { recursive: true });
  writeFileSync(join(home, "config/yore/printers.json"), "{ not");
  const { host, until } = open();
  undo.push(host.look());
  await until((state) => state?.found.length === 1);
  expect(await host.add("Study_2").catch(String)).toContain("Couldn’t read the list");
  expect(readFileSync(join(home, "config/yore/printers.json"), "utf8")).toBe("{ not");
});

test("where CUPS does not run printing can be switched on, and a PDF saved", async () => {
  const { host, until } = open({ socket: join(home, "nothing.sock") });
  expect(await until((state) => state !== null)).toMatchObject({
    printers: [],
    jobs: [],
    isOff: true,
  });
  const calls: unknown[] = [];
  let refusal: string | null = null;
  const manager = (member: string, signature: string) => ({
    in: signature,
    out: "",
    call(args: readonly unknown[]) {
      if (refusal) throw new DBusError(refusal, "No");
      calls.push([member, ...args]);
      return undefined;
    },
  });
  // It is starting for a while.
  let looks = 0;
  daemon.serve("/unit", [
    {
      name: "org.freedesktop.systemd1.Unit",
      methods: {},
      properties: {
        ActiveState: { signature: "s", read: () => (++looks > 2 ? "active" : "activating") },
      },
    },
  ]);
  await daemon.own("org.freedesktop.systemd1");
  daemon.serve("/org/freedesktop/systemd1", [
    {
      name: "org.freedesktop.systemd1.Manager",
      methods: {
        EnableUnitFiles: manager("EnableUnitFiles", "asbb"),
        Reload: manager("Reload", ""),
        StartUnit: manager("StartUnit", "ss"),
        LoadUnit: { in: "s", out: "o", call: () => ["/unit"] },
      },
    },
  ]);
  await host.switchOn();
  expect(calls).toEqual([
    ["EnableUnitFiles", ["cups.socket", "avahi-daemon.service"], false, false],
    ["Reload"],
    ["StartUnit", "cups.socket", "replace"],
    ["StartUnit", "avahi-daemon.service", "replace"],
  ]);
  expect(looks).toBeGreaterThan(2);
  refusal = "org.freedesktop.DBus.Error.AccessDenied";
  expect(await host.switchOn().catch(String)).toContain("An administrator has to allow this");
});

test("whether CUPS runs is systemd's to say", async () => {
  let active = "inactive";
  const calls: string[] = [];
  const SYSTEMD = "org.freedesktop.systemd1";
  const UNIT = "/org/freedesktop/systemd1/unit/cups_2eservice";
  await daemon.own(SYSTEMD);
  daemon.serve("/org/freedesktop/systemd1", [
    {
      name: `${SYSTEMD}.Manager`,
      methods: {
        Subscribe: { in: "", out: "", call: () => void calls.push("Subscribe") },
        LoadUnit: { in: "s", out: "o", call: ([name]) => (calls.push(text(name)), [UNIT]) },
      },
    },
  ]);
  daemon.serve(UNIT, [
    {
      name: `${SYSTEMD}.Unit`,
      properties: { ActiveState: { signature: "s", read: () => active } },
    },
  ]);
  const said: boolean[] = [];
  const stop = await followCups(user, (on) => said.push(on));
  active = "active";
  daemon.emit(UNIT, "org.freedesktop.DBus.Properties", "PropertiesChanged");
  await Bun.sleep(30);
  stop();
  daemon.emit(UNIT, "org.freedesktop.DBus.Properties", "PropertiesChanged");
  await Bun.sleep(30);
  expect([said, calls]).toEqual([
    [false, true],
    ["Subscribe", "cups.service"],
  ]);
});
