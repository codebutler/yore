import { describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  LOCAL_FILE_LABEL,
  answersLocalRequest,
  isSameLocalOrigin,
  matchLocalFileHost,
  renderNoFolderPage,
  vfsPathFromRequestPath,
} from "./local-gateway-host.ts";
import { createNativeVfs } from "../../apps/internal/native-app-vfs.ts";
import { bindFileSystem } from "../../files/internal/files-binding.ts";
import { serveLocalFileRequest } from "./local-gateway.ts";
import { registerPageVmFactory } from "../render.ts";
import { bindWebDocumentHost } from "../../../platform/web-document-host.ts";
import { getLog } from "../request-log.ts";
import { getProxyTable } from "../../vnet/internal/proxy/registry.ts";
import { bindAppRuntime } from "../../apps.ts";
import * as dialog from "../../dialog.ts";
import * as files from "../../files.ts";
import { handleConnection } from "./proxy.ts";
import { WELCOME_TO_YORENET_PATH } from "./system-pages.ts";

const ZONES = ["yore.internal", "buzz.internal"];
const LOCAL = "local.yore.internal";
const SITE = "site.yore.internal";

describe("matchLocalFileHost", () => {
  test("matches local.<zone> and site.<zone>", () => {
    expect(matchLocalFileHost("local.yore.internal", ZONES)).toBe("yore.internal");
    expect(matchLocalFileHost("local.yore.internal:80", ZONES)).toBe("yore.internal");
    expect(matchLocalFileHost("LOCAL.YORE.INTERNAL", ZONES)).toBe("yore.internal");
    expect(matchLocalFileHost("site.buzz.internal", ZONES)).toBe("buzz.internal");
  });

  test("rejects peer hosts and unknown zones", () => {
    expect(matchLocalFileHost("alice-abcd.efgh.yore.internal", ZONES)).toBeNull();
    expect(matchLocalFileHost("local.other.internal", ZONES)).toBeNull();
    expect(matchLocalFileHost("site.example.com", ZONES)).toBeNull();
    expect(matchLocalFileHost(undefined, ZONES)).toBeNull();
  });

  test("label constant is local", () => {
    expect(LOCAL_FILE_LABEL).toBe("local");
  });
});

describe("vfsPathFromRequestPath", () => {
  test("normalizes and decodes", () => {
    expect(vfsPathFromRequestPath("/Home/Sites/index.md")).toBe("/Home/Sites/index.md");
    expect(vfsPathFromRequestPath("Home/x")).toBe("/Home/x");
    expect(vfsPathFromRequestPath("/Home/%20x")).toBe("/Home/ x");
  });

  test("resolves .. by popping the preceding segment (not a subtree jail — see isSameLocalOrigin for the real access boundary)", () => {
    expect(vfsPathFromRequestPath("/Home/../Etc/passwd")).toBe("/Etc/passwd");
    expect(vfsPathFromRequestPath("/Home/foo/../../Etc")).toBe("/Etc");
    expect(vfsPathFromRequestPath("/../Home")).toBe("/Home");
  });
});

describe("isSameLocalOrigin", () => {
  const HOST = "local.yore.internal";

  test("allows an absent header (top-level navigation, address-bar entry)", () => {
    expect(isSameLocalOrigin(HOST, undefined)).toBe(true);
    expect(isSameLocalOrigin(HOST, "")).toBe(true);
  });

  test("allows a header naming this same origin", () => {
    expect(isSameLocalOrigin(HOST, "http://local.yore.internal")).toBe(true);
    expect(isSameLocalOrigin(HOST, "http://local.yore.internal/some/page")).toBe(true);
    expect(isSameLocalOrigin(HOST, "http://LOCAL.YORE.INTERNAL:80/x")).toBe(true);
  });

  test("rejects a header naming a different origin", () => {
    expect(isSameLocalOrigin(HOST, "https://evil.example.com/")).toBe(false);
    expect(isSameLocalOrigin(HOST, "http://alice-abcd.efgh.yore.internal/")).toBe(false);
  });

  test("rejects a malformed header", () => {
    expect(isSameLocalOrigin(HOST, "not a url")).toBe(false);
  });
});

describe("answersLocalRequest", () => {
  const HOST = "local.yore.internal";
  const SELF = "http://local.yore.internal";
  const asks = (method: string, origin?: string, path = "/home/diary.txt", referer?: string) =>
    answersLocalRequest(HOST, { method, path, origin, referer });

  test("what a page of an origin of its own asks for as itself is refused", () => {
    for (const method of ["GET", "HEAD", "POST"]) expect(asks(method, "null")).toBe(false);
  });

  test("what such a page shows, and links to, is answered", () => {
    expect(asks("GET")).toBe(true);
    expect(asks("GET", undefined, "/home/cat.png", `${SELF}/home/page.html`)).toBe(true);
  });

  test("a link or a picture may lead from one of the two hosts to the other", () => {
    const from = (host: string, method: string, page: string, origin?: string) =>
      answersLocalRequest(host, { method, path: "/home/x", origin, referer: `http://${page}/` });
    const site = "site.yore.internal";
    for (const [to, page] of [
      [HOST, site],
      [site, HOST],
    ] as const) {
      expect(from(to, "GET", page)).toBe(true);
      // What a script reads, and a form.
      expect(from(to, "GET", page, `http://${page}`)).toBe(false);
      expect(from(to, "POST", page)).toBe(false);
      expect(from(to, "POST", page, `http://${page}`)).toBe(false);
    }
    expect(from(site, "GET", "site.buzz.internal")).toBe(false);
    expect(from(site, "GET", "example.com")).toBe(false);
  });

  test("a form is answered only from the gateway's own origin", () => {
    expect(asks("POST", SELF)).toBe(true);
    expect(asks("POST")).toBe(false);
    expect(asks("POST", "null", "/home/Site/book.md", `${SELF}/home/Site/book.md`)).toBe(false);
  });

  test("a browser that sends no Origin says where a form is from with the Referer", () => {
    expect(asks("POST", undefined, "/home/Site/book.md", `${SELF}/home/Site/book.md`)).toBe(true);
    for (const from of ["http://example.com/", "http://local.yore.internal.example.com/", "x"])
      expect(asks("POST", undefined, "/home/Site/book.md", from)).toBe(false);
  });

  test("any page may have Yore's own fonts, and nothing else there", () => {
    for (const path of ["/.yore/fonts.css", "/.yore/fonts/VT323.woff2"]) {
      expect(asks("GET", "null", path)).toBe(true);
      expect(asks("POST", "null", path)).toBe(false);
      expect(asks("GET", "https://example.com", path)).toBe(false);
      expect(asks("GET", "null", path, "https://example.com/")).toBe(false);
    }
    for (const path of [
      "/.yore/open/mail%3Acompose",
      "/.yore/submit/yore%3A%2F%2Fa%2F",
      "/.yore/fonts/../open/mail%3Acompose",
      "/home/.yore/fonts.css",
    ])
      expect(asks("GET", "null", path)).toBe(false);
  });
});

describe("renderNoFolderPage", () => {
  test("names the folder, escaped, and lists nothing", () => {
    const html = renderNoFolderPage("/System/<x>/");
    expect(html).toContain("<title>/System/&lt;x&gt; has no page</title>");
    expect(html).not.toContain("<a ");
  });
});

describe("serveLocalFileRequest", () => {
  test("serves bundled /System/Web welcome page via site-root VFS readBlob under Bun/native", async () => {
    const dir = await mkdtemp(join(tmpdir(), "local-gateway-native-"));
    const vfs = createNativeVfs({ rootDirectory: dir, catalog: [] });
    const release = bindFileSystem(vfs);
    try {
      const response = await serveLocalFileRequest({
        path: encodeURI(WELCOME_TO_YORENET_PATH),
        method: "GET",
        host: LOCAL,
      });
      expect(response.status).toBe(200);
      expect(response.headers?.["content-type"]).toContain("text/html");
      expect(typeof response.body).toBe("string");
      expect(response.body as string).toContain("Welcome to YoreNet");

      const head = await serveLocalFileRequest({
        path: encodeURI(WELCOME_TO_YORENET_PATH),
        method: "HEAD",
        host: LOCAL,
      });
      expect(head.status).toBe(200);
      expect(head.body).toBe("");
    } finally {
      release();
      await vfs.dispose();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

/** The browser's filesystem with these pages, as records of `type`. */
function bindPages(
  disk: Record<string, string | Uint8Array<ArrayBuffer>>,
  type: "webpage" | "note" | "file" = "webpage",
) {
  const entry = (path: string) => ({
    type,
    path,
    name: path.replace(/^.*\//, ""),
    // A file on a real disk keeps its text to itself.
    ...(type === "file" ? {} : { body: disk[path] }),
  });
  const isFolder = (path: string) => Object.keys(disk).some((each) => each.startsWith(`${path}/`));
  const fake = {
    folder: () => "/home/Site",
    appDataFolder: (id: string) => `/home/data/${id}`,
    resolveAlias: (path: string) =>
      Promise.resolve(path === "/home/Site/alias.md" ? entry("/home/Downloads/README.md") : null),
    stat: (path: string) =>
      Promise.resolve(disk[path] ? entry(path) : isFolder(path) ? { type: "folder", path } : null),
    readBlob: (path: string) => Promise.resolve(new Blob([disk[path] ?? ""])),
    list: (path: string) =>
      Promise.resolve(
        Object.keys(disk)
          .filter((each) => each.startsWith(`${path}/`))
          .map(entry),
      ),
  };
  return bindFileSystem(fake as unknown as Parameters<typeof bindFileSystem>[0]);
}
const get = (path: string, host = LOCAL) => serveLocalFileRequest({ path, method: "GET", host });
/** Where a request for `path` at `host` is sent. */
const sentTo = async (path: string, host = LOCAL) => {
  const answer = await get(path, host);
  expect([path, answer.status, answer.body]).toEqual([path, 307, ""]);
  return answer.headers?.["location"];
};

test("a page whose script cannot run answers why, never its source", async () => {
  registerPageVmFactory(() => Promise.reject(new Error("no Wren here")));
  const release = bindPages({ "/home/Site/counter.md": "<?wren var secret = 1 ?>" });
  try {
    const failed = await get("/home/Site/counter.md", SITE);
    expect(failed.status).toBe(500);
    expect(failed.body).toBe("The script in this page did not run. no Wren here.");
    expect(getLog().at(-1)).toMatchObject({ path: "/home/Site/counter.md", ok: false });
    expect(getLog().at(-1)?.error).toContain("no Wren here");
  } finally {
    release();
  }
});

test("a real disk's files are pages: a folder's index, Markdown, a document as it is", async () => {
  const LATIN = Uint8Array.from("<!doctype html><meta charset=latin1>\xe9", (c) => c.charCodeAt(0));
  const release = bindPages(
    {
      "/home/Site/index.html": LATIN,
      "/home/Site/notes.md": "# Notes",
      "/home/Site/counter.md": "<?wren var secret = 1 ?>",
      "/home/Downloads/page.html": LATIN,
    },
    "file",
  );
  registerPageVmFactory(() => Promise.reject(new Error("no Wren here")));
  try {
    expect(await sentTo("/home/Site", SITE)).toBe(`//${SITE}/home/Site/`);
    expect((await get("/home/Site/", SITE)).body).toEqual(LATIN);
    expect((await get("/home/Downloads/page.html")).body).toEqual(LATIN);
    expect(await sandboxOf("/home/Downloads/page.html")).not.toContain("allow-same-origin");
    // Which is no folder, and asks as one.
    expect((await get("/home/Site/notes.md/", SITE)).status).toBe(404);
    expect((await get("/home/Site/notes.md", SITE)).body).toContain("<h1");
    const failed = await get("/home/Site/counter.md", SITE);
    expect([failed.status, failed.body]).toEqual([
      500,
      "The script in this page did not run. no Wren here.",
    ]);
  } finally {
    release();
  }
});

test("a script runs in a page of the user's own site, and in no other file", async () => {
  let ran = 0;
  registerPageVmFactory(() => {
    ran++;
    return Promise.reject(new Error("it ran"));
  });
  const PHP = "<!doctype html><p>before <?= 1 ?> after";
  const README = '# PHP\n\n```\n<?= $name ?>\n```\n\n<?wren Store.set("n", 1) ?>';
  const disk = {
    "/home/Downloads/page.html": PHP,
    "/home/Downloads/README.md": README,
    "/home/Site2/page.html": PHP,
    "/home/Site/index.html": PHP,
    "/home/data/web/Public/page.md": README,
  };
  for (const type of ["webpage", "note"]) {
    const release = bindPages(disk, type);
    try {
      ran = 0;
      for (const path of ["/home/Downloads/page.html", "/home/Site2/", "/home/Site2/page.html"])
        expect([path, (await get(path)).body]).toEqual([path, PHP]);
      // An alias in the site is still to a page that is not in it.
      expect(await sentTo("/home/Site/alias.md", SITE)).toBe(`//${LOCAL}/home/Downloads/README.md`);
      const readme = await get("/home/Downloads/README.md");
      expect(readme.status).toBe(200);
      expect(readme.body).toContain("&lt;?= $name ?&gt;");
      const own = ["/home/Site/", "/home/Site/index.html", "/home/data/web/Public/page.md"];
      for (const path of own) await sentTo(path);
      expect(ran).toBe(0);
      for (const path of own) expect([path, (await get(path, SITE)).status]).toEqual([path, 500]);
      expect(ran).toBe(own.length);
    } finally {
      release();
    }
  }
});

/** The rights a page has, null for a page of the host's own origin. */
async function sandboxOf(path: string, method = "GET", host = LOCAL): Promise<string[] | null> {
  const answer = await serveLocalFileRequest({ path, method, host });
  expect([path, answer.status]).toEqual([path, 200]);
  const policy = answer.headers?.["content-security-policy"];
  if (policy === undefined) return null;
  const [name, ...rights] = policy.split(" ");
  expect(name).toBe("sandbox");
  return rights;
}

test("a neighbor's page shows, though looking it up does not fetch it", async () => {
  const at = "/Neighbors/ANN/Shared";
  const dir = await mkdtemp(join(tmpdir(), "yore-neighbors-page-"));
  const vfs = createNativeVfs({ rootDirectory: dir, catalog: [] });
  await vfs.init();
  const words: Record<string, string> = { "/page": "<!doctype html><p>Hello", "/note": "# Milk" };
  const record = (sub: string) => ({
    id: `far:${sub}`,
    name: sub.slice(1),
    type: sub === "/page" ? "webpage" : "note",
    path: sub,
  });
  let there = true;
  vfs.mount(at, {
    elsewhere: true,
    list: () => Promise.resolve(Object.keys(words).map(record)),
    stat: (sub) => Promise.resolve(sub in words ? record(sub) : null),
    read: (sub) =>
      there
        ? Promise.resolve({ ...record(sub), body: words[sub] })
        : Promise.reject(new Error("too large to send")),
  });
  const release = bindFileSystem(vfs);
  try {
    const page = await get(`${at}/page`);
    expect(page).toMatchObject({ status: 200, body: words["/page"] });
    expect(page.headers?.["content-security-policy"]).toBeTruthy();
    expect((await get(`${at}/note`)).body).toContain("Milk</h1>");
    there = false;
    expect(await get(`${at}/page`)).toMatchObject({ status: 404, body: "Not Found" });
  } finally {
    release();
    await vfs.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a page outside the user's own site has an origin of its own", async () => {
  const disk = {
    "/home/Downloads/page.html": "<!doctype html><script src=page.js></script>",
    "/home/Downloads/README.md": "# Read me",
    "/home/Site2/index.html": "<!doctype html>",
    "/home/Site/index.html": "<!doctype html>",
    "/home/data/web/Public/page.md": "# Mine",
  };
  for (const type of ["webpage", "note"]) {
    const release = bindPages(disk, type);
    try {
      for (const path of [
        "/home/Downloads/page.html",
        "/home/Downloads/README.md",
        "/home/Site/../Downloads/page.html",
        "/home/Site2/",
      ])
        for (const method of ["GET", "HEAD"]) {
          const rights = await sandboxOf(path, method);
          expect(rights).toContain("allow-scripts");
          expect(rights).toContain("allow-forms");
          expect(rights).toContain("allow-popups");
          expect(rights).toContain("allow-downloads");
          expect(rights).not.toContain("allow-same-origin");
        }
      for (const path of ["/home/Site/", "/home/Site/index.html", "/home/data/web/Public/page.md"])
        expect(await sandboxOf(path, "GET", SITE)).toBeNull();
    } finally {
      release();
    }
  }
});

test("each host has its own files and sends the rest to the other", async () => {
  const release = bindPages({
    "/home/Site/index.html": "<!doctype html>home",
    "/home/Site/a & b.html": "<!doctype html>",
    "/home/data/web/Public/index.html": "<!doctype html>",
    "/home/Site2/index.html": "<!doctype html>",
    "/home/diary.txt": "my diary",
  });
  const stat = spyOn(files, "stat");
  try {
    // An address leads to its page, a folder of the site to its home page.
    expect(await sentTo("/home/Site")).toBe(`//${SITE}/home/Site/index.html`);
    expect(await sentTo("/home/data/web/Public/index.html")).toBe(
      `//${SITE}/home/data/web/Public/index.html`,
    );
    const asked = await serveLocalFileRequest({
      path: "/home/Site/a%20%26%20b.html",
      query: { q: "2", flag: "" },
      search: "flag&q=1&q=%22",
      method: "HEAD",
      host: `${LOCAL}:80`,
    });
    expect(asked.headers?.["location"]).toBe(
      `//${SITE}:80/home/Site/a%20%26%20b.html?flag&q=1&q=%22`,
    );
    expect((await get("/home/Site/", SITE)).body).toContain("home");
    // What a folder's page names is in the folder.
    expect(await sentTo("/home/Site", SITE)).toBe(`//${SITE}/home/Site/`);
    expect(await sentTo("/home/Site2")).toBe(`//${LOCAL}/home/Site2/`);

    // The site's host has no other file, says nothing of one, and does not look.
    stat.mockClear();
    for (const path of ["/home/diary.txt", "/home/none.txt", "/home/Site2", "/home", "/"])
      expect(await sentTo(path, SITE)).toBe(`//${LOCAL}${path}`);
    expect(await sentTo("/home/Site/../diary.txt", SITE)).toBe(`//${LOCAL}/home/diary.txt`);
    expect(await sentTo("/home/Site/%2e%2e/diary.txt", SITE)).toBe(`//${LOCAL}/home/diary.txt`);
    expect(stat).not.toHaveBeenCalled();
    expect((await get("/home/Site/none.html", SITE)).status).toBe(404);
  } finally {
    stat.mockRestore();
    release();
  }
});

test("a site with no home page says so, and is sent back and forth no more", async () => {
  const release = bindPages({ "/home/Site/cat.png": "png" }, "file");
  try {
    expect(await sentTo("/home/Site", SITE)).toBe(`//${LOCAL}/home/Site`);
    const page = await get("/home/Site");
    expect([page.status, page.body]).toEqual([404, renderNoFolderPage("/home/Site")]);
  } finally {
    release();
  }
});

test("so has any other file that can be opened as a page", async () => {
  const release = bindPages(
    {
      "/home/Downloads/drawing.svg": "<svg/>",
      "/home/Downloads/page.html": "<!doctype html>",
      "/home/Downloads/page.xhtml": "<html/>",
      "/home/Downloads/feed.xml": "<feed/>",
      "/home/Downloads/page.js": "go()",
      "/home/Downloads/unknown": "?",
      "/home/Downloads/paper.pdf": "%PDF",
      "/home/Site/drawing.svg": "<svg/>",
    },
    "file",
  );
  try {
    for (const name of ["drawing.svg", "page.html", "page.xhtml", "feed.xml", "page.js", "unknown"])
      expect(await sandboxOf(`/home/Downloads/${name}`)).not.toContain("allow-same-origin");
    // An engine shows it in its own viewer, or offers to save it.
    expect(await sandboxOf("/home/Downloads/paper.pdf")).toBeNull();
    expect(await sandboxOf("/home/Site/drawing.svg", "GET", SITE)).toBeNull();

    // A page's scripts beside it run; a file that is none does not.
    const script = await get("/home/Downloads/page.js");
    expect(script.headers).toMatchObject({
      "content-type": "text/javascript",
      "x-content-type-options": "nosniff",
    });
    expect((await get("/home/Site/drawing.svg", SITE)).headers).toMatchObject({
      "x-content-type-options": "nosniff",
    });
  } finally {
    release();
  }
});

test("Yore's own fonts are for a page of any local origin", async () => {
  const release = bindWebDocumentHost({
    prepare: (html) => html,
    rewriteLinks: (html) => html,
    serveAsset: () =>
      Promise.resolve({ status: 200, headers: { "content-type": "font/woff2" }, body: "font" }),
  });
  try {
    const ask = (origin?: string) =>
      serveLocalFileRequest({
        path: "/.yore/fonts/VT323.woff2",
        method: "GET",
        host: LOCAL,
        origin,
      });
    expect((await ask("null")).headers).toEqual({
      "content-type": "font/woff2",
      "access-control-allow-origin": "null",
    });
    expect((await ask()).headers).toEqual({ "content-type": "font/woff2" });
    expect((await ask("https://example.com")).status).toBe(403);
  } finally {
    release();
  }
});

test("the gateway holds a page to its own origin", async () => {
  const releaseHost = bindWebDocumentHost({
    prepare: (html) => html,
    rewriteLinks: (html) => html.replace("yore://", "/.yore/open/yore%3A%2F%2F"),
    serveAsset: () => Promise.resolve({ status: 200, body: "font" }),
  });
  const releaseFiles = bindPages({
    "/home/Downloads/page.html": '<!doctype html><a href="yore://a">a</a>',
    "/home/diary.txt": "<!doctype html>my diary",
    "/home/Site/index.html": "<!doctype html>my site",
  });
  const table = getProxyTable();
  const previous = table.get(80);
  table.set(80, {
    appId: "surf",
    identity: "yore",
    port: 80,
    protocol: "tcp",
    dnsZone: "yore.internal",
    thunk: () => Promise.reject(new Error("unused in this test")),
  });
  const releaseApps = bindAppRuntime({
    APPS: { mail: { id: "mail", label: "Mail", kind: "app" } },
  } as never);
  const questions: string[] = [];
  const question = spyOn(dialog, "messageDialog").mockImplementation((message) => {
    questions.push(message);
    return Promise.resolve("Cancel");
  });
  let host = LOCAL;
  let ownSide = true;
  const ask = async (line: string, ...headers: string[]) => {
    let out = "";
    const request = [`${line} HTTP/1.1`, `Host: ${host}`, ...headers, "", ""];
    await handleConnection({
      peerKey: "",
      port: 80,
      protocol: "http",
      destAddr: "10.0.2.1",
      ownSide,
      socket: {
        readable: new Response(request.join("\r\n")).body as ReadableStream<Uint8Array>,
        writable: new WritableStream<Uint8Array>({
          write: (chunk) => void (out += new TextDecoder().decode(chunk)),
        }),
      },
    });
    return out;
  };
  try {
    const page = await ask("GET /home/Downloads/page.html");
    expect(page).toContain("200 OK");
    expect(page).toContain("content-security-policy: sandbox allow-scripts");
    expect(page).toContain("/.yore/open/yore%3A%2F%2Fa");

    // Its scripts: fetch and XHR, a form, a WebSocket.
    for (const [line, ...headers] of [
      ["GET /home/diary.txt"],
      ["HEAD /home/diary.txt"],
      ["GET /home/diary.txt", "Referer: http://local.yore.internal/home/Downloads/page.html"],
      ["POST /home/Site/book.md", "Content-Length: 0"],
      ["GET /home/diary.txt", "Connection: Upgrade", "Upgrade: websocket"],
    ] as const) {
      const answer = await ask(line, "Origin: null", ...headers);
      expect(answer).toStartWith("HTTP/1.1 403 ");
      expect(answer).not.toContain("diary");
    }
    expect(await ask("POST /home/Site/book.md", "Content-Length: 0")).toStartWith("HTTP/1.1 403 ");

    // An app link it shows as a picture or a frame, or fetches, as Surf's engine
    // asks for each: no Origin, and the Referer only names the gateway.
    const link = (...headers: string[]) =>
      ask("GET /.yore/open/mail%3Acompose", "Referer: http://local.yore.internal/", ...headers);
    for (const headers of [
      ["Accept: image/avif,image/webp,image/*;q=0.8,*/*;q=0.5", "Priority: u=5, i"],
      ["Accept: text/css,*/*;q=0.1", "Priority: u=2"],
      ["Accept: text/html,*/*;q=0.8", "Upgrade-Insecure-Requests: 1", "Priority: u=4"],
      ["Accept: */*", "Priority: u=4"],
    ])
      expect(await link(...headers)).toStartWith("HTTP/1.1 403 ");
    expect(questions).toEqual([]);
    // The page itself going there.
    const going = await link("Upgrade-Insecure-Requests: 1", "Priority: u=0, i");
    expect(going).toStartWith("HTTP/1.1 204 ");
    expect(questions).toEqual([
      "A page from your files wants to open Mail with this address:\n\nmail:compose",
    ]);

    // Its fonts, and its links to other files.
    const font = await ask("GET /.yore/fonts/VT323.woff2", "Origin: null");
    expect(font).toContain("access-control-allow-origin: null");
    expect(await ask("GET /home/diary.txt")).toContain("my diary");
    const toSite = await ask("GET /home/Site/index.html", `Referer: http://${LOCAL}/`);
    expect(toSite).toStartWith("HTTP/1.1 307 ");
    expect(toSite).toContain(`location: //${SITE}/home/Site/index.html\r\n`);

    // A page of the user's own site reads the site, and no other file.
    host = SITE;
    const own = [`Origin: http://${SITE}`, `Referer: http://${SITE}/home/Site/index.html`];
    const mine = await ask("GET /home/Site/index.html", ...own);
    expect(mine).toContain("my site");
    expect(mine).not.toContain("content-security-policy");
    const away = await ask("GET /home/diary.txt", ...own);
    expect(away).toStartWith("HTTP/1.1 307 ");
    expect(away).toContain(`location: //${LOCAL}/home/diary.txt\r\n`);
    host = LOCAL;
    // The engine follows, and says who asks.
    for (const origin of [`http://${SITE}`, "null"]) {
      const answer = await ask(
        "GET /home/diary.txt",
        `Origin: ${origin}`,
        `Referer: http://${SITE}/`,
      );
      expect(answer).toStartWith("HTTP/1.1 403 ");
      expect(answer).not.toContain("diary");
    }
    // Its links do lead there.
    expect(await ask("GET /home/diary.txt", `Referer: http://${SITE}/`)).toContain("my diary");

    // Neither host is there for another computer.
    ownSide = false;
    for (host of [LOCAL, SITE])
      expect(await ask("GET /home/Site/index.html")).toStartWith("HTTP/1.1 403 ");
  } finally {
    if (previous) table.set(80, previous);
    else table.delete(80);
    question.mockRestore();
    releaseApps();
    releaseFiles();
    releaseHost();
  }
});
