// A folder that a server shares over SMB (Windows, Samba, a NAS), as files.
//
// Connected when something is first asked of it, and again after the connection
// was lost: reading goes on then, but a file that was being written cannot be
// taken up again, and its program is told at its next write.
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
  type SmbOpenFile,
  type SmbShareClient,
} from "../../../sdk/system/smb/internal/smb-client.ts";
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

/** `folder`: a share, or a folder in one (`photos/2024`). */
export function openSmbShare(server: SmbServer, folder: string, tcp: ConnectTcp): SmbShare {
  const [name = "", ...inside] = folder.split("/");
  const pathToServer = (path: string) =>
    [...inside, ...path.split("/").filter(Boolean)].map(toServer).join("\\");
  interface Link {
    readonly session: SmbClientSession;
    readonly share: SmbShareClient;
  }
  let link: Promise<Link> | null = null;
  let isClosed = false;
  /** The files our programs have open, by where they are now. */
  const opened = new Set<{ path: string; isGone: boolean }>();

  const linked = async (): Promise<Link> => {
    if (isClosed) throw new YoreError("It is not connected any more", "ENOTCONN");
    const now = await link?.catch(() => null);
    if (now && !now.session.isOver?.()) return now;
    // (Another caller may have begun meanwhile.)
    if (link) {
      const other = await link.catch(() => null);
      if (other && !other.session.isOver?.()) return other;
    }
    const made = (async () => {
      const session = await connect(server, tcp);
      try {
        return { session, share: await session.connectShare(name) };
      } catch (error) {
        void session.close().catch(() => {});
        throw error;
      }
    })();
    link = made;
    made.catch(() => {
      if (link === made) link = null;
    });
    return made;
  };
  /** Asks the share. `again`: asking twice does no harm, so that a connection
   *  that turns out to be lost is made anew at once. */
  const ask = async <T>(work: (share: SmbShareClient) => Promise<T>, again = false): Promise<T> => {
    const { session, share } = await linked().catch((error: unknown) => {
      throw smbError(error);
    });
    try {
      return await work(share);
    } catch (error) {
      if (again && session.isOver?.() && !isLate(error)) return ask(work);
      throw smbError(error);
    }
  };
  const isLate = (error: unknown) =>
    error instanceof SmbStatusError && error.status === NTSTATUS.CANCELLED;

  const need = <K extends "openFile" | "setModified" | "space">(share: SmbShareClient, what: K) => {
    const has = share[what];
    if (!has) throw new YoreError("The server is too old for this", "ENOTSUP");
    return has.bind(share) as NonNullable<SmbShareClient[K]>;
  };

  /** Gives a file that is still open another name: one that is deleted, or
   *  replaced, would keep its own until the last program closed it. */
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

  async function open(path: string, ways: OpenWays): Promise<OpenedFile> {
    const at = pathToServer(path);
    const make = (share: SmbShareClient, how: OpenWays) => need(share, "openFile")(at, how);
    let file = await ask((share) => make(share, ways), ways.create !== "new");
    let session = (await linked()).session;
    const entry = { path, isGone: false };
    opened.add(entry);
    /** The file, opened anew where the connection was lost. */
    const held = async (): Promise<SmbOpenFile> => {
      if (!session.isOver?.()) return file;
      if (ways.write || entry.isGone)
        throw new YoreError("The connection was lost while the file was open", "EIO");
      const now = await linked();
      const again = await need(now.share, "openFile")(pathToServer(entry.path), {
        read: true,
        write: false,
      });
      const { size, modifiedMs } = file.stat;
      if (again.stat.size !== size || again.stat.modifiedMs !== modifiedMs) {
        void again.close().catch(() => {});
        throw new YoreError("The file is another one by now", "ESTALE");
      }
      [file, session] = [again, now.session];
      return file;
    };
    const doing = async <T>(work: (file: SmbOpenFile) => Promise<T>): Promise<T> => {
      try {
        return await work(await held());
      } catch (error) {
        throw smbError(error);
      }
    };
    return {
      size: file.stat.size,
      read: (from, count) => doing((each) => each.read(from, count)),
      write: (to, bytes) => doing((each) => each.write(to, bytes)),
      resize: (length) => doing((each) => each.resize(length)),
      // What was written is on the server; only who asks waits for its disk.
      settle: (asked) => (asked ? doing((each) => each.flush()) : Promise.resolve()),
      setModified: (when) => doing((each) => each.setModified(when)),
      async close() {
        opened.delete(entry);
        // With its connection it was closed, too.
        if (session.isOver?.()) {
          if (ways.write) throw new YoreError("The connection was lost", "EIO");
          return;
        }
        await file.close().catch((error: unknown) => {
          throw smbError(error);
        });
      },
    };
  }

  const volume: FileVolume = {
    stat: (path) =>
      ask(async (share) => {
        const found = await share.stat(pathToServer(path)).catch((error: unknown) => {
          if (error instanceof SmbStatusError && error.status === NTSTATUS.DELETE_PENDING)
            return null;
          throw error;
        });
        return found && factsOf(found);
      }, true),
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
    remove: (path) =>
      ask(async (share) => {
        const aside = await setAside(share, path);
        await share.remove(pathToServer(aside ?? path));
      }),
    rename: (from, to, replace) =>
      ask(async (share) => {
        const aside = replace ? await setAside(share, to) : null;
        try {
          await share.rename(pathToServer(from), pathToServer(to), replace);
        } catch (error) {
          if (aside !== null)
            await share.rename(pathToServer(aside), pathToServer(to), false).catch(() => {});
          throw error;
        }
        for (const each of opened)
          if (each.path === from || each.path.startsWith(`${from}/`))
            each.path = to + each.path.slice(from.length);
        if (aside !== null) await share.remove(pathToServer(aside)).catch(() => {});
      }),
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
    async close() {
      isClosed = true;
      const now = await link?.catch(() => null);
      if (now && !now.session.isOver?.()) await now.session.close();
    },
  };
}
