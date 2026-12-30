// Who may reach the listeners on this computer's virtual network: one table,
// read by every listener (services.ts) for every connection and datagram.
//
// A connection carries who opened it (`Opener`). A guest is whoever a machine's
// own network card brought in, and a neighbor whoever came in from YoreNet.
// What this computer opens itself says for whom: hostConnect() and
// hostUdpConnect() (vnet.ts) take the opener and the listener is told.
//
// Closed by default: a listener names its service, a service that is not in
// the table answers nobody, and neither does any service answer an opener that
// cannot be told. Adding a row or a name to one is a decision to review: say
// what that opener can do with the service.
//
// Not listeners of this kind, so not here: the gateway's DHCP and DNS, which
// serve the network itself.

/** Who opened a connection to this computer. */
export type Opener =
  /** A Linux or Machines guest, on the LAN with a network card of its own. */
  | "guest"
  /** The user's shell: Terminal and the Yore Shell, with curl, ssh and the rest. */
  | "terminal"
  /** The desktop itself: the SMB browser, DNS over TCP. */
  | "desktop"
  /** A page in Surf's Gecko engine. */
  | "browser"
  /** A program Wine or Executor runs, when it came with Yore or the user lets it
   *  use the network (sdk/system/emulated.ts). Any other has no network. */
  | "emulated"
  /** A Wren program that came with Yore (its Program's `shipped` mark). */
  | "shipped"
  /** Any other Wren program. */
  | "program"
  /** Another computer on YoreNet. */
  | "neighbor"
  /** Another computer on the Tailscale tailnet. */
  | "tailnet";

const ANSWERS = {
  // The published site; the web proxy decides what a neighbor sees of it.
  http: ["guest", "terminal", "browser", "neighbor", "tailnet"],
  https: ["guest", "terminal", "browser", "neighbor", "tailnet"],
  // Chat as the user (Buzz's bridges): Wallops, mIRC and AIM come in here.
  irc: ["guest", "terminal", "emulated"],
  oscar: ["guest", "terminal", "emulated"],
  // The user's mail.
  smtp: ["guest"],
  imap: ["guest"],
  // The user's files, and the folders of the neighbors.
  "9p": ["guest"],
  smb: ["guest"],
  // Opens apps, reads and sets the clipboard.
  ctl: ["guest"],
  // Connects on for whoever asks, as a guest.
  socks5: ["guest"],
  // Telnet and SSH, while the user shares the shell: on a Mac or Linux the real
  // one. Telnet has it as a favorite. No emulated program gets it, the PuTTY of
  // Berrrywine's catalog included.
  shell: ["guest", "terminal", "shipped"],
  // A port a program listens on itself (net/socket).
  program: ["guest", "terminal", "desktop", "browser", "emulated", "shipped", "program"],
} as const satisfies Record<string, readonly Opener[]>;

/** A service of the table. */
export type ServiceName = keyof typeof ANSWERS;

/** Whether `service` answers `opener`. A name that is not in the table and an
 *  opener that cannot be told are refused. */
export function answers(service: string | undefined, opener: Opener | null): boolean {
  if (service === undefined || opener === null || !Object.hasOwn(ANSWERS, service)) return false;
  const openers: readonly Opener[] = ANSWERS[service as ServiceName];
  return openers.includes(opener);
}

/** The table, for the test that states it. */
export const REACH: Readonly<Record<ServiceName, readonly Opener[]>> = ANSWERS;
