import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  LOCAL_FILE_LABEL,
  isSameLocalOrigin,
  matchLocalFileHost,
  renderNoFolderPage,
  vfsPathFromRequestPath,
} from "./local-gateway-host.ts";
import { createNativeVfs } from "../../apps/internal/native-app-vfs.ts";
import { bindFileSystem } from "../../files/internal/files-binding.ts";
import { serveLocalFileRequest } from "./local-gateway.ts";
import { PAGE_FAILED } from "../protocol.ts";
import { registerPageVmFactory } from "../render.ts";
import { getLog } from "../request-log.ts";
import { WELCOME_TO_YORENET_PATH } from "./system-pages.ts";

const ZONES = ["yore.internal", "buzz.internal"];

describe("matchLocalFileHost", () => {
  test("matches local.<zone>", () => {
    expect(matchLocalFileHost("local.yore.internal", ZONES)).toBe("yore.internal");
    expect(matchLocalFileHost("local.yore.internal:80", ZONES)).toBe("yore.internal");
    expect(matchLocalFileHost("LOCAL.YORE.INTERNAL", ZONES)).toBe("yore.internal");
  });

  test("rejects peer hosts and unknown zones", () => {
    expect(matchLocalFileHost("alice-abcd.efgh.yore.internal", ZONES)).toBeNull();
    expect(matchLocalFileHost("local.other.internal", ZONES)).toBeNull();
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
      });
      expect(response.status).toBe(200);
      expect(response.headers?.["content-type"]).toContain("text/html");
      expect(typeof response.body).toBe("string");
      expect(response.body as string).toContain("Welcome to YoreNet");

      const head = await serveLocalFileRequest({
        path: encodeURI(WELCOME_TO_YORENET_PATH),
        method: "HEAD",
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
function bindPages(disk: Record<string, string>, type = "webpage") {
  const entry = (path: string) => ({
    type,
    path,
    name: path.replace(/^.*\//, ""),
    body: disk[path],
  });
  const isFolder = (path: string) => Object.keys(disk).some((each) => each.startsWith(`${path}/`));
  const fake = {
    folder: () => "/home/Site",
    appDataFolder: (id: string) => `/home/data/${id}`,
    resolveAlias: (path: string) =>
      Promise.resolve(path === "/home/Site/alias.md" ? entry("/home/Downloads/README.md") : null),
    stat: (path: string) =>
      Promise.resolve(disk[path] ? entry(path) : isFolder(path) ? { type: "folder", path } : null),
    list: (path: string) =>
      Promise.resolve(
        Object.keys(disk)
          .filter((each) => each.startsWith(`${path}/`))
          .map(entry),
      ),
  };
  return bindFileSystem(fake as unknown as Parameters<typeof bindFileSystem>[0]);
}
const get = (path: string) => serveLocalFileRequest({ path, method: "GET" });

test("a page whose script cannot run answers an error, never its source or why", async () => {
  registerPageVmFactory(() => Promise.reject(new Error("no Wren here")));
  const release = bindPages({ "/home/Site/counter.md": "<?wren var secret = 1 ?>" });
  try {
    const failed = await get("/home/Site/counter.md");
    expect(failed.status).toBe(500);
    expect(failed.body).toBe(PAGE_FAILED);
    expect(getLog().at(-1)).toMatchObject({ path: "/home/Site/counter.md", ok: false });
    expect(getLog().at(-1)?.error).toContain("no Wren here");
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
      for (const path of ["/home/Downloads/page.html", "/home/Site2", "/home/Site2/page.html"])
        expect([path, (await get(path)).body]).toEqual([path, PHP]);
      // An alias in the site is still to a page that is not in it.
      for (const path of ["/home/Downloads/README.md", "/home/Site/alias.md"]) {
        const readme = await get(path);
        expect(readme.status).toBe(200);
        expect(readme.body).toContain("&lt;?= $name ?&gt;");
      }
      expect(ran).toBe(0);
      const own = ["/home/Site", "/home/Site/index.html", "/home/data/web/Public/page.md"];
      for (const path of own) expect([path, (await get(path)).status]).toEqual([path, 500]);
      expect(ran).toBe(own.length);
    } finally {
      release();
    }
  }
});
