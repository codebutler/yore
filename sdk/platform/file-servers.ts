// Folders of other computers that share files the way every system knows
// (Windows, Samba, a NAS), and of phones and cameras on a cable, as folders of
// this one. Bound where Yore runs on a
// computer whose programs can work in them (Linux); elsewhere there are none.
// (YoreNet's neighbors are another thing: neighbors/.)

/** How a server is spoken to, with the port it has if none is
 *  said, and what a user knows it by. */
export const SERVER_KINDS = {
  smb: { port: 445, word: "Windows sharing" },
  sftp: { port: 22, word: "SSH" },
  davs: { port: 443, word: "Web folder" },
  dav: { port: 80, word: "Web folder, not encrypted" },
} as const;
export type ServerKind = keyof typeof SERVER_KINDS;

export interface ServerAddress {
  readonly kind: ServerKind;
  readonly host: string;
  readonly port: number;
  /** The folder there, without a "/" at either end; "" for none said, or for
   *  the top of a server that has one. */
  readonly folder: string;
  /** "" where the address names nobody. */
  readonly user: string;
}

const isKind = (word: string): word is ServerKind => Object.hasOwn(SERVER_KINDS, word);

const ALSO: Readonly<Record<string, ServerKind>> = {
  ssh: "sftp",
  https: "davs",
  webdavs: "davs",
  http: "dav",
  webdav: "dav",
};

/** What somebody typed (`smb://nas/photos`, `\\nas\photos`, `nas`), or null
 *  when it is no server's address. */
export function parseServerAddress(typed: string): ServerAddress | null {
  const words = typed.trim().replaceAll("\\", "/").replace(/^\/\//, "smb://");
  const [, scheme = "smb", rest = ""] = /^(?:([a-z][a-z0-9+.-]*):\/\/)?(.*)$/i.exec(words) ?? [];
  // Some are written another way, too.
  const kind = ALSO[scheme.toLowerCase()] ?? scheme.toLowerCase();
  if (!isKind(kind)) return null;
  const [, user = "", host = "", port = "", path = ""] =
    /^(?:([^/@]*)@)?(\[[0-9a-f:.]+\]|[^/:@\s]+)(?::(\d{1,5}))?(?:\/(.*))?$/i.exec(rest) ?? [];
  const number = port ? Number(port) : SERVER_KINDS[kind].port;
  if (!host || number < 1 || number > 65535) return null;
  const parts = path.split("/").filter(Boolean);
  try {
    const folder = parts.map(decodeURIComponent);
    if (
      folder.some(
        (each) => each === "." || each === ".." || each.includes("/") || each.includes("\0"),
      )
    )
      return null;
    return {
      kind,
      host: host.toLowerCase(),
      port: number,
      folder: folder.join("/"),
      // `ada:secret@` puts a password where everybody sees it: it is not taken.
      user: decodeURIComponent(user.split(":")[0] ?? ""),
    };
  } catch {
    // A "%" that says nothing.
    return null;
  }
}

/** The one way an address is written; without the user, who is kept beside
 *  it. */
export function writeServerAddress({ kind, host, port, folder }: ServerAddress): string {
  const at = port === SERVER_KINDS[kind].port ? host : `${host}:${String(port)}`;
  const path = folder.split("/").map(encodeURIComponent).join("/");
  return `${kind}://${at}${path ? `/${path}` : ""}`;
}

/** What a user knows it by. */
export function serverLabel({ host, folder }: Pick<ServerAddress, "host" | "folder">): string {
  const name = folder.slice(folder.lastIndexOf("/") + 1);
  return name ? `${name} on ${host}` : host;
}

export interface FileServer {
  /** Its address; of a device, what tells it apart. */
  readonly id: string;
  /** "device": a phone or a camera, there for as long as it is plugged in. */
  readonly what: "server" | "device";
  readonly label: string;
  /** Who it was last opened as; "" as a guest. */
  readonly user: string;
  /** "lost": it is a folder here, and the server does not answer. "closing":
   *  it is none any more, and what was open in it is still being sent. */
  readonly state: "off" | "connecting" | "on" | "lost" | "closing";
  /** The folder it is, while it is one. */
  readonly path: string | null;
}

/** One that says on the network that it is there. */
export interface FoundServer {
  /** What it calls itself. */
  readonly name: string;
  readonly kind: ServerKind;
  /** Its address, with none of its folders. */
  readonly address: string;
}

export interface ServerLogin {
  readonly user: string;
  readonly password: string;
  /** Has the keyring keep the password. */
  readonly remember: boolean;
  /** The fingerprint of a server nobody here was on before, which the user
   *  has said yes to. */
  readonly trust?: string;
}

/** The code of a refusal because nobody here was on that server before. The
 *  message is the fingerprint of its key, for the user to say yes to
 *  (`ServerLogin.trust`). */
export const UNKNOWN_SERVER = "EUNKNOWNSERVER";

export interface FileServersHost {
  /** Those the user connected to and did not forget, and what is plugged in. */
  read(): readonly FileServer[];
  subscribe(listener: () => void): () => void;
  /** Tells `listener` of the servers on this network until the returned function
   *  runs. */
  look(listener: (found: readonly FoundServer[]) => void): () => void;
  /** The folders the server at `address` has for `login`; as a guest without
   *  one. */
  folders(address: string, login: ServerLogin | null): Promise<readonly string[]>;
  /** Resolves with the folder it is here. Without a `login` it is asked with
   *  the password that is kept, or as a guest. Rejects with the code EACCES
   *  when the server wants another name or password. */
  connect(address: string, login: ServerLogin | null): Promise<string>;
  /** Has what is plugged in looked for once more. */
  lookForDevices(): Promise<void>;
  /** Resolves once all that was open in it is sent. Rejects with EBUSY while a
   *  program works in it. */
  disconnect(id: string): Promise<void>;
  /** Takes it off the list, and its password out of the keyring. */
  forget(id: string): Promise<void>;
}

let current: FileServersHost | null = null;

export function bindFileServersHost(host: FileServersHost): () => void {
  if (current) throw new Error("The file servers are already bound");
  current = host;
  return () => {
    if (current === host) current = null;
  };
}

export const fileServersHost = (): FileServersHost | null => current;
