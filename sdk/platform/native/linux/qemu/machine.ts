// One machine: a QEMU of its own in a sandbox, and what goes between it and
// Yore. All of that goes over socket pairs made here, whose other ends QEMU
// inherits or is sent; no other program can find them.
import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, constants, openSync } from "node:fs";
import { access, mkdir, open, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import type {
  MachineChannel,
  MachineEvents,
  MachineHost,
  MachineSpec,
  RunningMachine,
} from "../../../machine-host.ts";
import type { OwnedWorker } from "../../../worker-host.ts";
import { text } from "../dbus/objects.ts";
import { Variant, type DBusValue } from "../dbus/wire.ts";
import { hangUp, send, socketPair } from "../open-files.ts";
import {
  CHANNELS,
  DRIVE,
  keysFolder,
  qemuArguments,
  sandboxArguments,
  type MachineCommand,
} from "./command.ts";
import { createControl } from "./control.ts";
import type { MachineNetwork, MachinePort } from "./network.ts";
import { createPeer } from "./peer.ts";
import { plugIn } from "./plug.ts";
import type { SocketRole, WireNews, WireStart } from "./wire-worker.ts";

export interface MachineHostOptions {
  readonly network: MachineNetwork;
  /** The thread that hears one QEMU (wire-worker.ts). */
  readonly worker: () => OwnedWorker;
  /** The thread that hears one port of the network (frames-worker.ts). */
  readonly frames: () => OwnedWorker;
}

const ROOT = "/org/qemu/Display1";
const CONSOLE = `${ROOT}/Console_0`;
const DISPLAY = "org.qemu.Display1";
const PROPERTIES = "org.freedesktop.DBus.Properties";
const TEXT = "text/plain;charset=utf-8";
const STOP_MS = 5000;
/** The wheel is two buttons to QEMU. */
const [WHEEL_UP, WHEEL_DOWN] = [3, 4];
/** Our buttons (left, middle, right, back, forward) by its numbers. */
const BUTTONS = [0, 1, 2, 5, 6];

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const exists = (path: string) =>
  access(path, constants.R_OK).then(
    () => true,
    () => false,
  );

/** What has to be installed for a machine with this processor, by the package
 *  it is in; what is there already is left out. */
export async function missingPackages(
  processor: MachineSpec["processor"],
  there: (path: string) => Promise<boolean> = exists,
): Promise<string[]> {
  const system = { x86_64: "x86", aarch64: "aarch64", riscv64: "riscv" }[processor];
  const wanted = [
    [`qemu-system-${system}`, `/usr/bin/qemu-system-${processor}`],
    ["qemu-img", "/usr/bin/qemu-img"],
    ["qemu-ui-dbus", "/usr/lib/qemu/ui-dbus.so"],
    // It loads this one, and does not say so.
    ["qemu-ui-opengl", "/usr/lib/qemu/ui-opengl.so"],
    ["qemu-audio-dbus", "/usr/lib/qemu/audio-dbus.so"],
    ["bubblewrap", "/usr/bin/bwrap"],
    ...(processor === "x86_64"
      ? []
      : [
          ["qemu-hw-display-virtio-gpu", "/usr/lib/qemu/hw-display-virtio-gpu.so"],
          ["qemu-hw-display-virtio-gpu-pci", "/usr/lib/qemu/hw-display-virtio-gpu-pci.so"],
        ]),
  ] as const;
  const found = await Promise.all(wanted.map(([, path = ""]) => there(path)));
  return wanted.flatMap(([name = ""], i) => (found[i] ? [] : [name]));
}

/** Runs a program to its end; rejects with what it said. */
function run(program: string, args: readonly string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child: ChildProcess = spawn(program, args, { stdio: ["ignore", "ignore", "pipe"] });
    let said = "";
    child.stderr?.on("data", (bytes: Uint8Array) => {
      said += new TextDecoder().decode(bytes);
    });
    child.once("error", reject);
    child.once("exit", (status) => {
      if (status === 0) resolve();
      else reject(new Error(said.trim() || `${program} ended with ${String(status)}`));
    });
  });
}

/** The machine's own copy of its disk: only what it changes is in it. */
async function prepareDisk({ disk }: MachineSpec): Promise<void> {
  if (!disk?.own || (await exists(disk.own))) return;
  await mkdir(dirname(disk.own), { recursive: true });
  const made = `${disk.own}.part`;
  await run("qemu-img", ["create", "-q", "-f", "qcow2", "-F", "raw", "-b", disk.image, made]);
  await rename(made, disk.own);
}

async function startMachine(
  { network, worker }: MachineHostOptions,
  spec: MachineSpec,
  events: MachineEvents,
): Promise<RunningMachine> {
  const missing = await missingPackages(spec.processor);
  if (missing.length)
    throw new Error(
      `Parts of QEMU are missing. Install them with: sudo pacman -S ${missing.join(" ")}`,
    );
  await prepareDisk(spec);
  const keys = keysFolder(spec);
  await rm(keys, { recursive: true, force: true });
  await mkdir(keys, { recursive: true, mode: 0o700 });

  /** Our ends, and those QEMU has not got yet. */
  const ours = new Map<SocketRole, number>();
  const theirs = new Map<SocketRole, number>();
  const pair = (role: SocketRole) => {
    const [own, other] = socketPair();
    ours.set(role, own);
    theirs.set(role, other);
  };
  const roles: SocketRole[] = ["control", "monitor", "bus", "picture"];
  if (spec.helpers) roles.push("helper");
  if (spec.sound) roles.push("sound");

  let port: MachinePort | null = null;
  let networkName: string | null = null;
  if (spec.network)
    try {
      port = await network.attach(spec.id, { offload: true });
      networkName = "a private network";
    } catch (error) {
      networkName = `No network: ${error instanceof Error ? error.message : String(error)}`;
      console.warn(`[machine] ${networkName}`);
    }

  for (const role of roles) pair(role);
  const handOver = (role: SocketRole) => {
    const file = theirs.get(role);
    if (file === undefined) return;
    theirs.delete(role);
    closeSync(file);
  };

  /** What a full socket did not take yet; after it, everything waits. */
  const owed = new Map<SocketRole, Uint8Array[]>();
  let over = false;
  const flush = (role: SocketRole) => {
    const socket = ours.get(role);
    const queue = owed.get(role);
    if (!queue) return;
    while (!over && socket !== undefined && queue[0]) {
      const sent = send(socket, queue[0]);
      if (sent === queue[0].length) queue.shift();
      else {
        queue[0] = queue[0].subarray(sent);
        setTimeout(flush, 5, role);
        return;
      }
    }
    owed.delete(role);
  };
  const writeTo =
    (role: SocketRole) =>
    (bytes: Uint8Array, files: readonly number[] = []) => {
      const socket = ours.get(role);
      if (over || socket === undefined) return;
      const queue = owed.get(role);
      // The files go with the first byte: those calls are made when it is quiet.
      const sent = queue ? 0 : send(socket, bytes, files);
      if (sent === bytes.length) return;
      if (files.length && !sent) throw new Error("QEMU takes no more");
      const rest = bytes.slice(sent);
      if (queue) queue.push(rest);
      else {
        owed.set(role, [rest]);
        setTimeout(flush, 5, role);
      }
    };

  const control = createControl(writeTo("control"));
  const peer = createPeer(writeTo("bus"));
  let admit = (): void => {};
  let refuse = (_why: Error): void => {};
  const admitted = new Promise<void>((resolve, reject) => {
    admit = resolve;
    refuse = reject;
  });
  admitted.catch(() => {});

  // ── QEMU ──────────────────────────────────────────────────────────────────
  // Its files get these numbers, after input, output and errors.
  const inherited = CHANNELS.flatMap((channel) => {
    const file = theirs.get(channel);
    return file === undefined ? [] : [{ channel, file }];
  });
  const place = (channel: string) => 3 + inherited.findIndex((each) => each.channel === channel);
  const command: MachineCommand = {
    channels: { control: place("control"), monitor: place("monitor"), helper: place("helper") },
    network: port ? 3 + inherited.length : null,
  };
  const child = spawn(
    "bwrap",
    [
      ...sandboxArguments(spec),
      "--",
      `/usr/bin/qemu-system-${spec.processor}`,
      ...qemuArguments(spec, command),
    ],
    {
      env: { PATH: "/usr/bin" },
      stdio: [
        "ignore",
        "ignore",
        "pipe",
        ...inherited.map(({ file }) => file),
        ...(port ? [port.file] : []),
      ],
    },
  );
  let said = "";
  child.stderr?.on("data", (bytes: Uint8Array) => {
    const line = new TextDecoder().decode(bytes);
    said = (said + line).slice(-2000);
    console.warn("[qemu]", line.trimEnd());
  });
  const gone = new Promise<number | null>((resolve) => {
    child.once("error", (error) => {
      said ||= error.message;
      resolve(-1);
    });
    child.once("exit", resolve);
  });
  for (const { channel } of inherited) handOver(channel);
  if (port) closeSync(port.file);

  // ── What it says ──────────────────────────────────────────────────────────
  const hearing = worker();
  let [width, height] = [0, 0];
  let [rate, channels] = [48_000, 2];
  hearing.worker.onmessage = ({ data }: MessageEvent<WireNews>) => {
    switch (data.type) {
      case "bytes":
        if (data.channel === "control") control.hear(data.bytes);
        else if (data.channel === "monitor") events.monitor(data.bytes);
        else events.helper(data.bytes);
        break;
      case "admitted":
        admit();
        break;
      case "message":
        peer.hear(data.bytes);
        break;
      case "size":
        width = data.width;
        height = data.height;
        events.resized(width, height);
        break;
      case "painted":
        events.painted(data.part, data.pixels);
        break;
      case "rate":
        ({ rate, channels } = data);
        break;
      case "samples":
        events.sound(data.samples, rate, channels);
        break;
      case "ended":
        for (const file of ours.values()) closeSync(file);
        ours.clear();
        void hearing.dispose();
        break;
    }
  };
  hearing.worker.postMessage({
    sockets: [...ours].map(([role, socket]) => ({ role, socket })),
    keys,
  } satisfies WireStart);

  /** The guest turned it off, or we did: no fault. */
  let expected = false;
  const finished = gone.then((status) => {
    const error = new Error(said.trim() || `QEMU ended with ${String(status)}`);
    over = true;
    for (const role of theirs.keys()) handOver(role);
    // The thread that listens ends with its sockets, and says so.
    for (const file of ours.values()) hangUp(file);
    control.close(error);
    peer.close(error);
    refuse(error);
    port?.release();
    return expected ? null : error.message;
  });

  const stop = async () => {
    expected = true;
    if (!over) {
      control.run("quit").catch(() => {});
      if (await Promise.race([gone.then(() => false), wait(STOP_MS).then(() => true)]))
        child.kill("SIGKILL");
    }
    await finished;
  };

  // ── What it is told ───────────────────────────────────────────────────────
  const say = (iface: string, member: string, signature = "", body: readonly DBusValue[] = []) => {
    if (!over)
      peer.tell({ path: CONSOLE, interface: `${DISPLAY}.${iface}`, member, signature, body });
  };
  let absolute = false;
  const learnPointer = (value: DBusValue | undefined) => {
    const now = value instanceof Variant ? value.value : value;
    if (typeof now !== "boolean" || now === absolute) return;
    absolute = now;
    events.pointer(absolute);
  };
  peer.onSignal(({ member, body = [] }) => {
    if (member === "PropertiesChanged" && body[0] === `${DISPLAY}.Mouse` && body[1] instanceof Map)
      learnPointer((body[1] as ReadonlyMap<DBusValue, DBusValue>).get("IsAbsolute"));
  });

  // Text the guest copies is asked for when it says it has some; ours is given
  // when the guest asks. 0 is the clipboard, 1 what is selected.
  const CLIPBOARD = `${DISPLAY}.Clipboard`;
  let offered = "";
  let grabs = 0;
  peer.serve(`${ROOT}/Clipboard`, ({ interface: iface, member, body = [] }) => {
    if (iface === PROPERTIES) return { signature: "a{sv}", body: [new Map()] };
    if (iface !== CLIPBOARD) return undefined;
    if (member === "Grab" && body[0] === 0) {
      const kinds = Array.isArray(body[2]) ? (body[2] as readonly DBusValue[]) : [];
      if (kinds.includes(TEXT))
        peer
          .call({
            path: `${ROOT}/Clipboard`,
            interface: CLIPBOARD,
            member: "Request",
            signature: "uas",
            body: [0, [TEXT]],
          })
          .then(([, bytes]) => {
            if (bytes instanceof Uint8Array) events.copied(new TextDecoder().decode(bytes));
          })
          .catch((error: unknown) => {
            console.warn("[machine] the guest's text did not come:", String(error));
          });
    } else if (member === "Request")
      return { signature: "say", body: [TEXT, new TextEncoder().encode(offered)] };
    return { signature: "", body: [] };
  });

  const giveFile = async (role: SocketRole, path: string, iface: string, member: string) => {
    const file = theirs.get(role);
    if (file === undefined) return;
    await peer.call({ path, interface: `${DISPLAY}.${iface}`, member, signature: "h", body: [0] }, [
      file,
    ]);
    handOver(role);
  };
  /** Until QEMU's state is one of `wanted`; what it is. */
  const until = async (command: string, wanted: readonly string[]): Promise<string> => {
    for (;;) {
      const status = text((await control.ask(command))["status"] as DBusValue | undefined);
      if (wanted.includes(status)) return status;
      await wait(50);
    }
  };

  try {
    await control.open();
    const bus = theirs.get("bus") ?? -1;
    await control.run("getfd", { fdname: "display" }, [bus]);
    handOver("bus");
    await control.run("add_client", { protocol: "@dbus-display", fdname: "display" });
    await admitted;
    await giveFile("picture", CONSOLE, "Console", "RegisterListener");
    if (spec.sound) await giveFile("sound", `${ROOT}/Audio`, "Audio", "RegisterOutListener");
    const [mouse] = await peer.call({
      path: CONSOLE,
      interface: PROPERTIES,
      member: "Get",
      signature: "ss",
      body: [`${DISPLAY}.Mouse`, "IsAbsolute"],
    });
    learnPointer(mouse);
    if (spec.helpers)
      await peer.call({ path: `${ROOT}/Clipboard`, interface: CLIPBOARD, member: "Register" });
    const kvm = (await control.ask("query-kvm"))["enabled"] === true;
    if (spec.saved) {
      // Read to its end before it runs.
      const state = await until("query-status", ["prelaunch", "paused", "postmigrate"]);
      if (state === "postmigrate") throw new Error("Its saved state could not be read");
    }
    control.onEvent((event, data) => {
      if (event === "SHUTDOWN" && data["guest"] === true) expected = true;
    });
    await control.run("cont");
    if (spec.saved) {
      // Only now, that it runs from it: its disk goes on from here, and the old
      // state must never meet the newer disk.
      await until("query-status", ["running"]);
      await rm(spec.saved, { force: true });
    }
    let stopping = false;
    void finished.then((error) => {
      if (!stopping) events.ended(error);
    });

    let discs = 0;
    const channel = (role: SocketRole): MachineChannel => ({
      write: (bytes) => {
        writeTo(role)(bytes);
      },
    });
    const pressButton = (button: number, down: boolean) => {
      say("Mouse", down ? "Press" : "Release", "u", [button]);
    };
    return {
      engine: kvm ? "KVM" : "QEMU, emulated",
      network: networkName,
      monitor: channel("monitor"),
      helper: spec.helpers ? channel("helper") : null,
      key(scancode, down) {
        // QEMU's numbers are the same, the second byte marked by its top bit.
        const key = scancode > 0xff ? (scancode & 0x7f) | 0x80 : scancode;
        say("Keyboard", down ? "Press" : "Release", "u", [key]);
      },
      pointAt(x, y) {
        const place = (at: number, size: number) =>
          Math.max(0, Math.min(size - 1, Math.round(at * (size - 1))));
        if (absolute && width && height)
          say("Mouse", "SetAbsPosition", "uu", [place(x, width), place(y, height)]);
      },
      moveBy(x, y) {
        if (!absolute) say("Mouse", "RelMotion", "ii", [Math.round(x), Math.round(y)]);
      },
      button(button, down) {
        const own = BUTTONS[button];
        if (own !== undefined) pressButton(own, down);
      },
      wheel(steps) {
        const button = steps > 0 ? WHEEL_UP : WHEEL_DOWN;
        for (let i = 0; i < Math.min(10, Math.abs(steps)); i++) {
          pressButton(button, true);
          pressButton(button, false);
        }
      },
      offerText(offer) {
        if (!spec.helpers || over) return;
        offered = offer;
        peer.tell({
          path: `${ROOT}/Clipboard`,
          interface: CLIPBOARD,
          member: "Grab",
          signature: "uuas",
          body: [0, ++grabs, [TEXT]],
        });
      },
      async insertDisc(path) {
        // It sees no other file: this one it is given open.
        const file = openSync(path, "r");
        const set = ++discs;
        try {
          await control.run("add-fd", { "fdset-id": set }, [file]);
        } finally {
          closeSync(file);
        }
        await control.run("blockdev-change-medium", {
          id: DRIVE,
          filename: `/dev/fdset/${String(set)}`,
          format: "raw",
          force: true,
          "read-only-mode": "read-only",
        });
        if (set > 1) await control.run("remove-fd", { "fdset-id": set - 1 }).catch(() => {});
      },
      async ejectDisc() {
        await control.run("eject", { id: DRIVE, force: true });
      },
      async pause() {
        await control.run("stop");
      },
      async resume() {
        await control.run("cont");
      },
      async reset() {
        await control.run("system_reset");
      },
      async save(path) {
        const made = join(spec.folder, "saving.part");
        await control.run("stop");
        await control.run("migrate", { uri: `file:${made}` });
        const status = await until("query-migrate", ["completed", "failed", "cancelled"]);
        if (status !== "completed") {
          await rm(made, { force: true });
          const { "error-desc": why } = await control.ask("query-migrate");
          throw new Error(typeof why === "string" ? why : "The machine's state was not saved");
        }
        const file = await open(made, "r");
        try {
          await file.sync();
        } finally {
          await file.close();
        }
        await rename(made, path);
      },
      stop() {
        stopping = true;
        return stop();
      },
    };
  } catch (error) {
    const before = said.trim();
    await stop();
    throw before ? new Error(before.split("\n").at(-1)) : error;
  }
}

export const createMachineHost = (options: MachineHostOptions): MachineHost => ({
  plug: (id, address, heard) => plugIn(options.network, options.frames, { id, address, heard }),
  start: (spec, events) => startMachine(options, spec, events),
});
