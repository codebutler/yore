// Scripts across Yore's programs, over the session bus. Each app has a name
// there (`computer.yore.App.<id>`) and answers the calls of the others.
//
// Only Yore's own programs may call or answer: a call can do whatever its app
// can, and asking the user first is the caller's side. A program is Yore's
// when it runs the runtime this one does.
import { readlink } from "node:fs/promises";
import { YoreError } from "../../../std/errors.ts";
import {
  RemoteAppGone,
  type RemoteAppAnswer,
  type RemoteAppCall,
  type RemoteAppsHost,
} from "../../remote-apps.ts";
import { DBusError, type DBusConnection } from "./dbus/connection.ts";
import { list, number, text } from "./dbus/objects.ts";
import type { DBusValue } from "./dbus/wire.ts";
import {
  DESKTOP_BUS,
  DESKTOP_PATH,
  raiseWithToken,
  requestActivationToken,
  senderPid,
} from "./desktop-bus.ts";

const PATH = "/computer/yore/Scripting";
const INTERFACE = "computer.yore.Scripting";
const PREFIX = "computer.yore.App.";
const DBUS = "org.freedesktop.DBus";
/** How long an app may take to start. */
const START_MS = 45_000;

/** The bus name of app `id`: one element, of the characters one may hold. */
export function appBusName(id: string): string {
  const element = id.replace(
    /[^A-Za-z0-9-]/g,
    (char) => `_${(char.codePointAt(0) ?? 0).toString(16)}_`,
  );
  return PREFIX + (/^[0-9]/.test(element) ? `_${element}` : element);
}

/** The program process `pid` runs, and the file tree it runs it from (a
 *  sandbox may have a file of its own at any path); "" for one that is gone.
 *  An upgrade under a running program marks its old file so. */
async function programOf(pid: number | "self"): Promise<string> {
  try {
    const [path, tree] = await Promise.all([
      readlink(`/proc/${String(pid)}/exe`),
      readlink(`/proc/${String(pid)}/ns/mnt`),
    ]);
    return `${tree} ${path.replace(/ \(deleted\)$/, "")}`;
  } catch {
    return "";
  }
}

/** Whether the program at the other end of `sender` is Yore's own. */
export async function isYoreProgram(
  bus: DBusConnection,
  sender: string | undefined,
): Promise<boolean> {
  const pid = await senderPid(bus, sender).catch(() => 0);
  if (pid <= 0) return false;
  const [theirs, ours] = await Promise.all([programOf(pid), programOf("self")]);
  return theirs !== "" && theirs === ours;
}

interface Answer {
  readonly ok: boolean;
  readonly value?: unknown;
  readonly code?: string;
  readonly message?: string;
}

const codeOf = (error: unknown): string | undefined => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : undefined;
};

/** Answers calls to app `id` until stopped. */
export async function serveScripting(
  bus: DBusConnection,
  id: string,
  options: {
    answer(call: RemoteAppCall): Promise<RemoteAppAnswer>;
    /** Whether a caller may ask at all (tests run no Yore). */
    readonly trusts?: (bus: DBusConnection, sender: string | undefined) => Promise<boolean>;
  },
): Promise<() => void> {
  const trusts = options.trusts ?? isYoreProgram;
  const run = async (
    request: string,
    bytes: DBusValue | undefined,
  ): Promise<[Answer, Uint8Array]> => {
    try {
      const { operation, args } = JSON.parse(request) as { operation?: unknown; args?: unknown };
      if (typeof operation !== "string" || !Array.isArray(args))
        throw new YoreError("The call says nothing", "BAD_ARGS");
      const given = bytes instanceof Uint8Array && bytes.length ? { bytes } : {};
      const answer = await options.answer({ operation, args, ...given });
      return [{ ok: true, value: answer.value ?? null }, answer.bytes ?? new Uint8Array()];
    } catch (error) {
      const code = codeOf(error);
      const message = error instanceof Error ? error.message : String(error);
      return [{ ok: false, message, ...(code ? { code } : {}) }, new Uint8Array()];
    }
  };
  const stop = bus.serve(PATH, [
    {
      name: INTERFACE,
      methods: {
        // The call, the bytes beside it, and leave to come forward ("").
        Call: {
          in: "says",
          out: "say",
          async call([request, bytes, token], { sender }) {
            if (!(await trusts(bus, sender)))
              throw new DBusError(
                `${DBUS}.Error.AccessDenied`,
                "Only Yore's own programs may control an app",
              );
            // Before the call: what it opens or asks is then seen.
            if (text(token)) await raiseWithToken(bus, text(token));
            const [answer, out] = await run(text(request), bytes);
            return [JSON.stringify(answer), out];
          },
        },
      },
    },
  ]);
  const name = appBusName(id);
  if (!(await bus.own(name))) {
    stop();
    throw new Error(`Another program answers for ${id}`);
  }
  return () => {
    bus.disown(name);
    stop();
  };
}

/** Tells the desktop's other programs what happens in this one, and hears it
 *  of them; returns how to tell, and the stop. */
export function shareScriptEvents(
  bus: DBusConnection,
  options: {
    heard(event: ScriptEvent): void;
    readonly trusts?: (bus: DBusConnection, sender: string | undefined) => Promise<boolean>;
  },
): { tell(event: ScriptEvent): void; stop(): void } {
  const trusts = options.trusts ?? isYoreProgram;
  /** Who has been heard from. A connection's own name is never another's. */
  const known = new Map<string, Promise<boolean>>();
  const stop = bus.subscribe({ interface: INTERFACE, member: "Event", path: PATH }, (message) => {
    const { sender, body = [] } = message;
    if (!sender || sender === bus.name) return;
    let trusted = known.get(sender);
    if (!trusted) {
      trusted = trusts(bus, sender);
      known.set(sender, trusted);
    }
    // In the order they came: each waits for the same answer.
    void trusted.then((yes) => {
      if (!yes) return;
      const [topic, payload, property] = body;
      try {
        options.heard({
          topic: text(topic),
          payload: JSON.parse(text(payload)),
          property: property === true,
        });
      } catch (error) {
        console.warn(`[scripting] “${text(topic)}” was not heard:`, error);
      }
    });
  });
  return {
    tell({ topic, payload, property }) {
      bus.emit(PATH, INTERFACE, "Event", {
        signature: "ssb",
        body: [topic, JSON.stringify(payload ?? null), property],
      });
    },
    stop,
  };
}

export interface ScriptEvent {
  readonly topic: string;
  readonly payload: unknown;
  readonly property: boolean;
}

export interface RemoteAppsOptions {
  readonly bus: () => Promise<DBusConnection>;
  readonly place: RemoteAppsHost["place"];
  /** Starts the app's program, telling it so when it is not to open a window. */
  start(id: string, told: boolean): Promise<void>;
  /** Leave to come forward, for the program asked; none: asked of the desktop. */
  readonly token?: () => string;
  readonly trusts?: (bus: DBusConnection, sender: string | undefined) => Promise<boolean>;
}

export function linuxRemoteApps(options: RemoteAppsOptions): RemoteAppsHost {
  const trusts = options.trusts ?? isYoreProgram;
  const onBus = async (bus: DBusConnection, member: string, name?: string) =>
    bus.call({
      destination: DBUS,
      path: "/org/freedesktop/DBus",
      interface: DBUS,
      member,
      ...(name === undefined ? {} : { signature: "s", body: [name] }),
    });
  /** The connection answering for `id`, when a Yore program is at it. */
  const peer = async (bus: DBusConnection, id: string): Promise<string | null> => {
    const owner = await onBus(bus, "GetNameOwner", appBusName(id)).then(
      ([name]) => text(name),
      () => "",
    );
    return owner && (await trusts(bus, owner)) ? owner : null;
  };
  /** The programs with a window: only the desktop knows of every one. */
  const shown = async (bus: DBusConnection): Promise<readonly string[]> => {
    const [ids] = await bus
      .call({
        destination: DESKTOP_BUS,
        path: DESKTOP_PATH,
        interface: DESKTOP_BUS,
        member: "Programs",
      })
      .catch((): DBusValue[] => []);
    return list(ids).map(text);
  };
  return {
    place: options.place,
    async running(ids) {
      const bus = await options.bus();
      const [[names], windowed] = await Promise.all([onBus(bus, "ListNames"), shown(bus)]);
      const held = new Set([...list(names).map(text), ...windowed.map(appBusName)]);
      return new Set(ids.filter((id) => held.has(appBusName(id))));
    },
    async start(id, told) {
      const bus = await options.bus();
      const wanted = appBusName(id);
      let stop = () => {};
      try {
        const answers = new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            reject(new YoreError(`${id} did not start`, "TIMEOUT"));
          }, START_MS);
          const unsubscribe = bus.subscribe(
            { sender: DBUS, interface: DBUS, member: "NameOwnerChanged" },
            ({ body = [] }) => {
              if (body[0] === wanted && text(body[2])) resolve();
            },
          );
          stop = () => {
            clearTimeout(timer);
            unsubscribe();
          };
        });
        answers.catch(() => {});
        await options.start(id, told);
        // It may have been there first.
        if (!(await peer(bus, id))) await answers;
      } finally {
        stop();
      }
    },
    async call(id, { operation, args, bytes }, forward) {
      const bus = await options.bus();
      const destination = await peer(bus, id);
      if (!destination) throw new RemoteAppGone(`${id} is not running`);
      const token = !forward ? "" : (options.token?.() ?? (await requestActivationToken(bus)));
      let body: readonly DBusValue[];
      try {
        body = await bus.call({
          destination,
          path: PATH,
          interface: INTERFACE,
          member: "Call",
          signature: "says",
          body: [JSON.stringify({ operation, args }), bytes ?? new Uint8Array(), token],
          // It may be waiting for the user.
          timeout: 0,
        });
      } catch (error) {
        // The bus answers for a program that went away.
        if (
          error instanceof DBusError &&
          /\.(NoReply|ServiceUnknown|NameHasNoOwner)$/.test(error.code)
        )
          throw new RemoteAppGone(`${id} quit before it answered`, { cause: error });
        throw error;
      }
      const answer = JSON.parse(text(body[0])) as Answer;
      if (!answer.ok) {
        const message = answer.message ?? "";
        throw answer.code ? new YoreError(message, answer.code) : new Error(message);
      }
      const out = body[1];
      return {
        value: answer.value,
        ...(out instanceof Uint8Array ? { bytes: out } : {}),
      };
    },
    async kill(id) {
      const bus = await options.bus();
      const destination = await peer(bus, id);
      const pid = destination ? await senderPid(bus, destination).catch(() => 0) : 0;
      if (number(pid) > 1) process.kill(pid, "SIGKILL");
    },
  };
}
