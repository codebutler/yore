import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { type AddressInfo, createServer as createListener } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openWebFolder, webFolders } from "./webdav.ts";

const signal = new AbortController().signal;
let server: Server | null = null;
const scratch = mkdtempSync(join(tmpdir(), "yore-dav-"));
afterEach(() => {
  server?.closeAllConnections();
  server?.close();
  server = null;
});
process.on("exit", () => {
  rmSync(scratch, { recursive: true, force: true });
});

interface Answer {
  readonly status: number;
  readonly body?: string;
  readonly headers?: Readonly<Record<string, string>>;
  /** It ends here, whatever it said its length was. */
  readonly breaksOff?: boolean;
}

/** A server that answers as `answers` say, by method, depth and path. */
async function serve(answers: Readonly<Record<string, Answer>>) {
  server?.closeAllConnections();
  server?.close();
  const asked: string[] = [];
  server = createServer((request, response) => {
    const depth = request.headers.depth;
    const what = `${request.method ?? ""}${typeof depth === "string" ? depth : ""} ${request.url ?? ""}`;
    asked.push(what);
    const { status, body = "", headers = {}, breaksOff } = answers[what] ?? { status: 204 };
    request.resume();
    request.on("end", () => {
      response.writeHead(status, headers);
      if (breaksOff) response.write(body, () => response.destroy());
      else response.end(body);
    });
  });
  await new Promise<void>((ready) => server?.listen(0, "127.0.0.1", ready));
  const unsent: { path: string; text: string }[] = [];
  const { port } = server.address() as AddressInfo;
  const web = openWebFolder(
    here(port),
    "dav",
    scratch,
    (path, name) => {
      unsent.push({ path, text: readFileSync(name, "utf8") });
      return Promise.resolve();
    },
    () => {},
  );
  return { asked, unsent, ...web };
}

const here = (port: number) => ({
  secure: false,
  host: "127.0.0.1",
  port,
  login: null,
  address: () => Promise.resolve(null),
});

const about = (href: string, size: number | null) =>
  `<response><href>${href}</href><propstat><prop>${
    size === null
      ? "<resourcetype><collection/></resourcetype>"
      : `<resourcetype/><getcontentlength>${String(size)}</getcontentlength>`
  }</prop><status>HTTP/1.1 200 OK</status></propstat></response>`;
const said = (...parts: string[]): Answer => ({
  status: 207,
  body: `<multistatus xmlns="DAV:">${parts.join("")}</multistatus>`,
});
const FOLDER = about("/dav/old/", null);

test("a folder is deleted only when the server says clearly that nothing is in it", async () => {
  const unclear: Answer[] = [
    said(FOLDER, about("/dav/old/caf%E9.txt", 3)),
    // Under another name than it was asked for.
    said(about("/files/old/", null), about("/files/old/a", 3)),
    said(about("/files/old/", null)),
    said(
      FOLDER,
      "<response><href>/dav/old/secret</href><status>HTTP/1.1 403 Forbidden</status></response>",
    ),
    said(FOLDER, "<response><href>/dav/old/x</href></response>"),
    said(FOLDER, "<!-- "),
    { status: 207, body: `<multistatus xmlns="DAV:">${FOLDER}` },
    said(),
  ];
  for (const answer of unclear) {
    const web = await serve({
      "PROPFIND1 /dav/old/": answer,
      "PROPFIND0 /dav/old": said(FOLDER),
      "PROPFIND0 /dav/new": said(about("/dav/new", null)),
    });
    expect(web.volume.removeFolder("/old", signal)).rejects.toThrow();
    expect(web.volume.rename("/new", "/old", true, signal)).rejects.toThrow();
    expect(web.asked.filter((each) => /^(DELETE|MOVE)/.test(each))).toEqual([]);
    await web.close();
  }
  const { volume, asked } = await serve({ "PROPFIND1 /dav/old/": said(FOLDER) });
  await volume.removeFolder("/old", signal);
  expect(asked).toContain("DELETE /dav/old/");
});

test("a folder that came into a file's place is not deleted with all that is in it", async () => {
  const { volume, asked } = await serve({
    "PROPFIND0 /dav/a": said(about("/dav/a", 3)),
    "PROPFIND0 /dav/b": said(about("/dav/b/", null)),
  });
  expect(volume.remove("/b", signal)).rejects.toMatchObject({ code: "EISDIR" });
  await volume.remove("/a", signal);
  expect(asked.filter((each) => each.startsWith("DELETE"))).toEqual(["DELETE /dav/a"]);
});

test("only a server that says there is nothing has a new file made", async () => {
  const refused = `<response><href>/dav/a</href><status>HTTP/1.1 403 Forbidden</status></response>`;
  const { volume, asked } = await serve({
    "PROPFIND0 /dav/a": said(refused),
    "PROPFIND0 /dav/b": { status: 404 },
    "PUT /dav/b": { status: 201 },
  });
  const ways = { read: true, write: true, create: "any" } as const;
  expect(volume.open("/a", ways, signal)).rejects.toMatchObject({ code: "EACCES" });
  expect(asked).not.toContain("PUT /dav/a");
  await volume.open("/b", ways, signal);
  expect(asked).toContain("PUT /dav/b");
});

test("a file that came here in part is not sent back", async () => {
  const { volume, asked } = await serve({
    "PROPFIND0 /dav/a": said(about("/dav/a", 10)),
    "GET /dav/a": {
      status: 200,
      body: "01234",
      headers: { "Content-Length": "10" },
      breaksOff: true,
    },
  });
  const file = await volume.open("/a", { read: true, write: true }, signal);
  expect(file.write(0, new Uint8Array([65]), signal)).rejects.toThrow();
  await file.close(signal);
  expect(asked.filter((each) => each.startsWith("PUT"))).toEqual([]);
});

test("a file the server does not take is kept", async () => {
  const { volume, unsent } = await serve({
    "PROPFIND0 /dav/a": { status: 404 },
    "PUT /dav/a": { status: 507 },
  });
  // (Making it is refused already.)
  const ways = { read: false, write: true, create: "new" } as const;
  expect(volume.open("/a", ways, signal)).rejects.toMatchObject({ code: "ENOSPC" });
  const second = await serve({
    "PROPFIND0 /dav/a": said(about("/dav/a", 0)),
    "PUT /dav/a": { status: 507 },
  });
  const file = await second.volume.open("/a", { read: false, write: true }, signal);
  await file.write(0, new TextEncoder().encode("hello"), signal);
  expect(file.close(signal)).rejects.toMatchObject({ code: "ENOSPC" });
  expect(unsent).toEqual([]);
  expect(second.unsent).toEqual([{ path: "/a", text: "hello" }]);
});

/** A server that keeps a table of its files, as Nextcloud does: a row for each
 *  spelling it was asked for. Its disk takes capitals for the same if it is
 *  `isLoose`. `onMove`: what is done before a move; false refuses it. */
async function serveTable(
  begin: Readonly<Record<string, string>>,
  isLoose: boolean,
  onMove: (nth: number, disk: Map<string, string>) => boolean = () => true,
) {
  const disk = new Map(Object.entries(begin));
  const real = (name: string) =>
    [...disk.keys()].find((each) =>
      isLoose ? each.toLowerCase() === name.toLowerCase() : each === name,
    );
  const rows = new Map<string, { size: number; at: number }>();
  let clock = 0;
  const row = (name: string) => {
    const is = real(name);
    // Each row has the time at which it was made.
    if (!rows.has(name) && is !== undefined)
      rows.set(name, { size: disk.get(is)?.length ?? 0, at: ++clock });
    return rows.get(name);
  };
  for (const name of disk.keys()) row(name);
  const moves: { from: string; to: string; overwrite: unknown }[] = [];
  const deleted: string[] = [];
  const nameIn = (url: string) => decodeURIComponent(url.slice(url.lastIndexOf("/") + 1));
  const tells = (name: string, { size, at }: { size: number; at: number }) =>
    `<response><href>/dav/${encodeURIComponent(name)}</href><propstat><prop><resourcetype/><getcontentlength>${String(size)}</getcontentlength><getlastmodified>${new Date(at * 1000).toUTCString()}</getlastmodified></prop><status>HTTP/1.1 200 OK</status></propstat></response>`;
  const answer = ({ method, url = "", headers }: IncomingMessage): Answer => {
    const name = nameIn(url);
    if (method === "PROPFIND") {
      if (headers.depth === "1")
        return said(about("/dav/", null), ...Array.from(rows, ([each, is]) => tells(each, is)));
      const is = row(name);
      return is ? said(tells(name, is)) : { status: 404 };
    }
    if (method === "DELETE") {
      deleted.push(name);
      disk.delete(real(name) ?? "");
      rows.delete(name);
      return { status: 204 };
    }
    const to = nameIn(headers.destination as string);
    moves.push({ from: name, to, overwrite: headers.overwrite });
    if (!onMove(moves.length, disk)) return { status: 503 };
    if (!row(name)) return { status: 404 };
    if (row(to)) {
      if (headers.overwrite !== "T") return { status: 412 };
      disk.delete(real(to) ?? "");
      rows.delete(to);
    }
    const is = real(name);
    if (is === undefined) return { status: 403 };
    disk.set(to, disk.get(is) ?? "");
    disk.delete(is);
    rows.set(to, rows.get(name) ?? { size: 0, at: 0 });
    rows.delete(name);
    return { status: 201 };
  };
  server?.closeAllConnections();
  server?.close();
  server = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      const { status, body } = answer(request);
      response.writeHead(status);
      response.end(body);
    });
  });
  await new Promise<void>((ready) => server?.listen(0, "127.0.0.1", ready));
  const { port } = server.address() as AddressInfo;
  const asides: { path: string; aside: string }[] = [];
  const { volume } = openWebFolder(
    here(port),
    "dav",
    scratch,
    () => Promise.resolve(),
    (path, aside) => asides.push({ path, aside }),
  );
  return { volume, disk, moves, deleted, asides };
}
const codeOf = (work: Promise<unknown>) =>
  work.then(
    () => null,
    (error: unknown) => (error as { code?: unknown }).code,
  );

test("one file that a server has two rows for is not lost", async () => {
  const { volume, disk, moves, deleted, asides } = await serveTable({ Notes: "mine" }, true);
  const [one, other] = [await volume.stat("/Notes", signal), await volume.stat("/notes", signal)];
  // Two times, and both in the list: as of two files.
  expect(one?.modifiedAt).not.toBe(other?.modifiedAt);
  expect((await volume.list("/", signal)).map(({ name }) => name)).toEqual(["Notes", "notes"]);
  expect(await codeOf(volume.rename("/Notes", "/notes", true, signal))).toBe("EEXIST");
  expect([...disk.values()]).toEqual(["mine"]);
  expect([...disk.keys()].map((name) => name.toLowerCase())).toEqual(["notes"]);
  expect(deleted).toEqual([]);
  expect(asides).toEqual([]);
  expect(moves.map(({ overwrite }) => overwrite)).toEqual(moves.map(() => "F"));
});

test("a file takes another's place, which goes only then", async () => {
  const web = await serveTable({ ".part": "newer", "a.txt": "old" }, false);
  await web.volume.rename("/.part", "/a.txt", true, signal);
  expect([...web.disk]).toEqual([["a.txt", "newer"]]);
  const [first, second] = web.moves;
  expect(first).toMatchObject({ from: "a.txt", overwrite: "F" });
  // Whoever finds it knows what it is.
  expect(first?.to).toMatch(/^a\.[0-9a-f]{8}\.txt$/);
  expect(second).toEqual({ from: ".part", to: "a.txt", overwrite: "F" });
  expect(web.deleted).toEqual([first?.to ?? ""]);
  await web.volume.rename("/a.txt", "/b.txt", true, signal);
  expect(web.moves.at(-1)).toEqual({ from: "a.txt", to: "b.txt", overwrite: "F" });
  expect(web.moves).toHaveLength(3);
});

test("where the second step fails, nothing is deleted, and the file has its name again", async () => {
  const web = await serveTable({ ".part": "newer", "a.txt": "old" }, false, (nth) => nth !== 2);
  expect(await codeOf(web.volume.rename("/.part", "/a.txt", true, signal))).toBe("EIO");
  expect(Object.fromEntries(web.disk)).toEqual({ ".part": "newer", "a.txt": "old" });
  expect([web.deleted, web.asides]).toEqual([[], []]);
});

test("a server that calls the folder something else is not connected to", async () => {
  const web = await serve({ "PROPFIND0 /dav": said(about("/files/", null)) });
  expect(web.check()).rejects.toThrow("/files/");
});

test("a server is asked for its certificate by its name, and by no name when it is a number", async () => {
  let hello = "";
  const listener = createListener((socket) => {
    socket.on("error", () => {});
    socket.once("data", (bytes) => {
      hello = bytes.toString("latin1");
      socket.destroy();
    });
  });
  await new Promise<void>((ready) => listener.listen(0, "127.0.0.1", ready));
  const { port } = listener.address() as AddressInfo;
  const ask = async (host: string) => {
    hello = "";
    const address = () => Promise.resolve("127.0.0.1");
    const failed: unknown = await webFolders({
      secure: true,
      host,
      port,
      login: null,
      address,
    }).catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(Error);
    return hello;
  };
  expect(await ask("nas.local")).toContain("nas.local");
  const byNumber = await ask("192.0.2.7");
  expect(byNumber.length).toBeGreaterThan(0);
  expect(byNumber).not.toContain("192.0.2.7");
  listener.close();
});
