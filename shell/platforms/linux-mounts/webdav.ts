// A folder of a web server that speaks WebDAV (Nextcloud, a NAS, a mailbox's
// files), as files.
//
// HTTP can read a part of a file, and can only write a whole one. So a file
// that is written to is a file of this computer until its program closes it, or
// asks for it to be on the disk: that is when it is sent, and when the program
// hears whether the server took it.
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { open as openFile, unlink, type FileHandle } from "node:fs/promises";
import { Agent as HttpAgent, request as httpRequest, type IncomingMessage } from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import { join } from "node:path";
import type {
  FileFacts,
  FileVolume,
  OpenedFile,
  OpenWays,
} from "../../../sdk/platform/native/linux/fuse/files.ts";
import { YoreError } from "../../../sdk/std/errors.ts";
import type { RemoteFolder } from "./servers.ts";
import {
  changeTime,
  PROPFIND,
  PROPFIND_SPACE,
  readMultistatus,
  type DavEntry,
} from "./webdav-xml.ts";

export interface WebServer {
  readonly secure: boolean;
  readonly host: string;
  readonly port: number;
  readonly login: { readonly user: string; readonly password: string } | null;
  /** Where it is, when only Avahi knows its name. */
  address(): Promise<string | null>;
}

/** Nothing said for so long: the server is not there. */
const SILENT_MS = 9000;
/** Sending a whole file may take long, while it goes on. */
const CHANGE_MS = 60 * 60_000;
const MOST_SAID = 64 * 1024 * 1024;
const MOST_MOVED = 5;

const STATUS: Readonly<Record<number, string>> = {
  401: "EACCES",
  403: "EACCES",
  404: "ENOENT",
  405: "ENOTSUP",
  409: "ENOENT",
  410: "ENOENT",
  412: "EEXIST",
  413: "EFBIG",
  423: "EBUSY",
  501: "ENOTSUP",
  507: "ENOSPC",
};
const isGood = (status: number) => status >= 200 && status < 300;

const refusal = (status: number, words = `The server refused (${String(status)})`): YoreError =>
  new YoreError(words, STATUS[status] ?? "EIO");

/** Why it could not be asked, as the user should hear it. */
function unreachable(error: Error & { code?: string }): YoreError {
  if (error instanceof YoreError) return error;
  const { code = "", message } = error;
  const as = (words: string, now: string) => new YoreError(words, now, { cause: error });
  if (/CERT|SELF_SIGNED|UNABLE_TO|ERR_TLS/.test(code) || /certificate/i.test(message))
    return as(
      "The server cannot prove that it is the right one: nobody this computer trusts has signed its certificate",
      "EPROTO",
    );
  if (code === "ENOTFOUND" || code === "EAI_AGAIN")
    return as("There is no computer of this name here", "ENOTFOUND");
  if (code === "ECONNREFUSED")
    return as("The computer is there, but shares no files this way", code);
  if (code === "EHOSTUNREACH" || code === "ENETUNREACH" || code === "ETIMEDOUT")
    return as("The computer does not answer", "EHOSTUNREACH");
  return as(message || "The connection was lost", "ENOTCONN");
}

interface Question {
  readonly method: string;
  readonly path: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string | { readonly file: string; readonly length: number };
  readonly signal?: AbortSignal;
}

/** Asks a web server; whatever it answers is given. */
function webClient(server: WebServer) {
  const { secure, host, port, login } = server;
  const agent = secure
    ? new HttpsAgent({ keepAlive: true, maxSockets: 8 })
    : new HttpAgent({ keepAlive: true, maxSockets: 8 });
  const isUsual = port === (secure ? 443 : 80);
  const authority = `${host.includes(":") ? `[${host}]` : host}${isUsual ? "" : `:${String(port)}`}`;
  const origin = `${secure ? "https" : "http"}://${authority}`;
  const authorization = login && {
    Authorization: `Basic ${Buffer.from(`${login.user}:${login.password}`).toString("base64")}`,
  };
  const send = async ({ method, path, headers, body, signal }: Question) => {
    const address = await server.address();
    return new Promise<IncomingMessage>((resolve, reject) => {
      const length =
        body === undefined
          ? null
          : typeof body === "string"
            ? Buffer.byteLength(body)
            : body.length;
      const failed = (error: Error) => {
        reject(unreachable(error));
      };
      const asked = (secure ? httpsRequest : httpRequest)(
        {
          agent,
          host: address ?? host,
          port,
          method,
          path,
          ...(secure ? { servername: host } : {}),
          headers: {
            Host: authority,
            "User-Agent": "Yore",
            "Accept-Encoding": "identity",
            ...authorization,
            ...(length === null ? {} : { "Content-Length": String(length) }),
            ...headers,
          },
          ...(signal ? { signal } : {}),
        },
        resolve,
      );
      asked.setTimeout(SILENT_MS, () => {
        asked.destroy(new YoreError("The server did not answer in time", "ETIMEDOUT"));
      });
      asked.on("error", failed);
      if (typeof body === "object" && body.length) {
        const from = createReadStream(body.file, { end: body.length - 1 });
        from.on("error", (error) => {
          asked.destroy(error);
        });
        from.pipe(asked);
      } else asked.end(typeof body === "string" ? body : undefined);
    });
  };
  /** The body in full. */
  const read = async (answer: IncomingMessage): Promise<string> => {
    const parts: Uint8Array[] = [];
    let length = 0;
    try {
      for await (const part of answer as AsyncIterable<Uint8Array>) {
        parts.push(part);
        length += part.length;
        if (length > MOST_SAID) throw new YoreError("The server says too much", "EOVERFLOW");
      }
    } catch (error) {
      throw unreachable(error instanceof Error ? error : new Error(String(error)));
    }
    return Buffer.concat(parts).toString("utf8");
  };
  return {
    origin,
    read,
    /** Asks, and again where the server says that something is elsewhere on it.
     *  (Never at another server: it would be given the password.) */
    async ask(question: Question): Promise<IncomingMessage> {
      let { path } = question;
      for (let moved = 0; ; moved++) {
        const answer = await send({ ...question, path });
        const status = answer.statusCode ?? 0;
        const to = status >= 300 && status < 400 && status !== 304 && answer.headers.location;
        if (!to) return answer;
        answer.resume();
        const next = new URL(to, origin + path);
        if (next.origin !== new URL(origin).origin || moved >= MOST_MOVED)
          throw new YoreError(`The server has it elsewhere, at ${next.origin}`, "EIO");
        path = next.pathname + next.search;
      }
    },
    /** Asks for something to be done. */
    async tell(question: Question): Promise<void> {
      const answer = await this.ask(question);
      const status = answer.statusCode ?? 0;
      // Of several files, one may have been refused all the same.
      const said = status === 207 ? readMultistatus(await read(answer)).refused : [];
      answer.resume();
      const [wrong] = isGood(status) ? said : [status];
      if (wrong !== undefined) throw refusal(wrong);
    },
    close() {
      agent.destroy();
    },
  };
}

type WebClient = ReturnType<typeof webClient>;

const partsOf = (path: string) => path.split("/").filter(Boolean);
const written = (parts: readonly string[]) => `/${parts.map(encodeURIComponent).join("/")}`;

/** The names of a path as a server writes it; null for one that says none. */
function namesIn(href: string, origin: string): string[] | null {
  try {
    const url = new URL(href, origin);
    return partsOf(url.pathname).map(decodeURIComponent);
  } catch {
    return null;
  }
}

const factsOf = ({ isFolder, size, modifiedAt }: DavEntry): FileFacts => ({
  kind: isFolder ? "folder" : "file",
  size: isFolder ? 0 : size,
  modifiedAt,
});

async function find(
  client: WebClient,
  parts: readonly string[],
  depth: 0 | 1,
  signal?: AbortSignal,
  body = PROPFIND,
): Promise<readonly DavEntry[] | null> {
  const answer = await client.ask({
    method: "PROPFIND",
    path: written(parts) + (depth && parts.length ? "/" : ""),
    headers: { Depth: String(depth), "Content-Type": "application/xml; charset=utf-8" },
    body,
    ...(signal ? { signal } : {}),
  });
  const status = answer.statusCode ?? 0;
  if (status === 207) return readMultistatus(await client.read(answer)).entries;
  answer.resume();
  if (status === 404 || status === 410) return null;
  if (status === 401) {
    const wants = String(answer.headers["www-authenticate"] ?? "");
    if (wants && !/\bbasic\b/i.test(wants))
      throw new YoreError("The server asks for a password in a way Yore does not know", "ENOTSUP");
    throw refusal(status, "The server wants another name or password");
  }
  if (status === 405 || status === 501 || isGood(status))
    throw new YoreError(
      "It has web pages at this address, and no files. If you know which folder they are in, add it to the address",
      "ENOTSUP",
    );
  throw refusal(status);
}

const guard = ({ secure, login }: WebServer) => {
  if (!secure && login?.password)
    throw new YoreError(
      "Its address begins with http, not https: everybody on the way could read your password",
      "EPROTO",
    );
};

/** The folders at the top of the server; "" is the top itself. */
export async function webFolders(server: WebServer): Promise<readonly string[]> {
  guard(server);
  const client = webClient(server);
  try {
    const all = await find(client, [], 1);
    if (!all) throw refusal(404);
    const inside = all.flatMap(({ href, isFolder }) => {
      const names = namesIn(href, client.origin);
      return isFolder && names?.length === 1 ? names : [];
    });
    return ["", ...inside.sort()];
  } finally {
    client.close();
  }
}

/** A file that is written to, as it is on this computer. All who have it open
 *  have the same. */
interface Local {
  parts: string[];
  users: number;
  readonly name: string;
  readonly file: FileHandle;
  /** Null: the server's is not here yet. */
  loaded: Promise<void> | null;
  size: number;
  changes: number;
  sent: number;
  sending: Promise<void>;
  time: number | null;
  isGone: boolean;
}

/** `scratch`: where the files that are written to are meanwhile. */
export function openWebFolder(server: WebServer, folder: string, scratch: string): RemoteFolder {
  const client = webClient(server);
  const top = partsOf(folder);
  const partsAt = (path: string) => [...top, ...partsOf(path)];
  const key = (parts: readonly string[]) => written(parts);
  const locals = new Map<string, Local>();

  const stat = async (parts: readonly string[], signal?: AbortSignal) =>
    (await find(client, parts, 0, signal))?.[0] ?? null;
  const list = async (parts: readonly string[], signal?: AbortSignal) => {
    const all = await find(client, parts, 1, signal);
    if (!all) throw refusal(404);
    return all.flatMap((each) => {
      const names = namesIn(each.href, client.origin);
      const name = names?.at(-1);
      // Only what is in this folder, and not the folder itself.
      return names?.length === parts.length + 1 &&
        name &&
        parts.every((part, i) => part === names[i])
        ? [{ ...factsOf(each), name }]
        : [];
    });
  };

  const putEmpty = (parts: readonly string[], signal: AbortSignal) =>
    client.tell({
      method: "PUT",
      path: written(parts),
      headers: { "If-None-Match": "*" },
      body: "",
      signal,
    });

  // ── Written to ─────────────────────────────────────────────────────────

  const load = (local: Local): Promise<void> => {
    const get = async () => {
      const answer = await client.ask({ method: "GET", path: written(local.parts) });
      if (answer.statusCode !== 200) {
        answer.resume();
        throw refusal(answer.statusCode ?? 0);
      }
      let at = 0;
      try {
        for await (const part of answer as AsyncIterable<Uint8Array>) {
          await local.file.write(part, 0, part.length, at);
          at += part.length;
        }
      } catch (error) {
        throw unreachable(error instanceof Error ? error : new Error(String(error)));
      }
      local.size = at;
    };
    const loaded = (local.loaded ??= get());
    loaded.catch(() => {
      if (local.loaded === loaded) local.loaded = null;
    });
    return loaded;
  };

  /** Sends it, unless the server has it as it is. */
  const send = (local: Local): Promise<void> => {
    const work = async () => {
      while (local.sent !== local.changes && !local.isGone) {
        const { changes } = local;
        await client.tell({
          method: "PUT",
          path: written(local.parts),
          // Nextcloud and ownCloud keep a file's own time this way.
          ...(local.time === null
            ? {}
            : { headers: { "X-OC-Mtime": String(Math.floor(local.time / 1000)) } }),
          body: { file: local.name, length: local.size },
        });
        local.sent = changes;
      }
    };
    const sending = local.sending.then(work);
    local.sending = sending.catch(() => {});
    return sending;
  };

  const setTime = async (parts: readonly string[], at: number): Promise<void> => {
    const answer = await client.ask({
      method: "PROPPATCH",
      path: written(parts),
      headers: { "Content-Type": "application/xml; charset=utf-8" },
      body: changeTime(at),
    });
    const status = answer.statusCode ?? 0;
    const said = status === 207 ? readMultistatus(await client.read(answer)) : null;
    answer.resume();
    if (status === 404) throw refusal(status);
    // Most give a file the time at which it came, and no other.
    if (!isGood(status) || said?.refused.length)
      throw new YoreError("The server keeps its own time of a file", "ENOTSUP");
  };

  async function openLocal(parts: string[], size: number, isNew: boolean): Promise<OpenedFile> {
    let local = locals.get(key(parts));
    if (!local) {
      const name = join(scratch, randomUUID());
      const file = await openFile(name, "wx+", 0o600);
      const other = locals.get(key(parts));
      if (other) {
        await file.close();
        await unlink(name);
      }
      local = other ?? {
        parts,
        users: 0,
        name,
        file,
        loaded: isNew || size === 0 ? Promise.resolve() : null,
        size,
        changes: 0,
        sent: 0,
        sending: Promise.resolve(),
        time: null,
        isGone: false,
      };
      locals.set(key(parts), local);
    }
    const mine = local;
    mine.users++;
    return {
      size: mine.size,
      async read(at, count) {
        await load(mine);
        const bytes = new Uint8Array(count);
        const { bytesRead } = await mine.file.read(bytes, 0, count, at);
        return bytes.subarray(0, bytesRead);
      },
      async write(at, bytes) {
        await load(mine);
        await mine.file.write(bytes, 0, bytes.length, at);
        mine.size = Math.max(mine.size, at + bytes.length);
        mine.changes++;
      },
      async resize(length) {
        // What is being sent has the length it began with.
        await mine.sending;
        if (length === 0) mine.loaded ??= Promise.resolve();
        else await load(mine);
        await mine.file.truncate(length);
        mine.size = length;
        mine.changes++;
      },
      settle: () => send(mine),
      async setModified(at) {
        mine.time = at;
        if (mine.sent === mine.changes && !mine.isGone) await setTime(mine.parts, at);
      },
      async close() {
        try {
          await send(mine);
        } finally {
          if (--mine.users === 0) {
            if (locals.get(key(mine.parts)) === mine) locals.delete(key(mine.parts));
            await mine.file.close();
            await unlink(mine.name).catch(() => {});
          }
        }
      },
    };
  }

  // ── Only read ──────────────────────────────────────────────────────────

  function openRemote(parts: readonly string[], size: number | null): OpenedFile {
    let tag = "";
    return {
      size,
      async read(at, count, signal) {
        if (size !== null && at >= size) return new Uint8Array(0);
        const answer = await client.ask({
          method: "GET",
          path: written(parts),
          headers: {
            Range: `bytes=${String(at)}-${String(at + count - 1)}`,
            // Not the start of one file and the end of the next.
            ...(tag ? { "If-Match": tag } : {}),
          },
          signal,
        });
        const status = answer.statusCode ?? 0;
        if (status === 206 || status === 200) {
          const said = answer.headers.etag ?? "";
          if (said.startsWith('"')) tag = said;
          // One that knows no parts gives all of it: what comes before is let
          // go by, and the rest not waited for.
          let skip = status === 200 ? at : 0;
          const bytes = new Uint8Array(count);
          let have = 0;
          try {
            for await (const part of answer as AsyncIterable<Uint8Array>) {
              const from = Math.min(skip, part.length);
              skip -= from;
              const more = part.subarray(from, from + count - have);
              bytes.set(more, have);
              have += more.length;
              if (have === count) break;
            }
          } catch (error) {
            throw unreachable(error instanceof Error ? error : new Error(String(error)));
          }
          return bytes.subarray(0, have);
        }
        answer.resume();
        if (status === 416) return new Uint8Array(0);
        if (status === 412) throw new YoreError("The file is another one by now", "ESTALE");
        throw refusal(status);
      },
      write: () => Promise.reject(new YoreError("opened to read", "EBADF")),
      resize: () => Promise.reject(new YoreError("opened to read", "EBADF")),
      close: () => Promise.resolve(),
    };
  }

  async function open(path: string, ways: OpenWays, signal: AbortSignal): Promise<OpenedFile> {
    const parts = partsAt(path);
    let found = await stat(parts, signal);
    // (Not every server knows `If-None-Match`.)
    if (found && ways.create === "new") throw new YoreError(path, "EEXIST");
    const isNew = !found && ways.create !== undefined;
    if (isNew) {
      await putEmpty(parts, signal);
      found = { href: "", isFolder: false, size: 0, modifiedAt: 0, free: null, used: null };
    }
    if (!found) throw new YoreError(path, "ENOENT");
    if (found.isFolder) throw new YoreError(path, "EISDIR");
    return ways.write || locals.has(key(parts))
      ? openLocal(parts, found.size ?? -1, isNew)
      : openRemote(parts, found.size);
  }

  /** The files that are written to at `parts`, or in it. */
  const within = (parts: readonly string[]) =>
    [...locals.values()].filter((local) => parts.every((part, i) => part === local.parts[i]));
  const lose = (parts: readonly string[]) => {
    for (const local of within(parts)) {
      local.isGone = true;
      locals.delete(key(local.parts));
    }
  };

  const volume: FileVolume = {
    async stat(path, signal) {
      const found = await stat(partsAt(path), signal);
      return found && factsOf(found);
    },
    list: (path, signal) => list(partsAt(path), signal),
    open,
    async makeFolder(path, signal) {
      const parts = partsAt(path);
      try {
        await client.tell({ method: "MKCOL", path: `${written(parts)}/`, signal });
      } catch (error) {
        // "Not allowed" is how it says that there is something.
        if (error instanceof YoreError && error.code === "ENOTSUP" && (await stat(parts, signal)))
          throw new YoreError(path, "EEXIST");
        throw error;
      }
    },
    async removeFolder(path, signal) {
      const parts = partsAt(path);
      // It would take all that is in it, too.
      if ((await list(parts, signal)).length) throw new YoreError(path, "ENOTEMPTY");
      await client.tell({ method: "DELETE", path: `${written(parts)}/`, signal });
    },
    async remove(path, signal) {
      const parts = partsAt(path);
      const local = locals.get(key(parts));
      // Whoever has it open keeps it.
      if (local) await load(local);
      await client.tell({ method: "DELETE", path: written(parts), signal });
      lose(parts);
    },
    async rename(from, to, replace, signal) {
      const [old, now] = [partsAt(from), partsAt(to)];
      const there = replace ? await stat(now, signal) : null;
      // The server would take a full one away with all that is in it.
      if (there?.isFolder && (await list(now, signal)).length) throw new YoreError(to, "ENOTEMPTY");
      const target = locals.get(key(now));
      if (target) await load(target);
      await client.tell({
        method: "MOVE",
        path: written(old),
        headers: { Destination: client.origin + written(now), Overwrite: replace ? "T" : "F" },
        signal,
      });
      lose(now);
      for (const local of within(old)) {
        locals.delete(key(local.parts));
        local.parts = [...now, ...local.parts.slice(old.length)];
        locals.set(key(local.parts), local);
      }
    },
    setModified: (path, at) => setTime(partsAt(path), at),
    async space(signal) {
      const [said] = (await find(client, top, 0, signal, PROPFIND_SPACE)) ?? [];
      if (!said || said.free === null) throw new YoreError("The server does not tell", "ENOSYS");
      return { total: said.free + (said.used ?? 0), free: said.free };
    },
  };
  return {
    volume,
    limits: { change: CHANGE_MS },
    async check() {
      guard(server);
      const found = await stat(top);
      if (!found?.isFolder) throw new YoreError("There is no such folder on the server", "ENOENT");
    },
    close() {
      client.close();
      return Promise.resolve();
    },
  };
}
