#!/usr/bin/env bun
// Static site generator for Yore's documentation and development blog.
//
//   bun run build:site [--out <dir>] [--base-url <url>] [--cname <domain>]
//                      [--symlink-assets]
//
//   --out             where to write (default: .site-dist)
//   --base-url        the site's address, with a path when it is served under
//                     one: https://docs.yore.computer (the default) or
//                     https://codebutler.github.io/yore
//   --cname           write a CNAME file for a GitHub Pages custom domain
//   --symlink-assets  link blog/assets instead of copying it, for local previews
//
// Everything comes from the repository: the build and the built pages fetch
// nothing from anywhere else.

import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { BLOG_LEGACY_SCREENSHOTS, loadSiteContent } from "./content.ts";
import { atomFeed, robotsTxt, sitemapXml, type SitemapEntry } from "./feeds.ts";
import { brokenLinks } from "./links.ts";
import {
  blogIndexPage,
  docsPage,
  homePage,
  indexJson,
  monthPage,
  notFoundPage,
  postPage,
  postsJson,
  searchJson,
  topicPage,
  topicsPage,
  type PageContext,
} from "./pages.ts";
import { blogMonthPath, pathToOutputFile } from "./routes.ts";
import { createSite, dayOf, type Site } from "./site.ts";
import { themeCss } from "./theme.ts";
import { treeJson } from "./tree.ts";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const HERE = join(REPO_ROOT, "scripts/site");

export interface BuildOptions {
  readonly outDir: string;
  readonly baseUrl: string;
  readonly cname?: string;
  readonly symlinkAssets: boolean;
}

export function parseBuildArgs(argv: readonly string[]): BuildOptions {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      out: { type: "string", default: ".site-dist" },
      "base-url": { type: "string", default: "https://docs.yore.computer" },
      cname: { type: "string" },
      "symlink-assets": { type: "boolean", default: false },
    },
  });
  const baseUrl = values["base-url"];
  if (!/^https?:$/.test(URL.parse(baseUrl)?.protocol ?? "")) {
    throw new Error(`--base-url must be an http(s) address, got "${baseUrl}"`);
  }
  return {
    outDir: resolve(REPO_ROOT, values.out),
    baseUrl: baseUrl.replace(/\/+$/, ""),
    ...(values.cname?.trim() ? { cname: values.cname.trim() } : {}),
    symlinkAssets: values["symlink-assets"],
  };
}

/** Every page of the site, by route. */
export function renderSite(ctx: PageContext): Map<string, string> {
  const { site } = ctx;
  const { posts, helpPages } = site.content;
  const pages = new Map<string, string>([
    ["/", homePage(ctx)],
    ["/blog/", blogIndexPage(ctx)],
    ["/blog/tags/", topicsPage(ctx)],
  ]);
  for (const month of site.months.keys()) pages.set(blogMonthPath(month), monthPage(ctx, month));
  for (const topic of site.topics) pages.set(topic.path, topicPage(ctx, topic));
  for (const page of helpPages) pages.set(page.urlPath, docsPage(ctx, page));
  for (const post of posts) pages.set(post.urlPath, postPage(ctx, post));
  return pages;
}

/** The pages for search engines: not the months and topics, which only list
 *  posts. */
export function sitemapEntries(site: Site, routes: Iterable<string>): SitemapEntry[] {
  const lists = new Set([
    ...site.topics.map((topic) => topic.path),
    ...[...site.months.keys()].map(blogMonthPath),
  ]);
  const days = new Map(site.content.posts.map((post) => [post.urlPath, dayOf(post)]));
  return [...routes].flatMap((path) => {
    if (lists.has(path)) return [];
    const lastmod = days.get(path);
    return lastmod ? { path, lastmod } : { path };
  });
}

/** The folder is replaced whole, so only an empty one or an earlier build's. */
function clearOutput(outDir: string): void {
  if (`${REPO_ROOT}${sep}`.startsWith(`${outDir}${sep}`)) {
    throw new Error(`--out ${outDir} holds the repository`);
  }
  const files = existsSync(outDir) ? readdirSync(outDir) : [];
  if (files.length && !files.includes(".nojekyll")) {
    throw new Error(`--out ${outDir} holds files this build did not write`);
  }
  rmSync(outDir, { recursive: true, force: true });
}

/** The page script: client.ts as one plain script. */
export async function buildClientScript(): Promise<string> {
  const result = await Bun.build({
    entrypoints: [join(HERE, "client.ts")],
    target: "browser",
    format: "iife",
    minify: true,
  });
  const [output] = result.outputs;
  if (!output) throw new Error("client.ts did not build");
  return output.text();
}

/** The desktop's fonts the site uses, whole, each with its licence beside it
 *  (fonts/CORE-RENDERER-SOURCE.md says where they come from). */
const FONTS: readonly (readonly [from: string, to: string])[] = [
  ["ChakraPetch-Regular.woff2", "chakra-petch.woff2"],
  ["ChakraPetch-Bold.woff2", "chakra-petch-bold.woff2"],
  ["licenses/Chakra-Petch-OFL.txt", "Chakra-Petch-OFL.txt"],
  ["gf-05.woff2", "cairo.woff2"],
  ["gf-04.woff2", "cairo-ext.woff2"],
  ["licenses/Cairo-OFL.txt", "Cairo-OFL.txt"],
  ["gf-22.woff2", "vt323.woff2"],
  ["licenses/VT323-OFL.txt", "VT323-OFL.txt"],
  ["Spleen-8x16.woff2", "spleen.woff2"],
  ["licenses/Spleen-BSD-2-Clause.txt", "Spleen-BSD-2-Clause.txt"],
];

export async function buildSite(options: BuildOptions): Promise<{ pages: number; broken: number }> {
  const { outDir, baseUrl } = options;
  clearOutput(outDir);
  const write = (path: string, text: string): void => {
    const file = join(outDir, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  const copy = (from: string, to: string): void => {
    const file = join(outDir, to);
    mkdirSync(dirname(file), { recursive: true });
    copyFileSync(join(REPO_ROOT, from), file);
  };
  write(".nojekyll", "");
  if (options.cname) write("CNAME", `${options.cname}\n`);

  const site = createSite(await loadSiteContent(REPO_ROOT), baseUrl);
  const { posts } = site.content;

  const css = themeCss(REPO_ROOT) + readFileSync(join(HERE, "site.css"), "utf8");
  const script = await buildClientScript();
  write("assets/site.css", css);
  write("assets/site.js", script);
  for (const [from, to] of FONTS) copy(`fonts/${from}`, `assets/fonts/${to}`);
  copy("img/icons/yore/computer-favicon.svg", "assets/icon.svg");
  copy("scripts/site/assets/hero-light.png", "assets/hero-light.png");
  copy("scripts/site/assets/hero-dark.png", "assets/hero-dark.png");
  for (const [from, to] of BLOG_LEGACY_SCREENSHOTS) {
    if (existsSync(join(REPO_ROOT, from))) copy(from, to);
  }
  const media = join(REPO_ROOT, "blog/assets");
  mkdirSync(join(outDir, "blog"), { recursive: true });
  if (options.symlinkAssets) symlinkSync(media, join(outDir, "blog/assets"));
  else cpSync(media, join(outDir, "blog/assets"), { recursive: true });

  const ctx: PageContext = {
    site,
    version: new Bun.CryptoHasher("sha256").update(css).update(script).digest("hex").slice(0, 8),
  };
  const pages = renderSite(ctx);
  const notFound = notFoundPage(ctx);
  for (const [route, html] of pages) write(decodeURIComponent(pathToOutputFile(route)), html);
  write("404.html", notFound);
  write("search.json", JSON.stringify(searchJson(site)));
  write("posts.json", JSON.stringify(postsJson(site)));
  write("index.json", JSON.stringify(indexJson(site)));
  write("tree.json", JSON.stringify(treeJson(site)));
  write("blog/feed.xml", atomFeed(baseUrl, posts));
  write("sitemap.xml", sitemapXml(baseUrl, sitemapEntries(site, pages.keys())));
  write("robots.txt", robotsTxt(baseUrl));

  const broken = brokenLinks(new Map([...pages, ["/404.html", notFound]]), site.basePath, (path) =>
    existsSync(join(outDir, path)),
  );
  for (const { page, target } of broken) console.warn(`Broken link on ${page}: ${target}`);
  return { pages: pages.size + 1, broken: broken.length };
}

/** What a deployment uploads: linked folders count as their contents. */
function folderBytes(dir: string): number {
  return readdirSync(dir)
    .map((name) => join(dir, name))
    .reduce((sum, path) => {
      const stat = statSync(path);
      return sum + (stat.isDirectory() ? folderBytes(path) : stat.size);
    }, 0);
}

if (import.meta.main) {
  const options = parseBuildArgs(process.argv.slice(2));
  const started = performance.now();
  const { pages, broken } = await buildSite(options);
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  const megabytes = (folderBytes(options.outDir) / 1e6).toFixed(0);
  console.log(
    `${String(pages)} pages, ${megabytes} MB, ${String(broken)} broken links in ${seconds} s: ` +
      `${relative(process.cwd(), options.outDir) || "."} for ${options.baseUrl}`,
  );
}
