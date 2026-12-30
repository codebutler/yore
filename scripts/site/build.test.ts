// Renders the whole real site twice, at a root and under a path, without
// writing it: content that no longer fits the site fails here.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  buildClientScript,
  buildSite,
  parseBuildArgs,
  renderSite,
  sitemapEntries,
} from "./build.ts";
import { forTheWeb, loadSiteContent, type SiteContent } from "./content.ts";
import { brokenLinks } from "./links.ts";
import { indexJson, notFoundPage, postsJson, searchJson, type PageContext } from "./pages.ts";
import { createSite, WELCOME } from "./site.ts";
import { themeCss } from "./theme.ts";
import { treeJson } from "./tree.ts";

const REPO = resolve(import.meta.dir, "../..");
/** The CI runner shares its processors with other jobs. */
const SLOW = 120_000;

let content: SiteContent;
beforeAll(async () => {
  content = await loadSiteContent(REPO);
}, SLOW);

const contextFor = (baseUrl: string): PageContext => ({
  site: createSite(content, baseUrl),
  version: "test",
});

/** What the build writes beside the pages. */
const hasFile = (path: string): boolean =>
  path.startsWith("/assets/") || path === "/blog/feed.xml" || existsSync(join(REPO, path));

describe.each([
  ["https://docs.yore.computer", ""],
  ["https://codebutler.github.io/yore", "/yore"],
])("the site at %s", (baseUrl, base) => {
  let ctx: PageContext;
  let pages: Map<string, string>;
  const page = (route: string): string => {
    const html = pages.get(route);
    if (html === undefined) throw new Error(`No page at ${route}`);
    return html;
  };
  beforeAll(() => {
    ctx = contextFor(baseUrl);
    pages = renderSite(ctx);
  }, SLOW);
  // 140 MB of HTML each: let one site go before the next.
  afterAll(() => {
    pages.clear();
  });

  test("every post and every Help topic has a page", () => {
    for (const { urlPath } of [...content.posts, ...content.helpPages]) {
      expect(pages.has(urlPath)).toBe(true);
    }
  });

  test(
    "every link, picture and anchor resolves",
    () => {
      const all = new Map([...pages, ["/404.html", notFoundPage(ctx)]]);
      expect(brokenLinks(all, base, hasFile)).toEqual([]);
    },
    SLOW,
  );

  test("nothing is loaded from another origin", () => {
    const remote =
      / (?:src|poster)="(?:https?:)?\/\/|<link rel="(?:stylesheet|preload|icon)" href="(?:https?:)?\/\//;
    expect([...pages].filter(([, html]) => remote.test(html)).map(([route]) => route)).toEqual([]);
  });

  test("ids are unique within a page", () => {
    const repeated = [...pages].filter(([, html]) => {
      const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
      return new Set(ids).size !== ids.length;
    });
    expect(repeated.map(([route]) => route)).toEqual([]);
  });

  test("a page says what it is to search engines and link previews", () => {
    const html = page("/docs/apps/calc/");
    expect(html).toContain("<title>Calc | Yore</title>");
    expect(html).toContain(`<link rel="canonical" href="${baseUrl}/docs/apps/calc/">`);
    expect(html).toContain('<meta property="og:title" content="Calc">');
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image">');
    expect(html).toMatch(/<meta name="description" content="[^"]{20,}">/);
    expect(structured(html).map((d) => d["@type"])).toEqual(["TechArticle", "BreadcrumbList"]);
    expect(structured(page("/")).map((d) => d["@type"])).toEqual(["WebSite"]);
    expect(notFoundPage(ctx)).toContain('<meta name="robots" content="noindex">');
  });

  test("light and dark mode follow system preference without a toolbar toggle", () => {
    const home = page("/");
    expect(home).not.toContain('class="scheme"');
    expect(home).toContain(
      `<source srcset="${base}/assets/hero-dark.png" media="(prefers-color-scheme: dark)">`,
    );
    expect(home).toContain(`<img src="${base}/assets/hero-light.png"`);
    expect(home).toContain('<a class="by" href="https://codebutler.com">by codebutler</a>');
  });

  test("a post carries its date, pull request and breadcrumbs", () => {
    const post = content.posts.find((p) => /^\d+$/.test(p.meta.pr ?? ""));
    if (!post) throw new Error("No post gives a bare pull request number");
    const html = page(post.urlPath);
    expect(html).toContain(`href="https://github.com/codebutler/yore/pull/${post.meta.pr ?? ""}"`);
    const [article, crumbs] = structured(html);
    expect(article).toMatchObject({ "@type": "BlogPosting", datePublished: post.meta.date });
    expect(crumbs).toMatchObject({ "@type": "BreadcrumbList" });
  });

  test("addresses the page script reads carry the base path", () => {
    expect(page("/")).toContain(`data-base="${base}"`);
    const addresses = [
      ...searchJson(ctx.site).map((row) => row[2]),
      ...indexJson(ctx.site).pages.map((address) => address.replace(/#.*/, "")),
      ...postsJson(ctx.site).map((row) => row[2]),
      ...Object.values(treeJson(ctx.site)).flatMap((rows) => rows.map((row) => row.u)),
    ];
    expect(
      addresses.filter((u) => !u.startsWith(`${base}/`) || !pages.has(u.slice(base.length))),
    ).toEqual([]);
  });

  test("Help's tree is open at the page, and Welcome shows every section", () => {
    const open = (html: string): string[] =>
      [...html.matchAll(/data-branch="([^"]+)" aria-expanded="true"/g)].map((m) => m[1] ?? "");
    const calc = page("/docs/apps/calc/");
    expect(open(calc)).toHaveLength(2);
    expect(calc).toMatch(/<a [^>]*aria-current="page"[^>]*><span>Calc<\/span>/);
    expect(open(page(WELCOME.path))).toHaveLength(
      content.helpOutline.nodes.filter((node) => node.children?.length).length,
    );
  });

  test("every name in Help's Index leads to a page", () => {
    const { names, pages: addresses } = indexJson(ctx.site);
    expect(names.length).toBeGreaterThan(1000);
    expect(names.filter(([, place]) => addresses[place] === undefined)).toEqual([]);
  });

  test("the sitemap lists every page a search engine may show, posts with their day", () => {
    const entries = sitemapEntries(ctx.site, pages.keys());
    const listed = new Set(entries.map((entry) => entry.path));
    const hidden = [...pages].filter(([, html]) => html.includes('content="noindex"'));
    expect(hidden.length).toBeGreaterThan(0);
    expect(hidden.filter(([route]) => listed.has(route))).toEqual([]);
    expect(entries).toHaveLength(pages.size - hidden.length);
    const [newest] = content.posts;
    expect(entries.find((e) => e.path === newest?.urlPath)?.lastmod).toBe(
      newest?.meta.date.slice(0, 10),
    );
  });
});

function structured(html: string): Record<string, unknown>[] {
  return [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(
    (m) => JSON.parse(m[1] ?? "") as Record<string, unknown>,
  );
}

test("Help's text does not point at the desktop window around it", () => {
  for (const id of ["welcome", "ref"]) {
    const page = content.helpPageById.get(id);
    expect(page?.markdown).toBeString();
    expect(`${page?.markdown ?? ""}${page?.wrenMarkdown ?? ""}`).not.toMatch(
      /list on the left|language menu/i,
    );
  }
  expect(forTheWeb("Keep this. Pick a topic from the list on the left.")).toBe("Keep this.");
});

test("the stylesheet takes its colours and icons from the desktop", () => {
  const css = themeCss(REPO);
  expect(css).toContain("--accent: light-dark(rgb(");
  expect(css).toContain('--i-notebook: url("data:image/svg+xml,');
  const own = readFileSync(join(import.meta.dir, "site.css"), "utf8");
  const defined = new Set([...`${css}${own}`.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]));
  const used = [...own.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]);
  expect(used.filter((name) => !defined.has(name))).toEqual([]);
});

test("the page script builds to one plain script", async () => {
  const script = await buildClientScript();
  expect(script).not.toMatch(/\b(?:import|export)\b[\s{*]/);
  expect(script).toContain("tree.json");
});

describe("options", () => {
  test("defaults and trailing slashes", () => {
    expect(parseBuildArgs([])).toEqual({
      outDir: join(REPO, ".site-dist"),
      baseUrl: "https://docs.yore.computer",
      symlinkAssets: false,
    });
    expect(
      parseBuildArgs(["--base-url", "https://x.github.io/yore/", "--cname", "a.b"]),
    ).toMatchObject({
      baseUrl: "https://x.github.io/yore",
      cname: "a.b",
    });
  });

  test.each([[["--style", "yore"]], [["--out"]], [["--base-url", "docs.yore.computer"]]])(
    "%p is refused",
    (argv) => {
      expect(() => parseBuildArgs(argv)).toThrow();
    },
  );

  test("a folder with other files in it is never cleared", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yore-site-"));
    try {
      writeFileSync(join(dir, "mine.txt"), "keep");
      const refusal = (outDir: string): Promise<string> =>
        buildSite({ baseUrl: "https://x.y", symlinkAssets: true, outDir }).then(
          () => "built",
          String,
        );
      expect(await refusal(dir)).toContain("did not write");
      expect(await refusal(REPO)).toContain("holds the repository");
      expect(existsSync(join(dir, "mine.txt"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
});
