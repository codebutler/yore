// A folder that a server shares over SMB (Windows, Samba, a NAS), as files.
import { randomUUID } from "node:crypto";
import type {
  FileFacts,
  FileVolume,
  OpenedFile,
  OpenWays,
} from "../../../sdk/platform/native/linux/fuse/files.ts";
import { YoreError } from "../../../sdk/std/errors.ts";
import {
  connectSmbClient,
  type SmbByteStream,
  type SmbClientSession,
  type SmbCredentials,
  type SmbShareClient,
} from "../../../sdk/system/smb/internal/smb-client.ts";
import { replaceInSteps, type SayAside, type Steps } from "./replace.ts";
import { keepLink, keepOpen, type Place } from "./link.ts";
import { SmbStatusError, type SmbFileStat } from "../../../sdk/system/smb/internal/shares.ts";
import { FILE_ATTR, NTSTATUS } from "../../../sdk/system/smb/internal/types.ts";

export interface SmbServer {
  readonly host: string;
  readonly port?: number;
  /** Null: whatever a guest may see. */
  readonly login: { readonly user: string; readonly password: string } | null;
}

export type ConnectTcp = (host: string, port: number) => Promise<SmbByteStream>;

/** A server that answers so late is not there. */
const ANSWER_MS = 9000;

const CODES = new Map<number, string>([
  [NTSTATUS.NO_SUCH_FILE, "ENOENT"],
  [NTSTATUS.OBJECT_NAME_NOT_FOUND, "ENOENT"],
  [NTSTATUS.OBJECT_PATH_NOT_FOUND, "ENOENT"],
  [NTSTATUS.DELETE_PENDING, "ENOENT"],
  [NTSTATUS.BAD_NETWORK_NAME, "ENOENT"],
  [NTSTATUS.OBJECT_NAME_COLLISION, "EEXIST"],
  [NTSTATUS.OBJECT_NAME_INVALID, "EINVAL"],
  [NTSTATUS.INVALID_PARAMETER, "EINVAL"],
  [NTSTATUS.ACCESS_DENIED, "EACCES"],
  [NTSTATUS.LOGON_FAILURE, "EACCES"],
  [NTSTATUS.WRONG_PASSWORD, "EACCES"],
  [NTSTATUS.ACCOUNT_RESTRICTION, "EACCES"],
  [NTSTATUS.ACCOUNT_DISABLED, "EACCES"],
  [NTSTATUS.LOGON_TYPE_NOT_GRANTED, "EACCES"],
  // STATUS_CANNOT_DELETE: it can only be read.
  [0xc0000121, "EACCES"],
  [NTSTATUS.MEDIA_WRITE_PROTECTED, "EROFS"],
  [NTSTATUS.SHARING_VIOLATION, "EBUSY"],
  [NTSTATUS.DISK_FULL, "ENOSPC"],
  // STATUS_QUOTA_EXCEEDED.
  [0xc0000044, "EDQUOT"],
  [NTSTATUS.DIRECTORY_NOT_EMPTY, "ENOTEMPTY"],
  [NTSTATUS.NOT_A_DIRECTORY, "ENOTDIR"],
  [NTSTATUS.FILE_IS_A_DIRECTORY, "EISDIR"],
  [NTSTATUS.NOT_SUPPORTED, "ENOTSUP"],
  [NTSTATUS.CANCELLED, "ETIMEDOUT"],
]);

/** The same error as every program here knows it. */
export function smbError(error: unknown): unknown {
  if (!(error instanceof SmbStatusError)) return error;
  return new YoreError(error.message, CODES.get(error.status >>> 0) ?? "EIO", { cause: error });
}

/** What a name may not have on Windows is kept as other characters, the same
 *  ones that macOS and Linux's own `cifs` use. */
const KEPT_AS = new Map([
  ...Array.from({ length: 31 }, (_, i): [string, string] => [
    String.fromCharCode(i + 1),
    String.fromCharCode(0xf001 + i),
  ]),
  ...Array.from('"*:<>?\\|', (each, i): [string, string] => [
    each,
    String.fromCharCode(0xf020 + i),
  ]),
]);
const MEANS = new Map([
  ...Array.from(KEPT_AS, ([ours, theirs]): [string, string] => [theirs, ours]),
  ["\uf028", " "],
  ["\uf029", "."],
]);

export const toServer = (name: string): string =>
  Array.from(name, (each) => KEPT_AS.get(each) ?? each)
    .join("")
    // One that ends so would lose its end.
    .replace(/[ .]$/, (last) => (last === " " ? "\uf028" : "\uf029"));

/** Null for one no program here could have made. */
export function fromServer(name: string): string | null {
  if (/[\\/]/.test(name)) return null;
  return Array.from(name, (each) => MEANS.get(each) ?? each).join("");
}

const factsOf = ({ isDir, size, modifiedMs, attributes }: SmbFileStat): FileFacts => ({
  kind: isDir ? "folder" : "file",
  size: isDir ? 0 : size,
  modifiedAt: modifiedMs,
  // Of a folder it says something else.
  ...(!isDir && attributes & FILE_ATTR.READONLY ? { readOnly: true } : {}),
});

export interface SmbShare {
  readonly volume: FileVolume;
  /** Connects, to learn whether it lets us in. */
  check(): Promise<void>;
  close(): Promise<void>;
}

const connect = ({ host, port, login }: SmbServer, tcp: ConnectTcp): Promise<SmbClientSession> =>
  connectSmbClient({
    host,
    serverName: host,
    credentials: login ? { kind: "user", ...account(login) } : { kind: "guest" },
    connectTcp: (to, usual) => tcp(to, port ?? usual),
    timeoutMs: ANSWER_MS,
    // SMB1 is neither signed nor asked for by anything of this century.
    forceDialect: "smb2",
    isStrict: true,
  });

/** `HOME\ada` is somebody of another name list than the server's own. */
function account(login: {
  readonly user: string;
  readonly password: string;
}): Pick<SmbCredentials, "user" | "password" | "domain"> {
  const at = login.user.indexOf("\\");
  return at < 0
    ? login
    : { ...login, user: login.user.slice(at + 1), domain: login.user.slice(0, at) };
}

/** What a server shares with whoever `login` is, printers and its own left
 *  out. */
export async function smbShares(server: SmbServer, tcp: ConnectTcp): Promise<readonly string[]> {
  try {
    const session = await connect(server, tcp);
    try {
      const DISK = 0;
      return (await session.listShares())
        .filter(({ name, type }) => type === DISK && !name.endsWith("$"))
        .map(({ name }) => name);
    } finally {
      void session.close().catch(() => {});
    }
  } catch (error) {
    throw smbError(error);
  }
}

/** `folder`: a share, or a folder in one (`photos/2024`). `sayAside`: a file has
 *  another name than it should. */
export function openSmbShare(
  server: SmbServer,
  folder: string,
  tcp: ConnectTcp,
  sayAside: SayAside,
): SmbShare {
  const [name = "", ...inside] = folder.split("/");
  const pathToServer = (path: string) =>
    [...inside, ...path.split("/").filter(Boolean)].map(toServer).join("\\");
  interface Connected {
    readonly session: SmbClientSession;
    readonly share: SmbShareClient;
  }
  const isOver = ({ session }: Connected) => session.isOver?.() ?? false;
  const link = keepLink<Connected>({
    async connect() {
      const session = await connect(server, tcp);
      try {
        return { session, share: await session.connectShare(name) };
      } catch (error) {
        void session.close().catch(() => {});
        throw error;
      }
    },
    isOver,
    end: ({ session }) => session.close(),
    meaning: smbError,
  });
  const ask = <T>(work: (share: SmbShareClient) => Promise<T>, again = false): Promise<T> =>
    link.ask(({ share }) => work(share), again);
  /** The files our programs have open. */
  const opened = new Set<Place>();

  const need = <K extends "openFile" | "setModified" | "space">(share: SmbShareClient, what: K) => {
    const has = share[what];
    if (!has) throw new YoreError("This server is too old to do this", "ENOTSUP");
    return has.bind(share) as NonNullable<SmbShareClient[K]>;
  };

  /** Gives a file that is still open and is to be deleted a hidden name: it
   *  would keep its own until the last program closed it. */
  const setAside = async (share: SmbShareClient, path: string): Promise<string | null> => {
    const open = [...opened].filter((each) => each.path === path && !each.isGone);
    if (!open.length) return null;
    const aside = `${path.slice(0, path.lastIndexOf("/") + 1)}.${randomUUID()}`;
    await share.rename(pathToServer(path), pathToServer(aside), false);
    for (const each of open) {
      each.path = aside;
      each.isGone = true;
    }
    return aside;
  };
  /** When it stays after all. */
  const putBack = async (share: SmbShareClient, aside: string, path: string): Promise<void> => {
    try {
      await share.rename(pathToServer(aside), pathToServer(path), false);
    } catch (error) {
      console.warn("[yore-mounts] a file kept another name:", aside, String(error));
      sayAside(path, aside);
      return;
    }
    for (const each of opened)
      if (each.path === aside) {
        each.path = path;
        each.isGone = false;
      }
  };

  async function open(path: string, ways: OpenWays): Promise<OpenedFile> {
    const place = { path, isGone: false };
    const file = await keepOpen(link, isOver, smbError, place, ways, async ({ share }, at, how) => {
      const made = await need(share, "openFile")(pathToServer(at), how);
      return { ...made, size: made.stat.size, modifiedAt: made.stat.modifiedMs };
    });
    opened.add(place);
    return {
      ...file,
      close(signal) {
        opened.delete(place);
        return file.close(signal);
      },
    };
  }

  const look = (path: string): Promise<FileFacts | null> =>
    ask(async (share) => {
      const found = await share.stat(pathToServer(path)).catch((error: unknown) => {
        if (error instanceof SmbStatusError && error.status === NTSTATUS.DELETE_PENDING)
          return null;
        throw error;
      });
      return found && factsOf(found);
    }, true);
  const move = (from: string, to: string, replace = false) =>
    ask(async (share) => {
      await share.rename(pathToServer(from), pathToServer(to), replace);
      for (const each of opened)
        if (each.path === from || each.path.startsWith(`${from}/`))
          each.path = to + each.path.slice(from.length);
    });
  const remove = (path: string) =>
    ask(async (share) => {
      const aside = await setAside(share, path);
      try {
        await share.remove(pathToServer(aside ?? path));
      } catch (error) {
        if (aside !== null) await putBack(share, aside, path);
        throw error;
      }
    });
  const steps: Steps = { move: (from, to) => move(from, to), look, remove };

  const volume: FileVolume = {
    stat: look,
    list: (path) =>
      ask(
        async (share) =>
          (await share.listDir(pathToServer(path))).flatMap((each) => {
            const shown = fromServer(each.name);
            return shown === null ? [] : [{ ...factsOf(each), name: shown }];
          }),
        true,
      ),
    open,
    makeFolder: (path) => ask((share) => share.mkdir(pathToServer(path))),
    removeFolder: (path) => ask((share) => share.remove(pathToServer(path), true)),
    remove,
    async rename(from, to, replace) {
      // The server does it in one step, but not with one that is open.
      if (replace && [...opened].some((each) => each.path === to && !each.isGone))
        await replaceInSteps(steps, from, to, sayAside);
      else await move(from, to, replace);
    },
    setModified: (path, at) =>
      ask((share) => need(share, "setModified")(pathToServer(path), at), true),
    space: () => ask((share) => need(share, "space")(), true),
  };
  return {
    volume,
    async check() {
      const root = await ask((share) => share.stat(pathToServer("/")), true);
      if (!root?.isDir) throw new YoreError("There is no such folder on the server", "ENOENT");
    },
    close: () => link.close(),
  };
}
