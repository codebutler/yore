// Sockets on the virtual network, as a program opens them: an outbound TCP or
// UDP connection from pc's address, or a listening service on it. The stack
// that carries them is the vnet service (sdk/system/vnet.ts — adapters, routes,
// DNS, the WAN uplink); this module is the library a program creates sockets
// through, so a program never imports the stack. System services that run
// inside the stack (shell-server, guest-ctl, the 9P server, the kernel's WASI
// net backend) keep importing sdk/system/vnet/internal directly: a service
// does not depend on a library above it. Wren's Socket is generated from it.
// Where the host has sockets of its own (the Linux apps), a program gets
// those, and is asked before it reaches anything that is not on the Internet
// (`local-network`): the user's own services trust whoever is this close.

/**
 * TCP and UDP on the desktop's virtual network: connect out to a host, or listen on a port.
 *
 * A connection carries bytes both ways; text is bytes too (a Wren String
 * is its bytes). Everything a program opens is closed when it ends. The
 * network must be on (Settings ▸ Network); without it, `connect` fails
 * with "vnet: network is down". This computer's own services (its mail, chat,
 * files and the like) are for its guests: a program is refused there. The
 * user is asked once whether a program may use the network, before it first
 * connects; when they said no, `connect` fails with an error.
 *
 * @example
 * ```wren
 * import "net/socket" for Socket
 * var server = Socket.listen(7007)
 * server.onConnection {|e|
 *   e.connection.onData {|d| e.connection.send("echo: " + d.bytes) }
 * }
 * var c = Socket.connect("127.0.0.1", 7007)
 * c.onData {|e| System.print(e.bytes) }
 * c.send("hi")
 * //> echo: hi
 * ```
 *
 * @wren-service
 */

import { socketHost, type HostDatagram } from "../platform/sockets.ts";
import { programSpec, type Program } from "../system/program/internal/program.ts";
import { checkProgramMay } from "../system/scripting/internal/permissions.ts";
import { checkMayUseNetwork } from "../system/scripting/internal/program-network.ts";
import { adaptByteStream, type HostSocket } from "../system/vnet/internal/host-socket.ts";
import type { Opener } from "../system/vnet/internal/reach.ts";
import {
  registerService,
  registerUdpService,
  type UdpServiceDatagram,
} from "../system/vnet/internal/services.ts";

/** The program's lifetime: what it opens closes when this aborts. */
export interface SocketOptions {
  /** Closes the socket when aborted (its program ended). */
  readonly signal?: AbortSignal;
  /** The program connecting (the caller supplies it): this computer's own
   *  services answer by it, and the user is asked once whether it may use the
   *  network. Without one it counts as any program, and nobody is asked. */
  readonly program?: Program;
}

/** How to listen on a port. */
export interface ListenOptions {
  /** What the port is, as the Network panel lists it ("port N" when absent). */
  readonly label?: string;
  /** Stops listening when aborted (its program ended). */
  readonly signal?: AbortSignal;
}

/** Bytes that arrived on a connection. */
export interface SocketData {
  /** The bytes. */
  readonly bytes: Uint8Array;
}

/** A connection closed. */
export interface SocketClose {
  /** Whether it closed because of an error rather than an orderly end. */
  readonly error: boolean;
}

/** A client connected to a listener. */
export interface SocketAccept {
  /** The new connection to it. */
  readonly connection: Connection;
}

/** A datagram that arrived on a UDP listener. */
export interface Datagram {
  /** The sender's address. */
  readonly host: string;
  /**
   * The sender's port.
   *
   * @wren-int
   */
  readonly port: number;
  /** The datagram's bytes. */
  readonly bytes: Uint8Array;
}

/** Who asks: only a program that came with Yore is told from the others. */
function openerFor(program: Program | undefined): Opener {
  return program && programSpec(program).shipped === true ? "shipped" : "program";
}

/** The stack, loaded on the first connect: importing Socket (every Wren VM's
 *  bindings do) must not pull the TCP/IP engine in. Listening needs only the
 *  service table, which the stack serves once it runs. */
const stack = () => import("../system/vnet.ts");

/** Closes `close` when `signal` aborts (at once when it already has). */
function closeWith(signal: AbortSignal | undefined, close: () => void): void {
  if (!signal) return;
  if (signal.aborted) close();
  else signal.addEventListener("abort", close, { once: true });
}

let makeConnection: (socket: HostSocket, signal?: AbortSignal) => Connection;

/**
 * A TCP connection (or a UDP one to a single host): send bytes, hear what arrives, close it.
 *
 * @example
 * ```wren
 * import "net/socket" for Socket
 * Socket.listen(7008).onConnection {|e| e.connection.close() }
 * var c = Socket.connect("127.0.0.1", 7008)
 * c.onClose {|e| System.print("closed, error: %(e.error)") }
 * //> closed, error: false
 * ```
 */
export class Connection {
  readonly #socket: HostSocket;
  readonly #onData: ((data: SocketData) => void)[] = [];
  readonly #onClose: ((close: SocketClose) => void)[] = [];
  /** Bytes that arrived before anything listened: the first `onData` gets them. */
  #early: Uint8Array[] | null = [];
  #open = true;
  /** How it closed, once it has: an `onClose` given later still hears it. */
  #closedWith: SocketClose | null = null;

  static {
    makeConnection = (socket, signal) => new Connection(socket, signal);
  }

  private constructor(socket: HostSocket, signal?: AbortSignal) {
    this.#socket = socket;
    socket.onData = (bytes) => {
      if (this.#early) this.#early.push(bytes);
      else for (const fn of this.#onData) fn({ bytes });
    };
    socket.onClose = (error) => {
      this.#ended(error);
    };
    closeWith(signal, () => {
      this.close();
    });
  }

  #ended(error: boolean): void {
    if (!this.#open) return;
    this.#open = false;
    this.#closedWith = { error };
    for (const fn of this.#onClose) fn({ error });
  }

  /** Whether it is still open. */
  get open(): boolean {
    return this.#open;
  }

  /** Sends `bytes` (nothing once it is closed). */
  send(bytes: Uint8Array): void {
    if (this.#open) this.#socket.send(bytes);
  }

  /** Closes it; `onClose` hears it once. */
  close(): void {
    if (!this.#open) return;
    this.#socket.close();
    this.#ended(false);
  }

  /**
   * Bytes arrived.
   *
   * Bytes that came before the first handler was given are handed to it,
   * so a server that attaches its handler when a client connects misses
   * nothing the client sent at once.
   */
  onData(handler: (data: SocketData) => void): void {
    this.#onData.push(handler);
    const early = this.#early;
    this.#early = null;
    for (const bytes of early ?? []) handler({ bytes });
  }

  /**
   * It closed: this side, the other side, or an error.
   *
   * A handler given after it closed hears the close at once.
   */
  onClose(handler: (close: SocketClose) => void): void {
    this.#onClose.push(handler);
    if (this.#closedWith) handler(this.#closedWith);
  }
}

let makeListener: (port: number, options: ListenOptions) => Listener;

/**
 * A TCP port this program listens on: each client that connects is a `Connection`.
 *
 * @example
 * ```wren
 * import "net/socket" for Socket
 * var server = Socket.listen(7009)
 * System.print(server.port) //> 7009
 * server.close()
 * System.print(server.listening) //> false
 * ```
 */
export class Listener {
  readonly #port: number;
  readonly #unregister: () => void;
  readonly #onConnection: ((accept: SocketAccept) => void)[] = [];
  readonly #signal: AbortSignal | undefined;
  #listening = true;

  static {
    makeListener = (port, options) => new Listener(port, options);
  }

  private constructor(port: number, options: ListenOptions) {
    this.#port = port;
    this.#signal = options.signal;
    const accept = (socket: HostSocket) => {
      const connection = makeConnection(socket, this.#signal);
      for (const fn of this.#onConnection) fn({ connection });
    };
    this.#unregister =
      socketHost()?.listen(port, accept) ??
      registerService({
        port,
        label: options.label ?? "",
        service: "program",
        onConnection: (conn) => {
          accept(adaptByteStream(conn));
        },
      }).unregister;
    closeWith(options.signal, () => {
      this.close();
    });
  }

  /**
   * The port.
   *
   * @wren-int
   */
  get port(): number {
    return this.#port;
  }

  /** Whether it still listens. */
  get listening(): boolean {
    return this.#listening;
  }

  /** Stops listening (connections already made stay open). */
  close(): void {
    if (!this.#listening) return;
    this.#listening = false;
    this.#unregister();
  }

  /** A client connected. */
  onConnection(handler: (accept: SocketAccept) => void): void {
    this.#onConnection.push(handler);
  }
}

let makeUdpListener: (port: number, options: ListenOptions) => UdpListener;

/**
 * A UDP port this program listens on: hear datagrams and answer them.
 *
 * @example
 * ```wren
 * import "net/socket" for Socket
 * var server = Socket.listenUdp(7010)
 * server.onDatagram {|e| server.send(e.host, e.port, "pong") }
 * System.print(server.port) //> 7010
 * ```
 */
export class UdpListener {
  readonly #port: number;
  readonly #unregister: () => void;
  readonly #onDatagram: ((datagram: Datagram) => void)[] = [];
  /** The last datagram's reply path by sender: a send to it answers through the same socket. */
  readonly #replies = new Map<string, (bytes: Uint8Array) => Promise<void>>();
  #listening = true;

  static {
    makeUdpListener = (port, options) => new UdpListener(port, options);
  }

  private constructor(port: number, options: ListenOptions) {
    this.#port = port;
    const hear = (d: HostDatagram | UdpServiceDatagram) => {
      this.#replies.set(`${d.host}:${String(d.port)}`, (bytes) => d.reply(bytes));
      for (const fn of this.#onDatagram) fn({ host: d.host, port: d.port, bytes: d.data });
    };
    this.#unregister =
      socketHost()?.listenUdp(port, hear) ??
      registerUdpService({
        port,
        label: options.label ?? "",
        service: "program",
        onDatagram: hear,
      }).unregister;
    closeWith(options.signal, () => {
      this.close();
    });
  }

  /**
   * The port.
   *
   * @wren-int
   */
  get port(): number {
    return this.#port;
  }

  /** Whether it still listens. */
  get listening(): boolean {
    return this.#listening;
  }

  /**
   * Sends `bytes` to `host`:`port` from this port.
   *
   * Only a sender this listener has heard from can be answered: UDP
   * replies go back through the socket the datagram came in on.
   *
   * @wren-int port
   */
  async send(host: string, port: number, bytes: Uint8Array): Promise<void> {
    if (!this.#listening) return;
    const reply = this.#replies.get(`${host}:${String(port)}`);
    if (!reply)
      throw new Error(
        `Socket: ${host}:${String(port)} has not sent to port ${String(this.#port)}.`,
      );
    await reply(bytes);
  }

  /** Stops listening. */
  close(): void {
    if (!this.#listening) return;
    this.#listening = false;
    this.#replies.clear();
    this.#unregister();
  }

  /** A datagram arrived. */
  onDatagram(handler: (datagram: Datagram) => void): void {
    this.#onDatagram.push(handler);
  }
}

/**
 * Connects to `host` (a name or an address) on TCP `port`.
 *
 * Fails when the network is down, the name does not resolve or nothing
 * answers in time. Where Yore runs on a computer of its own, a program is
 * asked once before it reaches this computer's programs or the devices on
 * its network.
 *
 * @wren-int port
 */
export async function connect(
  host: string,
  port: number,
  options: SocketOptions = {},
): Promise<Connection> {
  await checkMayUseNetwork(options.program);
  const own = socketHost();
  const socket = own
    ? await own.connect(host, port, () => checkProgramMay(options.program, "local-network"))
    : await (await stack()).hostConnect(host, port, openerFor(options.program));
  return makeConnection(socket, options.signal);
}

/**
 * Opens a UDP connection to `host`:`port`: each `send` is one datagram, and each datagram back is one `onData`.
 *
 * @wren-int port
 */
export async function connectUdp(
  host: string,
  port: number,
  options: SocketOptions = {},
): Promise<Connection> {
  await checkMayUseNetwork(options.program);
  const own = socketHost();
  const socket = own
    ? await own.connectUdp(host, port, () => checkProgramMay(options.program, "local-network"))
    : await (await stack()).hostUdpConnect(host, port, openerFor(options.program));
  return makeConnection(socket, options.signal);
}

/**
 * Listens on TCP `port` of this desktop's address, for this computer and its guests; other computers on YoreNet cannot connect.
 *
 * @wren-int port
 */
export function listen(port: number, options: ListenOptions = {}): Listener {
  return makeListener(port, options);
}

/**
 * Listens on UDP `port` of this desktop's address, for this computer and its guests; other computers on YoreNet cannot reach it.
 *
 * @wren-int port
 */
export function listenUdp(port: number, options: ListenOptions = {}): UdpListener {
  return makeUdpListener(port, options);
}
