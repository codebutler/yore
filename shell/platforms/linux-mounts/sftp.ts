// A folder of a computer that is reached over SSH, as files.
import { posix } from "node:path";
import type {
  FileFacts,
  FileVolume,
  OpenedFile,
  OpenWays,
} from "../../../sdk/platform/native/linux/fuse/files.ts";
import { YoreError } from "../../../sdk/std/errors.ts";
import { keepLink, keepOpen, type Place } from "./link.ts";
import type { RemoteFolder } from "./servers.ts";
import { SftpClient, type SftpFacts } from "./sftp-client.ts";
import { connectSsh, type SshServer } from "./ssh.ts";

/** A server that answers so late is not there. */
const ANSWER_MS = 9000;
const NO_SPACE = 64 * 1024;

const codeOf = (error: unknown) => (error instanceof YoreError ? String(error.code) : "");
const meaning = (error: unknown): unknown => error;
const isOver = (client: SftpClient) => client.isOver;

const factsOf = ({ kind, size, modifiedAt, mode }: SftpFacts): FileFacts | null =>
  kind === "other"
    ? null
    : {
        kind,
        size: kind === "file" ? size : 0,
        modifiedAt,
        ...(kind === "file" && mode !== null && (mode & 0o222) === 0 ? { readOnly: true } : {}),
      };

/** A server, its address looked up each time it is connected to. */
export type SftpServer = Omit<SshServer, "address"> & {
  address(): Promise<string | null>;
};

const connect = async (server: SftpServer, folder: string) =>
  SftpClient.open(
    await connectSsh({ ...server, address: await server.address() }, folder),
    ANSWER_MS,
  );

/** The folders to begin with: the user's home, those in it, and the top (""). */
export async function sftpFolders(server: SftpServer, asks: string): Promise<readonly string[]> {
  const client = await connect(server, asks);
  try {
    const home = await client.realPath(".");
    const inside = (await client.list(home))
      .filter(({ kind, name }) => kind === "folder" && !name.startsWith("."))
      .map(({ name }) => posix.join(home, name))
      .sort();
    return [home, ...inside].map((path) => path.slice(1)).concat("");
  } finally {
    client.close();
  }
}

/** `folder` from the root of the server's files; `asks`: see ssh.ts. */
export function openSftpFolder(server: SftpServer, folder: string, asks: string): RemoteFolder {
  const top = folder ? `/${folder}` : "";
  const there = (path: string) => (path === "/" ? top || "/" : top + path);
  const link = keepLink<SftpClient>({
    connect: () => connect(server, asks),
    isOver,
    end: (client) => {
      client.close();
      return Promise.resolve();
    },
    meaning,
  });
  /** The files our programs have open. */
  const opened = new Set<Place>();

  /** The server has one word for most that goes wrong. What it was is seen by
   *  looking. */
  const because = async (
    error: unknown,
    client: SftpClient,
    look: (client: SftpClient) => Promise<string | null>,
  ): Promise<unknown> => {
    if (codeOf(error) !== "EIO" || client.isOver) return error;
    const code = await look(client).catch(() => null);
    return code && error instanceof Error
      ? new YoreError(error.message, code, { cause: error })
      : error;
  };
  const isThere = (path: string) => async (client: SftpClient) =>
    (await client.stat(there(path))) ? "EEXIST" : null;
  const isFull = async (client: SftpClient) => {
    const space = await client.space(there("/"));
    return space && space.free < NO_SPACE ? "ENOSPC" : null;
  };

  async function open(path: string, ways: OpenWays): Promise<OpenedFile> {
    const place = { path, isGone: false };
    const file = await keepOpen(link, isOver, meaning, place, ways, async (client, at, how) => {
      try {
        const made = await client.open(there(at), how);
        return {
          ...made,
          write: (to, bytes) =>
            made.write(to, bytes).catch(async (error: unknown) => {
              throw await because(error, client, isFull);
            }),
        };
      } catch (error) {
        throw how.create === "new" ? await because(error, client, isThere(at)) : error;
      }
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

  const volume: FileVolume = {
    stat: (path) =>
      link.ask(async (client) => {
        // (The top may be a link itself: it is what it leads to.)
        const found = await client.stat(there(path), path === "/");
        return found && factsOf(found);
      }, true),
    list: (path) =>
      link.ask(
        async (client) =>
          (await client.list(there(path))).flatMap((each) => {
            const facts = factsOf(each);
            return facts ? [{ ...facts, name: each.name }] : [];
          }),
        true,
      ),
    open,
    makeFolder: (path) =>
      link.ask((client) =>
        client.makeFolder(there(path)).catch(async (error: unknown) => {
          throw await because(error, client, isThere(path));
        }),
      ),
    removeFolder: (path) =>
      link.ask((client) =>
        client.removeFolder(there(path)).catch(async (error: unknown) => {
          throw await because(error, client, async () =>
            (await client.list(there(path))).length ? "ENOTEMPTY" : null,
          );
        }),
      ),
    // A file that is open stays what it is to who has it open.
    remove: (path) =>
      link.ask(async (client) => {
        await client.remove(there(path));
        for (const each of opened) if (each.path === path) each.isGone = true;
      }),
    rename: (from, to, replace) =>
      link.ask(async (client) => {
        await client.rename(there(from), there(to), replace).catch(async (error: unknown) => {
          throw replace ? error : await because(error, client, isThere(to));
        });
        for (const each of opened)
          if (each.path === to) each.isGone = true;
          else if (each.path === from || each.path.startsWith(`${from}/`))
            each.path = to + each.path.slice(from.length);
      }),
    setModified: (path, at) => link.ask((client) => client.setModified(there(path), at), true),
    readLink: (path) =>
      link.ask(async (client) => {
        const target = await client.readLink(there(path));
        if (!target.startsWith("/")) return target;
        // From the server's root to the folder's; "" leads out of it.
        if (target === top) return "/";
        return target.startsWith(`${top}/`) ? target.slice(top.length) : "";
      }, true),
    space: () =>
      link.ask(async (client) => {
        const space = await client.space(there("/"));
        if (!space) throw new YoreError("The server does not tell", "ENOSYS");
        return space;
      }, true),
  };
  return {
    volume,
    async check() {
      const found = await link.ask((client) => client.stat(there("/"), true), true);
      if (found?.kind !== "folder")
        throw new YoreError("There is no such folder on the server", "ENOENT");
    },
    close: () => link.close(),
  };
}
