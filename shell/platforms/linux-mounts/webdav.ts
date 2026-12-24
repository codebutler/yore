// A folder of a web server that speaks WebDAV (Nextcloud, a NAS, a mailbox's
// files), as files.
//
// HTTP can read a part of a file, and can only write a whole one (staged.ts).
import { createReadStream } from "node:fs";
import { Agent as HttpAgent, request as httpRequest, type IncomingMessage } from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { checkServerIdentity, type PeerCertificate } from "node:tls";
import type {
  FileFacts,
  FileVolume,
  OpenedFile,
  OpenWays,
} from "../../../sdk/platform/native/linux/fuse/files.ts";
import { YoreError } from "../../../sdk/std/errors.ts";
import { plainName } from "../../../sdk/std/plain-name.ts";
import type { RemoteFolder } from "./servers.ts";
import { writeAll } from "../../../sdk/platform/native/write-all.ts";
import { stageFiles, type KeepUnsent } from "./staged.ts";
import {
  changeTime,
  PROPFIND,
  PROPFIND_SPACE,
  readMultistatus,
  type DavEntry,
  type Multistatus,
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
  if (error instanceof YoreError) return error as YoreError;
  const { code = "", message } = error;
  const as = (words: string, now: string) => new YoreError(words, now, { cause: error });
  if (code === "ERR_TLS_CERT_ALTNAME_INVALID")
    return as(
      "The server's certificate is for another name than this address. Connect to the name that is in it",
      "EPROTO",
    );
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
  if (code === "ECONNRESET" || code === "EPIPE" || message === "aborted")
    return as("The connection was lost", "ENOTCONN");
  return as(message || "The connection was lost", "ENOTCONN");
}

interface Question {
  readonly method: string;
  readonly path: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string | { readonly file: string; readonly length: number };
  readonly signal?: AbortSignal;
}

/** What it says of its files. One that breaks off would say that there are
 *  fewer. */
function readWhole(xml: string): Multistatus {
  const said = readMultistatus(xml);
  if (!said.isWhole) throw new YoreError("The server's answer cannot be read to its end", "EIO");
  return said;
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
          ...(secure
            ? {
                // (A number is no name to ask for a certificate by.)
                servername: isIP(host) ? "" : host,
                // Of the server that was named, not of where Avahi says it is.
                checkServerIdentity: (_name: string, certificate: PeerCertificate) =>
                  checkServerIdentity(host, certificate),
              }
            : {}),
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
      const said = status === 207 ? readWhole(await read(answer)) : null;
      answer.resume();
      const [wrong] = isGood(status)
        ? [...(said?.refused ?? []), ...(said?.unset ?? [])]
        : [status];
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

const isSame = (one: readonly string[] | null, other: readonly string[]) =>
  one?.length === other.length && other.every((part, i) => part === one[i]);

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
): Promise<Multistatus | null> {
  const answer = await client.ask({
    method: "PROPFIND",
    path: written(parts) + (depth && parts.length ? "/" : ""),
    headers: { Depth: String(depth), "Content-Type": "application/xml; charset=utf-8" },
    body,
    ...(signal ? { signal } : {}),
  });
  const status = answer.statusCode ?? 0;
  if (status === 207) return readWhole(await client.read(answer));
  answer.resume();
  if (status === 404 || status === 410) return null;
  if (status === 401) {
    const wants = answer.headers["www-authenticate"] ?? "";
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
    const inside = all.entries.flatMap(({ href, isFolder }) => {
      const names = namesIn(href, client.origin);
      return isFolder && names?.length === 1 ? names : [];
    });
    return ["", ...inside.sort()];
  } finally {
    client.close();
  }
}

/** `scratch`: where the files that are written to are meanwhile; `keepUnsent`:
 *  where one goes that the server did not take. */
export function openWebFolder(
  server: WebServer,
  folder: string,
  scratch: string,
  keepUnsent: KeepUnsent,
): RemoteFolder {
  const client = webClient(server);
  const top = partsOf(folder);
  const partsAt = (path: string) => [...top, ...partsOf(path)];
  /** Null only when the server says that there is nothing: a new file is made
   *  then. */
  const stat = async (parts: readonly string[], signal?: AbortSignal): Promise<DavEntry | null> => {
    const said = await find(client, parts, 0, signal);
    if (!said) return null;
    const { entries } = said;
    const entry =
      entries.find(({ href }) => isSame(namesIn(href, client.origin), parts)) ??
      // (Some write a name in letters of their own.)
      (entries.length === 1 ? entries[0] : null);
    if (entry) return entry;
    const [status] = said.refused;
    if (status === 404 || status === 410) return null;
    throw status === undefined
      ? new YoreError("The server's answer says nothing of it", "EIO")
      : refusal(status);
  };
  /** Whether there is surely nothing in a folder. The server deletes one with
   *  all that is in it, so whatever it names besides the folder itself counts,
   *  also what no name can be made of here. */
  const isEmpty = async (parts: readonly string[], signal?: AbortSignal): Promise<boolean> => {
    const said = await find(client, parts, 1, signal);
    if (!said) throw refusal(404);
    const [itself] = said.entries;
    return (
      said.named === 1 && !!itself?.isFolder && isSame(namesIn(itself.href, client.origin), parts)
    );
  };
  const notEmpty = () =>
    new YoreError(
      "The folder is not empty, or the server does not say clearly that it is. It would delete all that is in it",
      "ENOTEMPTY",
    );
  const list = async (parts: readonly string[], signal?: AbortSignal) => {
    const all = await find(client, parts, 1, signal);
    if (!all) throw refusal(404);
    return all.entries.flatMap((each) => {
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

  const setTime = async (parts: readonly string[], at: number): Promise<void> => {
    const answer = await client.ask({
      method: "PROPPATCH",
      path: written(parts),
      headers: { "Content-Type": "application/xml; charset=utf-8" },
      body: changeTime(at),
    });
    const status = answer.statusCode ?? 0;
    const said = status === 207 ? readWhole(await client.read(answer)) : null;
    answer.resume();
    if (status === 404) throw refusal(status);
    // Most give a file the time at which it came, and no other.
    if (!isGood(status) || said?.refused.length || said?.unset.length)
      throw new YoreError("The server keeps its own time of a file", "ENOTSUP");
  };

  const staged = stageFiles({
    scratch,
    keepUnsent,
    async load(path, file, size) {
      const answer = await client.ask({ method: "GET", path: written(partsAt(path)) });
      if (answer.statusCode !== 200) {
        answer.resume();
        throw refusal(answer.statusCode ?? 0);
      }
      const { "content-length": said, "content-encoding": packed = "identity" } = answer.headers;
      const length = said === undefined ? size : Number(said);
      if (packed !== "identity" || length === null) {
        answer.destroy();
        throw new YoreError("The server does not say how long the file is", "EIO");
      }
      let at = 0;
      try {
        for await (const part of answer as AsyncIterable<Uint8Array>) {
          await writeAll(file, part, at);
          at += part.length;
        }
      } catch (error) {
        throw unreachable(error instanceof Error ? error : new Error(String(error)));
      }
      // A part of it, sent back, would take the place of the whole.
      if (at !== length) throw new YoreError("Only a part of the file came here", "EIO");
      return at;
    },
    send: (path, { name, length, modifiedAt }) =>
      client.tell({
        method: "PUT",
        path: written(partsAt(path)),
        // Nextcloud and ownCloud keep a file's own time this way.
        ...(modifiedAt === null
          ? {}
          : { headers: { "X-OC-Mtime": String(Math.floor(modifiedAt / 1000)) } }),
        body: { file: name, length },
      }),
    setModified: (path, at) => setTime(partsAt(path), at),
  });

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
    return ways.write || staged.has(path)
      ? staged.open(path, found.size, isNew ? "made" : "there")
      : openRemote(parts, found.size);
  }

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
      if (!(await isEmpty(parts, signal))) throw notEmpty();
      await client.tell({ method: "DELETE", path: `${written(parts)}/`, signal });
    },
    async remove(path, signal) {
      const parts = partsAt(path);
      // DELETE takes a folder with all that is in it, and one may have come
      // into the file's place since it was looked at.
      if ((await stat(parts, signal))?.isFolder)
        throw new YoreError("This is a folder now", "EISDIR");
      await staged.keep(path);
      await client.tell({ method: "DELETE", path: written(parts), signal });
      staged.lost(path);
    },
    async rename(from, to, replace, signal) {
      const [old, now] = [partsAt(from), partsAt(to)];
      const there = replace ? await stat(now, signal) : null;
      if (there?.isFolder && !(await isEmpty(now, signal))) throw notEmpty();
      await staged.keep(to);
      await client.tell({
        method: "MOVE",
        path: written(old),
        // (Only what was seen is replaced.)
        headers: { Destination: client.origin + written(now), Overwrite: there ? "T" : "F" },
        signal,
      });
      staged.lost(to);
      staged.moved(from, to);
    },
    setModified: (path, at) => setTime(partsAt(path), at),
    async space(signal) {
      const said = (await find(client, top, 0, signal, PROPFIND_SPACE))?.entries[0];
      if (!said || said.free === null) return null;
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
      // It calls all that is in it by that other name, too.
      if (!isSame(namesIn(found.href, client.origin), top))
        throw new YoreError(
          `The server calls this folder “${plainName(found.href)}”. Connect to that address instead`,
          "ENOTSUP",
        );
    },
    close() {
      client.close();
      return Promise.resolve();
    },
  };
}
