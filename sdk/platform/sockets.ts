// Sockets of the computer Yore runs on. A host that has them binds them (the
// Linux apps): `Socket` (sdk/net/socket.ts) then opens real connections. In a
// browser, which has none, it uses the desktop's own TCP/IP stack
// (sdk/system/vnet.ts), and asks `socketHost()` which it is.

/** One open connection, TCP or UDP to a single host. */
export interface HostSocket {
  send(bytes: Uint8Array): void;
  /** Nothing more is sent from here. What the other side sends still comes.
   *  `moved` hears each time that some of what was sent before has gone out. */
  end?(moved?: () => void): void;
  close(): void;
  /** What came before this was set is handed over then. */
  onData: ((bytes: Uint8Array) => void) | null;
  /** The other side closed. */
  onClose: ((error: boolean) => void) | null;
}

export interface HostDatagram {
  readonly host: string;
  readonly port: number;
  readonly data: Uint8Array;
  /** Answers the sender through the port it wrote to. */
  reply(bytes: Uint8Array): Promise<void>;
}

/** Asked before a connection to an address that is not on the Internet (this
 *  computer, the local network): it rejects to refuse. The connection then
 *  goes to the very address that was looked at. */
export type LocalReach = () => Promise<void>;

export interface SocketHost {
  connect(host: string, port: number, mayReachLocal?: LocalReach): Promise<HostSocket>;
  connectUdp(host: string, port: number, mayReachLocal?: LocalReach): Promise<HostSocket>;
  /** A web request, asked about like a connection, at each redirect. */
  fetch(url: string, init: RequestInit, mayReachLocal: LocalReach): Promise<Response>;
  /** Listens until the returned function is called. Throws when the port
   *  cannot be had. */
  listen(port: number, onConnection: (socket: HostSocket) => void): () => void;
  listenUdp(port: number, onDatagram: (datagram: HostDatagram) => void): () => void;
}

let current: SocketHost | null = null;

export function bindSocketHost(host: SocketHost): () => void {
  if (current) throw new Error("Sockets are already bound");
  current = host;
  return () => {
    if (current === host) current = null;
  };
}

/** The computer's sockets, or null where there are none (a browser). */
export function socketHost(): SocketHost | null {
  return current;
}
