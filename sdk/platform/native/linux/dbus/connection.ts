// A connection to a D-Bus: calls to other programs' objects, their signals,
// and objects of our own under a name others can find.
import { closeSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { promiseFrom } from "../../../../std/promise.ts";
import {
  encodeMessage,
  MAY_ASK,
  MESSAGE,
  messageStream,
  NO_REPLY,
  splitSignature,
  Variant,
  type DBusMessage,
  type DBusValue,
} from "./wire.ts";

const BUS = "org.freedesktop.DBus";
const BUS_PATH = "/org/freedesktop/DBus";
const CALL_TIMEOUT_MS = 25_000;

/** A socket that keeps the open files that come over it (files.ts). */
export interface FileSocket {
  readonly socket: Socket;
  /** The next of them, the reader's to close; null when there is none. */
  take(): number | null;
  /** Sends `file`, and closes it, with byte `at` of all that is written to the
   *  socket: the first of a message, and one file for each. It is said before that
   *  byte is written. */
  give(file: number, at: number): void;
}

/** What another program answered with instead of a result. */
export class DBusError extends Error {
  override name = "DBusError";
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message || code);
  }
}

export interface DBusCall {
  readonly destination: string;
  readonly path: string;
  readonly interface: string;
  readonly member: string;
  /** The arguments' types, and the arguments. */
  readonly signature?: string;
  readonly body?: readonly DBusValue[];
  /** How long to wait for the answer: 0 for as long as it takes (one the
   *  user gives). */
  readonly timeout?: number;
  /** The user may be asked for a password first. */
  readonly interactive?: boolean;
}

export interface DBusMatch {
  /** The program it must come from, by either of its names. */
  readonly sender?: string;
  readonly path?: string;
  /** Any object at or under this path. */
  readonly pathNamespace?: string;
  readonly interface: string;
  readonly member?: string;
}

export interface DBusAnswer {
  readonly signature: string;
  readonly body: readonly DBusValue[];
}

/** An answer, and the open file that goes with it. */
interface SentAnswer extends DBusAnswer {
  readonly file?: number;
}

/** In a message an `h` is the place of its file among those that come with it. */
function withFile(signature: string, body: readonly DBusValue[]): SentAnswer {
  const at = splitSignature(signature).indexOf("h");
  const file = body[at];
  return typeof file === "number"
    ? { signature, body: body.map((each, place) => (place === at ? 0 : each)), file }
    : { signature, body };
}

export interface DBusProperty {
  readonly signature: string;
  read(): DBusValue;
  write?(value: DBusValue): void;
}

/** One interface of an object of ours. */
export interface DBusInterface {
  readonly name: string;
  readonly methods?: Readonly<
    Record<
      string,
      {
        /** The types it takes, and gives. For an `h`, one at most, it gives the
         *  number of an open file, which is closed once it is sent. */
        readonly in: string;
        readonly out: string;
        call(
          args: readonly DBusValue[],
          message: DBusMessage,
        ): readonly DBusValue[] | undefined | Promise<readonly DBusValue[] | undefined>;
      }
    >
  >;
  readonly properties?: Readonly<Record<string, DBusProperty>>;
  readonly signals?: Readonly<Record<string, string>>;
}

export interface DBusConnection {
  /** Our own name on the bus (`:1.42`). */
  readonly name: string;
  call(call: DBusCall): Promise<readonly DBusValue[]>;
  /** Hears the signals that match; returns its stop. */
  subscribe(match: DBusMatch, listener: (message: DBusMessage) => void): () => void;
  /** `to`: the one connection that hears it; else everybody who listens. */
  emit(path: string, iface: string, member: string, answer?: DBusAnswer, to?: string): void;
  /** Answers calls to `path`; returns its stop. */
  serve(path: string, interfaces: readonly DBusInterface[]): () => void;
  /** Takes a well-known name. False when another program has it. */
  own(name: string): Promise<boolean>;
  /** Gives a name up, for another program to take. */
  disown(name: string): void;
  /** Runs once when the connection is lost (never after `close`). */
  onLost(listener: () => void): void;
  close(): void;
}

/** The first address of a bus address list that names a socket. */
export function socketPath(address: string): string {
  for (const each of address.split(";")) {
    const [transport, rest = ""] = each.split(":", 2);
    if (transport !== "unix") continue;
    for (const pair of rest.split(",")) {
      const [key, value = ""] = pair.split("=", 2);
      const plain = decodeURIComponent(value);
      if (key === "path") return plain;
      if (key === "abstract") return `\0${plain}`;
    }
  }
  throw new Error(`No socket in the D-Bus address "${address}"`);
}

export function sessionBusAddress(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const given = environment["DBUS_SESSION_BUS_ADDRESS"];
  if (given) return given;
  const runtime = environment["XDG_RUNTIME_DIR"];
  if (!runtime) throw new Error("There is no session bus here");
  return `unix:path=${runtime}/bus`;
}

export function systemBusAddress(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): string {
  return environment["DBUS_SYSTEM_BUS_ADDRESS"] ?? "unix:path=/run/dbus/system_bus_socket";
}

/** Opens a bus, the session's unless `address` names another. Outside a login
 *  session that one has no address: the promise says so, never a throw. */
export const openBus = (
  address: () => string = sessionBusAddress,
  connectTo: (address: string) => Promise<DBusConnection> = connectDBus,
): Promise<DBusConnection> => promiseFrom(() => connectTo(address()));

function rule(match: DBusMatch): string {
  const parts = [`type='signal'`, `interface='${match.interface}'`];
  if (match.sender) parts.push(`sender='${match.sender}'`);
  if (match.path) parts.push(`path='${match.path}'`);
  if (match.pathNamespace) parts.push(`path_namespace='${match.pathNamespace}'`);
  if (match.member) parts.push(`member='${match.member}'`);
  return parts.join(",");
}

/** Says who we are over a socket: the bus checks it with the kernel. With
 *  `files` it is asked for the open files that come with messages, too: it
 *  gives them to nobody who did not. */
function authenticate(
  socket: Socket,
  uid: number,
  files: boolean,
  write: (text: string) => void,
): Promise<{ socket: Socket; rest: Uint8Array }> {
  return new Promise((resolve, reject) => {
    let heard = Buffer.alloc(0);
    socket.once("error", reject);
    const greet = () => {
      write(`\0AUTH EXTERNAL ${Buffer.from(String(uid)).toString("hex")}\r\n`);
    };
    if (socket.connecting) socket.once("connect", greet);
    else greet();
    let isAsking = files;
    const listen = (bytes: Buffer) => {
      heard = Buffer.concat([heard, bytes]);
      const end = heard.indexOf("\r\n");
      if (end < 0) return;
      const line = heard.subarray(0, end).toString();
      const isIn = line.startsWith("OK ");
      if (isIn && isAsking) {
        isAsking = false;
        heard = heard.subarray(end + 2);
        write("NEGOTIATE_UNIX_FD\r\n");
        return;
      }
      socket.off("data", listen);
      socket.off("error", reject);
      if (!(files ? line === "AGREE_UNIX_FD" : isIn)) {
        socket.destroy();
        reject(new Error(`The D-Bus refused the connection: ${line}`));
        return;
      }
      write("BEGIN\r\n");
      resolve({ socket, rest: heard.subarray(end + 2) });
    };
    socket.on("data", listen);
  });
}

const asText = (value: DBusValue | undefined) => (typeof value === "string" ? value : "");
const escapeXml = (text: string) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;");

function introspection(interfaces: readonly DBusInterface[], children: readonly string[]): string {
  const args = (signature: string, direction: string) =>
    signature ? `<arg type="${escapeXml(signature)}" direction="${direction}"/>` : "";
  const body = interfaces.map((each) => {
    const methods = Object.entries(each.methods ?? {}).map(
      ([name, method]) =>
        `<method name="${name}">${args(method.in, "in")}${args(method.out, "out")}</method>`,
    );
    const properties = Object.entries(each.properties ?? {}).map(
      ([name, property]) =>
        `<property name="${name}" type="${property.signature}" access="${property.write ? "readwrite" : "read"}"/>`,
    );
    const signals = Object.entries(each.signals ?? {}).map(
      ([name, signature]) =>
        `<signal name="${name}">${signature ? `<arg type="${signature}"/>` : ""}</signal>`,
    );
    return `<interface name="${each.name}">${[...methods, ...properties, ...signals].join("")}</interface>`;
  });
  return `<node>${body.join("")}${children.map((name) => `<node name="${name}"/>`).join("")}</node>`;
}

/** `files` opens the socket of a connection whose calls may bring open files, and
 *  be answered with some: a method finds them in its message (`files`), and they
 *  are closed when it has answered. */
export async function connectDBus(
  address: string,
  files?: (path: string) => FileSocket,
): Promise<DBusConnection> {
  const path = socketPath(address);
  const opened = files?.(path) ?? { socket: connect({ path }), take: () => null, give: null };
  /** How much was written, which says where a file goes. */
  let written = 0;
  const write = (bytes: string | Uint8Array) => {
    written += typeof bytes === "string" ? Buffer.byteLength(bytes) : bytes.length;
    opened.socket.write(bytes);
  };
  const { socket, rest } = await authenticate(
    opened.socket,
    process.getuid?.() ?? 0,
    files !== undefined,
    write,
  );
  let serial = 0;
  let name = "";
  let closed = false;
  const waiting = new Map<
    number,
    { resolve(body: readonly DBusValue[]): void; reject(error: Error): void }
  >();
  const subscriptions = new Set<{ match: DBusMatch; listener(message: DBusMessage): void }>();
  /** Who has each well-known name a subscription listens to. The bus checks a
   *  match rule's sender only for signals sent to everyone: one addressed to
   *  this connection, or let in by another rule, comes from anybody. */
  const senders = new Map<string, { owner: string; uses: number }>();
  const objects = new Map<string, readonly DBusInterface[]>();
  const lost = new Set<() => void>();

  const next = () => (serial = (serial % 0xffff_ffff) + 1);
  /** `file` goes with it, and is closed whatever becomes of it. */
  const send = (message: Omit<DBusMessage, "serial">, file?: number): number => {
    let kept = file;
    try {
      const own = next();
      const count = file === undefined ? {} : { fileCount: 1 };
      const bytes = encodeMessage({ ...message, ...count, serial: own });
      if (closed) throw new Error("The D-Bus connection is closed");
      if (kept !== undefined) {
        if (!opened.give) throw new Error("This D-Bus connection takes no open files");
        const given = kept;
        kept = undefined;
        opened.give(given, written);
      }
      write(bytes);
      return own;
    } finally {
      if (kept !== undefined) closeSync(kept);
    }
  };

  const call = (request: DBusCall): Promise<readonly DBusValue[]> =>
    new Promise((resolve, reject) => {
      const { timeout = CALL_TIMEOUT_MS, interactive = false, ...message } = request;
      const own = send({
        ...message,
        type: MESSAGE.call,
        ...(interactive ? { flags: MAY_ASK } : {}),
      });
      const timer = timeout
        ? setTimeout(() => {
            waiting.delete(own);
            reject(
              new DBusError(
                "org.freedesktop.DBus.Error.NoReply",
                `${request.interface}.${request.member} did not answer`,
              ),
            );
          }, timeout)
        : undefined;
      waiting.set(own, {
        resolve(body) {
          clearTimeout(timer);
          resolve(body);
        },
        reject(error) {
          clearTimeout(timer);
          reject(error);
        },
      });
    });

  const bus = (member: string, signature = "", body: readonly DBusValue[] = []) =>
    call({ destination: BUS, path: BUS_PATH, interface: BUS, member, signature, body });

  /** What answers a call to an object of ours. */
  async function answer(message: DBusMessage): Promise<SentAnswer> {
    const { path = "/", member = "", body = [] } = message;
    const unknown = (what: string) =>
      new DBusError(`org.freedesktop.DBus.Error.Unknown${what}`, `No ${member} at ${path}`);
    if (message.interface === "org.freedesktop.DBus.Peer") {
      if (member === "Ping") return { signature: "", body: [] };
      throw unknown("Method");
    }
    const interfaces = objects.get(path);
    if (message.interface === "org.freedesktop.DBus.Introspectable") {
      const under = path === "/" ? "/" : `${path}/`;
      const children = [...objects.keys()]
        .filter((each) => each !== path && each.startsWith(under))
        .map((each) => each.slice(under.length).split("/")[0] ?? "");
      return {
        signature: "s",
        body: [introspection(interfaces ?? [], [...new Set(children)])],
      };
    }
    if (!interfaces) throw unknown("Object");
    if (message.interface === "org.freedesktop.DBus.Properties") {
      const properties = interfaces.find((each) => each.name === body[0])?.properties ?? {};
      if (member === "GetAll")
        return {
          signature: "a{sv}",
          body: [
            new Map(
              Object.entries(properties).map(([key, property]) => [
                key,
                new Variant(property.signature, property.read()),
              ]),
            ),
          ],
        };
      const property = properties[asText(body[1])];
      if (!property) throw unknown("Property");
      if (member === "Get")
        return { signature: "v", body: [new Variant(property.signature, property.read())] };
      const value = body[2];
      if (member !== "Set" || !property.write || !(value instanceof Variant))
        throw new DBusError(
          "org.freedesktop.DBus.Error.PropertyReadOnly",
          `${asText(body[1])} cannot be set`,
        );
      property.write(value.value);
      return { signature: "", body: [] };
    }
    const method = interfaces.find(
      (each) =>
        (message.interface === undefined || each.name === message.interface) &&
        each.methods?.[member],
    )?.methods?.[member];
    if (!method) throw unknown("Method");
    if ((message.signature ?? "") !== method.in)
      throw new DBusError(
        "org.freedesktop.DBus.Error.InvalidArgs",
        `${member} takes "${method.in}", not "${message.signature ?? ""}"`,
      );
    return withFile(method.out, (await method.call(body, message)) ?? []);
  }

  const serveCall = async (message: DBusMessage) => {
    const reply = {
      flags: NO_REPLY,
      replySerial: message.serial,
      ...(message.sender ? { destination: message.sender } : {}),
    };
    const wanted = !((message.flags ?? 0) & NO_REPLY);
    try {
      const { file, ...result } = await answer(message);
      if (wanted && !closed) send({ ...reply, ...result, type: MESSAGE.reply }, file);
      else if (file !== undefined) closeSync(file);
    } catch (error) {
      if (!(error instanceof DBusError))
        console.error(`[dbus] ${message.interface ?? ""}.${message.member ?? ""} failed`, error);
      if (!wanted || closed) return;
      send({
        ...reply,
        type: MESSAGE.error,
        error: error instanceof DBusError ? error.code : "org.freedesktop.DBus.Error.Failed",
        signature: "s",
        body: [error instanceof Error ? error.message : String(error)],
      });
    }
  };

  const ownerRule = (wanted: string) =>
    `type='signal',sender='${BUS}',interface='${BUS}',member='NameOwnerChanged',arg0='${wanted}'`;
  /** Learns who has `wanted` while something listens to it; returns its stop. */
  const followSender = (wanted: string): (() => void) => {
    // The bus's own name, and a connection's (`:1.42`), are never another's.
    if (wanted === BUS || wanted.startsWith(":")) return () => {};
    let held = senders.get(wanted);
    if (!held) {
      const made = (held = { owner: "", uses: 0 });
      senders.set(wanted, made);
      bus("AddMatch", "s", [ownerRule(wanted)]).catch(() => {});
      if (!closed) {
        // Asked before whatever is asked of the service next, and known as the
        // answer is read: a signal of the service's may come right behind it.
        const asked = send({
          type: MESSAGE.call,
          destination: BUS,
          path: BUS_PATH,
          interface: BUS,
          member: "GetNameOwner",
          signature: "s",
          body: [wanted],
        });
        waiting.set(asked, {
          resolve([owner]) {
            made.owner = asText(owner);
          },
          // Nobody has it yet: the bus says when somebody does.
          reject() {},
        });
      }
    }
    held.uses++;
    return () => {
      if (--held.uses > 0) return;
      senders.delete(wanted);
      if (!closed) bus("RemoveMatch", "s", [ownerRule(wanted)]).catch(() => {});
    };
  };

  const matches = (match: DBusMatch, message: DBusMessage) =>
    match.interface === message.interface &&
    (match.sender === undefined ||
      message.sender === (senders.get(match.sender)?.owner ?? match.sender)) &&
    (match.member === undefined || match.member === message.member) &&
    (match.path === undefined || match.path === message.path) &&
    (match.pathNamespace === undefined ||
      message.path === match.pathNamespace ||
      message.path?.startsWith(`${match.pathNamespace}/`));

  /** The files that came with `message`. */
  const filesOf = ({ fileCount = 0 }: DBusMessage): number[] => {
    const taken: number[] = [];
    for (let file; taken.length < fileCount && (file = opened.take()) !== null; ) taken.push(file);
    return taken;
  };
  const hear = (heard: DBusMessage) => {
    const files = filesOf(heard);
    const closeFiles = () => {
      for (const file of files) closeSync(file);
    };
    const message = files.length ? { ...heard, files } : heard;
    if (message.type === MESSAGE.call) {
      void serveCall(message).finally(closeFiles);
      return;
    }
    closeFiles();
    if (message.type === MESSAGE.signal) {
      if (message.sender === BUS && message.member === "NameOwnerChanged") {
        const changed = senders.get(asText(message.body?.[0]));
        if (changed) changed.owner = asText(message.body?.[2]);
      }
      for (const held of subscriptions)
        if (matches(held.match, message))
          try {
            held.listener(message);
          } catch (error) {
            console.error(`[dbus] a listener of ${held.match.interface} failed`, error);
          }
      return;
    }
    const call = waiting.get(message.replySerial ?? 0);
    if (!call) return;
    waiting.delete(message.replySerial ?? 0);
    if (message.type === MESSAGE.reply) call.resolve(message.body ?? []);
    else call.reject(new DBusError(message.error ?? "unknown", asText(message.body?.[0])));
  };

  const receive = messageStream(hear);

  const end = (error: Error) => {
    if (closed) return;
    closed = true;
    for (const each of waiting.values()) each.reject(error);
    waiting.clear();
    for (const listener of lost) listener();
  };
  socket.on("data", (bytes: Buffer) => {
    try {
      receive(bytes);
    } catch (error) {
      // What follows a message that cannot be read is not one either.
      console.error("[dbus] the connection made no sense and was closed", error);
      socket.destroy();
      end(error instanceof Error ? error : new Error(String(error)));
    }
  });
  socket.on("error", end);
  socket.on("close", () => {
    end(new Error("The D-Bus connection was lost"));
  });
  if (rest.length) receive(rest);
  name = asText((await bus("Hello"))[0]);

  return {
    get name() {
      return name;
    },
    call,
    subscribe(match, listener) {
      const entry = { match, listener };
      subscriptions.add(entry);
      const unfollow = match.sender === undefined ? () => {} : followSender(match.sender);
      const wanted = rule(match);
      bus("AddMatch", "s", [wanted]).catch((error: unknown) => {
        if (!closed) console.warn(`[dbus] ${wanted} is not heard`, error);
      });
      return () => {
        if (!subscriptions.delete(entry)) return;
        unfollow();
        if (!closed) bus("RemoveMatch", "s", [wanted]).catch(() => {});
      };
    },
    emit(path, iface, member, body = { signature: "", body: [] }, to) {
      const whom = to === undefined ? {} : { destination: to };
      if (!closed) send({ type: MESSAGE.signal, path, interface: iface, member, ...whom, ...body });
    },
    serve(path, interfaces) {
      if (objects.has(path)) throw new Error(`${path} is already served`);
      objects.set(path, interfaces);
      return () => {
        if (objects.get(path) === interfaces) objects.delete(path);
      };
    },
    async own(wanted) {
      // 4: do not wait in line for it.
      const [result] = await bus("RequestName", "su", [wanted, 4]);
      return result === 1 || result === 4;
    },
    disown(wanted) {
      if (!closed) bus("ReleaseName", "s", [wanted]).catch(() => {});
    },
    onLost(listener) {
      lost.add(listener);
    },
    close() {
      lost.clear();
      end(new Error("The D-Bus connection was closed"));
      socket.end();
    },
  };
}
