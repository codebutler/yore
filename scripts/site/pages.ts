// The site's pages, as whole HTML documents: Help and the blog laid out as the
// desktop's Help and Beacon are, filling the browser window.

import type { OutlineNode } from "../../apps/help/store.ts";
import { BLOG_LEGACY_SCREENSHOTS, type BlogPostPage, type HelpDocPage } from "./content.ts";
import { escapeHtml } from "./html.ts";
import { renderPage, type Mark } from "./markdown.ts";
import {
  blogMonthPath,
  GITHUB_REPO_URL,
  helpValueToPath,
  pullRequestUrl,
  rewriteBlogHref,
  rewriteHelpHref,
  YORE_APP_URL,
} from "./routes.ts";
import {
  BLOG,
  dayOf,
  HELP_SECTIONS,
  lineage,
  monthLabel,
  monthOf,
  nodePath,
  sectionOf,
  WELCOME,
  type Section,
  type Site,
  type Topic,
} from "./site.ts";
import { treeHtml } from "./tree.ts";

const HOME_DESCRIPTION =
  "Yore is a desktop environment for the browser, macOS and Linux, with its own windows, files, " +
  "network and apps. Read the documentation and the development blog.";
/** Matching light and dark captures of the Yore desktop (Atlas, Executor, Amp, Calc, Clock). */
const HOME_PICTURE_LIGHT = "/assets/hero-light.png";
const HOME_PICTURE_DARK = "/assets/hero-dark.png";
/** What Beacon calls this feed. */
const FEED_TITLE = "Development Blog";

export interface PageContext {
  readonly site: Site;
  /** Appended to the stylesheet's and script's addresses, so a new deployment
   *  is never read with the last one's look. */
  readonly version: string;
}

// ── The document ─────────────────────────────────────────────────────

type IconName = "yore" | "book" | "file-text" | "github" | "home" | "notebook" | "rss-square";
const icon = (name: IconName): string => `<i class="i" style="--i: var(--i-${name})"></i>`;

interface Crumb {
  readonly label: string;
  readonly path: string;
}

interface Shell {
  readonly path: string;
  readonly title: string;
  readonly description: string;
  /** Which app's layout `site.css` gives the page. */
  readonly layout: "home" | "help" | "blog";
  readonly icon: IconName;
  readonly crumbs: readonly Crumb[];
  /** Everything between the toolbar and the footer. */
  readonly body: string;
  /** What the pane button shows on a small screen. */
  readonly pane?: { readonly id: string; readonly label: string };
  readonly type?: "article" | "website";
  /** Full URL of the picture shown where the page is shared. */
  readonly image?: string;
  /** Article time, for shared links. */
  readonly published?: string;
  readonly jsonLd?: readonly object[];
  /** Keep the page out of search engines. */
  readonly hidden?: boolean;
}

/** Runs before the first paint: the saved reference language. */
const BOOT_SCRIPT =
  "(()=>{const r=document.documentElement,g=k=>{try{return localStorage.getItem(k)}catch{}};" +
  'r.classList.remove("no-js");r.dataset.lang=g("yore-lang")||"ts"})()';

const scriptJson = (value: object): string => JSON.stringify(value).replace(/</g, "\\u003c");

function shell(ctx: PageContext, page: Shell): string {
  const { site } = ctx;
  const url = site.absolute(page.path);
  const image = page.image ?? site.absolute(HOME_PICTURE_LIGHT);
  const meta = (name: string, content: string): string =>
    `<meta ${name.startsWith("og:") || name.startsWith("article:") ? "property" : "name"}="${name}" content="${escapeHtml(content)}">`;
  const asset = (path: string): string => escapeHtml(site.href(path));
  const head = [
    `<title>${escapeHtml(page.path === "/" ? page.title : `${page.title} | Yore`)}</title>`,
    meta("description", page.description),
    page.hidden ? meta("robots", "noindex") : `<link rel="canonical" href="${escapeHtml(url)}">`,
    meta("og:site_name", "Yore"),
    meta("og:type", page.type ?? "website"),
    meta("og:title", page.title),
    meta("og:description", page.description),
    meta("og:url", url),
    meta("og:image", image),
    ...(page.published ? [meta("article:published_time", page.published)] : []),
    meta("twitter:card", "summary_large_image"),
    `<link rel="alternate" type="application/atom+xml" title="Yore blog" href="${asset("/blog/feed.xml")}">`,
    `<link rel="icon" href="${asset("/assets/icon.svg")}" type="image/svg+xml">`,
    ...["vt323", "cairo", "chakra-petch-bold"].map(
      (font) =>
        `<link rel="preload" href="${asset(`/assets/fonts/${font}.woff2`)}" as="font" type="font/woff2" crossorigin>`,
    ),
    `<link rel="stylesheet" href="${asset(`/assets/site.css?v=${ctx.version}`)}">`,
    ...(page.jsonLd ?? []).map(
      (data) =>
        `<script type="application/ld+json">${scriptJson({ "@context": "https://schema.org", ...data })}</script>`,
    ),
    `<script>${BOOT_SCRIPT}</script>`,
  ];
  const crumbs = page.crumbs.map((crumb, i) =>
    i === page.crumbs.length - 1
      ? `<li aria-current="page">${escapeHtml(crumb.label)}</li>`
      : `<li><a href="${asset(crumb.path)}">${escapeHtml(crumb.label)}</a></li>`,
  );
  const place = (layout: Shell["layout"], label: string, path: string): string =>
    `<a href="${asset(path)}"${page.layout === layout ? ' aria-current="true"' : ""}>${label}</a>`;
  const paneButton = page.pane
    ? `<button class="panebutton" type="button" aria-expanded="false" aria-controls="${page.pane.id}">${page.pane.label}</button>\n`
    : "";
  return `<!doctype html>
<html lang="en" class="no-js" data-base="${escapeHtml(site.basePath)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${head.join("\n")}
</head>
<body class="${page.layout}">
<a class="skip" href="#site-main">Skip to the text</a>
<header class="bar">
<a class="mark" href="${asset("/")}">${icon("yore")}Yore</a>
<nav class="places" aria-label="Site">${place("home", "Home", "/")}${place("help", "Help", WELCOME.path)}${place("blog", "Blog", BLOG.path)}<a href="${GITHUB_REPO_URL}">GitHub</a></nav>
${paneButton}<nav class="location" aria-label="Location">${icon(page.icon)}<ol>${crumbs.join("")}</ol></nav>
<div class="search" role="search"><input type="search" placeholder="Search" aria-label="Search" autocomplete="off" spellcheck="false"><ul class="results" hidden></ul></div>
<a class="open" href="${YORE_APP_URL}">Open Yore</a>
</header>
${page.body}
<script src="${asset(`/assets/site.js?v=${ctx.version}`)}"></script>
</body>
</html>
`;
}

const AUTHOR_URL = "https://codebutler.com";

const footer = (site: Site): string =>
  `<footer><a href="${GITHUB_REPO_URL}">Source code</a><a href="${escapeHtml(site.href("/blog/feed.xml"))}">Atom feed</a><a href="${GITHUB_REPO_URL}/blob/main/LICENSE">MIT License</a><a class="by" href="${AUTHOR_URL}">by codebutler</a></footer>`;

function breadcrumbs(site: Site, crumbs: readonly Crumb[]): object {
  return {
    "@type": "BreadcrumbList",
    itemListElement: crumbs.map((crumb, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: crumb.label,
      item: site.absolute(crumb.path),
    })),
  };
}

// ── Help ─────────────────────────────────────────────────────────────

/** Help's left pane: the contents tree, and tabs for its index and search. */
function helpPane(site: Site, current: string): string {
  const tab = (id: string, label: string, isOpen: boolean): string =>
    `<button type="button" role="tab" id="tab-${id}" aria-controls="help-${id}" aria-selected="${String(isOpen)}">${label}</button>`;
  const finder = (id: string, label: string, field: string): string =>
    `<div class="view finder" id="help-${id}" role="tabpanel" aria-labelledby="tab-${id}" hidden><h2>${label}</h2><input type="search" placeholder="${field}" aria-label="${field}" autocomplete="off" spellcheck="false"><ul></ul></div>`;
  return `<aside class="pane helppane" id="site-pane">
<div class="view" id="help-contents" role="tabpanel" aria-labelledby="tab-contents"><h2>Contents</h2><nav class="tree" aria-label="Contents">${treeHtml(site, current)}</nav></div>
${finder("index", "Index", "Find a name")}
${finder("search", "Search", "Search Help")}
<div class="tabs" role="tablist" aria-label="Help">${tab("contents", "Contents", true)}${tab("index", "Index", false)}${tab("search", "Search", false)}</div>
</aside>`;
}

/** The places inside a page, beside it on a wide screen and above it on a
 *  narrow one. */
function onThisPage(marks: readonly Mark[], lang?: "ts" | "wren"): string {
  if (marks.length < 2) return "";
  const rows = marks.map(
    (mark) =>
      `<li${mark.level === 3 ? ' class="sub"' : ""}><a href="#${escapeHtml(mark.id)}">${escapeHtml(mark.label)}</a></li>`,
  );
  return `<details class="toc" open${lang ? ` data-only="${lang}"` : ""}><summary>On this page</summary><ul>${rows.join("")}</ul></details>`;
}

function helpBody(site: Site, current: string, toc: string, article: string): string {
  return `<div class="panes">
${helpPane(site, current)}
<div class="reader">${toc}<main id="site-main">${article}</main>${footer(site)}</div>
</div>`;
}

export function docsPage(ctx: PageContext, page: HelpDocPage): string {
  const { site } = ctx;
  const { helpOutline, knownDocPaths } = site.content;
  const isReference = page.id.startsWith("ref:") || page.id.startsWith("wren:core:");
  const options = {
    members: isReference,
    rewriteUrl: (url: string) => rewriteHelpHref(url, site.basePath, knownDocPaths),
  };
  const text = renderPage(page.markdown, options);
  const wren =
    page.wrenMarkdown === undefined
      ? undefined
      : renderPage(page.wrenMarkdown, { ...options, idPrefix: "wren-" });
  const toc = wren
    ? onThisPage(text.marks, "ts") + onThisPage(wren.marks, "wren")
    : onThisPage(text.marks);

  const section = sectionOf(helpOutline, page.id);
  const crumbs = lineage(helpOutline, page.id).map((id, i): Crumb => {
    const node = site.nodes.get(id);
    return i === 0 || !node
      ? { label: section.label, path: section.path }
      : { label: node.label, path: nodePath(node) };
  });
  const last = crumbs.at(-1);
  if (last) crumbs[crumbs.length - 1] = { ...last, path: page.urlPath };

  const languages = wren
    ? '<div class="langs" role="group" aria-label="Language">' +
      '<button type="button" value="ts" aria-pressed="true">TypeScript</button>' +
      '<button type="button" value="wren" aria-pressed="false">Wren</button></div>'
    : "";
  const body = wren
    ? `<div data-only="ts">${text.html}</div>\n<div data-only="wren">${wren.html}</div>`
    : text.html;
  return shell(ctx, {
    path: page.urlPath,
    title: page.title,
    description: page.summary,
    layout: "help",
    icon: page.id === WELCOME.id ? "home" : "file-text",
    crumbs,
    pane: { id: "site-pane", label: "Contents" },
    type: "article",
    body: helpBody(
      site,
      page.id,
      toc,
      `<article class="prose"><div class="titleline"><h1>${text.title || escapeHtml(page.title)}</h1>${languages}</div>
${body}</article>`,
    ),
    jsonLd: [
      {
        "@type": "TechArticle",
        headline: page.title,
        description: page.summary,
        url: site.absolute(page.urlPath),
      },
      breadcrumbs(site, crumbs),
    ],
  });
}

export function notFoundPage(ctx: PageContext): string {
  return shell(ctx, {
    path: "/404.html",
    title: "Page not found",
    description: "There is no page at this address.",
    layout: "help",
    icon: "file-text",
    crumbs: [{ label: "Page not found", path: "/404.html" }],
    pane: { id: "site-pane", label: "Contents" },
    body: helpBody(
      ctx.site,
      "",
      "",
      '<article class="prose"><h1>Page not found</h1><p>There is no page at this address. Try the search above.</p></article>',
    ),
    hidden: true,
  });
}

// ── Blog ─────────────────────────────────────────────────────────────

const blogUrlRewriter =
  (site: Site) =>
  (url: string): string =>
    rewriteBlogHref(
      url,
      site.basePath,
      site.content.knownBlogSlugs,
      site.content.knownDocPaths,
      BLOG_LEGACY_SCREENSHOTS,
    );

/** The post's first picture as a full URL, if it is one that link previews show. */
function sharedPicture(site: Site, post: BlogPostPage): string | undefined {
  if (!post.firstImage || !/\.(?:png|jpe?g|webp)$/i.test(post.firstImage)) return undefined;
  return new URL(blogUrlRewriter(site)(post.firstImage), site.baseUrl).href;
}

/** The body without a leading H1 that repeats the title. */
function postText(post: BlogPostPage): string {
  return post.body.replace(/^\s*#\s+([^\n]+)\n+/, (whole, heading: string) =>
    heading.trim().toLowerCase() === post.meta.title.trim().toLowerCase() ? "" : whole,
  );
}

const TOPICS_PATH = "/blog/tags/";
/** Topics listed beside the posts; the rest are one click away. */
const TOPICS_SHOWN = 30;
/** Posts a page carries around its own; client.ts adds the others when the
 *  list is used. */
const POSTS_AROUND = 15;

/** Beacon's feed list: all posts, months and topics. */
function feedPane(site: Site, current: string): string {
  const row = (label: string, path: string, count?: number): string =>
    `<li><a href="${escapeHtml(site.href(path))}"${path === current ? ' aria-current="page"' : ""}><span>${escapeHtml(label)}</span>${count === undefined ? "" : `<b>${String(count)}</b>`}</a></li>`;
  const months = [...site.months].map(([month, posts]) =>
    row(monthLabel(month), blogMonthPath(month), posts.length),
  );
  const topics = site.topics
    .slice(0, TOPICS_SHOWN)
    .map((topic) => row(topic.label, topic.path, topic.posts.length));
  return `<nav class="pane feeds" aria-label="Feeds"><h2>${icon("rss-square")}Feeds</h2>
<ul>${row("All posts", BLOG.path, site.content.posts.length)}</ul>
<h3>Months</h3><ul>${months.join("")}</ul>
<h3>Topics</h3><ul>${topics.join("")}${row("All topics", TOPICS_PATH)}</ul></nav>`;
}

/** Beacon's post list. `from` is the first row's place among all posts, for
 *  the script that adds the rest. */
function postListPane(
  site: Site,
  title: string,
  posts: readonly BlogPostPage[],
  selected: BlogPostPage | undefined,
  from?: number,
): string {
  const rows = posts.map(
    (post) =>
      `<li><a href="${escapeHtml(site.href(post.urlPath))}"${post === selected ? ' aria-current="page"' : ""}><strong>${escapeHtml(post.meta.title)}</strong><span>${FEED_TITLE} · ${dayOf(post)}</span></a></li>`,
  );
  return `<nav class="pane posts" id="site-pane" aria-label="Posts"><h2>${escapeHtml(title)}<a href="${escapeHtml(site.href(TOPICS_PATH))}">Topics</a></h2>
<ul${from === undefined ? "" : ` data-from="${String(from)}"`}>${rows.join("")}</ul></nav>`;
}

/** The posts around `post`, and where that run starts. */
function postsAround(site: Site, post: BlogPostPage | undefined): [BlogPostPage[], number] {
  const { posts } = site.content;
  const at = post ? posts.indexOf(post) : 0;
  const last = Math.max(0, posts.length - 2 * POSTS_AROUND);
  const from = Math.min(last, Math.max(0, at - POSTS_AROUND));
  return [posts.slice(from, from + 2 * POSTS_AROUND), from];
}

/** One post as Beacon's reader shows it. */
function article(site: Site, post: BlogPostPage): string {
  const { meta } = post;
  const day = dayOf(post);
  const pr = pullRequestUrl(meta.pr);
  const facts = [
    `<time datetime="${escapeHtml(meta.date)}">${day}</time>`,
    ...(meta.author ? [escapeHtml(meta.author)] : []),
    ...(pr ? [`<a href="${escapeHtml(pr)}">Pull request</a>`] : []),
  ];
  const topics = site.topics
    .filter((topic) => topic.posts.includes(post))
    .map(
      (topic) => `<a href="${escapeHtml(site.href(topic.path))}">${escapeHtml(topic.label)}</a>`,
    );
  const text = renderPage(postText(post), { rewriteUrl: blogUrlRewriter(site) });
  // An H1 of the post's own that is not its title is still a heading.
  const ownHeading = text.title ? `<h2>${text.title}</h2>\n` : "";
  const { posts } = site.content;
  const at = posts.indexOf(post);
  const neighbour = (label: string, name: IconArrow, other: BlogPostPage | undefined): string =>
    other
      ? `<a class="${name}" href="${escapeHtml(site.href(other.urlPath))}"><span>${label}</span><strong>${escapeHtml(other.meta.title)}</strong></a>`
      : "";
  return `<div class="strip"><strong>${escapeHtml(meta.title)}</strong><span>${FEED_TITLE} · ${day}</span></div>
<article class="prose"><p class="facts">${facts.join(" · ")}</p>
${topics.length ? `<p class="facts">${topics.join(" · ")}</p>\n` : ""}<h1>${escapeHtml(meta.title)}</h1>
${ownHeading}${text.html}</article>
<nav class="pager" aria-label="More posts">${neighbour("Older", "older", posts[at + 1])}${neighbour("Newer", "newer", posts[at - 1])}</nav>`;
}
type IconArrow = "older" | "newer";

function blogBody(
  site: Site,
  feed: string,
  list: string,
  reader: string,
  classes = "panes",
): string {
  return `<div class="${classes}">
${feedPane(site, feed)}
${list}
<div class="reader"><main id="site-main">${reader}</main>${footer(site)}</div>
</div>`;
}

export function postPage(ctx: PageContext, post: BlogPostPage): string {
  const { site } = ctx;
  const { meta } = post;
  const month = monthOf(post);
  const crumbs: Crumb[] = [
    BLOG,
    { label: monthLabel(month), path: blogMonthPath(month) },
    { label: meta.title, path: post.urlPath },
  ];
  const description = meta.summary || meta.title;
  const image = sharedPicture(site, post);
  const [around, from] = postsAround(site, post);
  return shell(ctx, {
    path: post.urlPath,
    title: meta.title,
    description,
    layout: "blog",
    icon: "rss-square",
    crumbs,
    pane: { id: "site-pane", label: "Posts" },
    type: "article",
    published: meta.date,
    ...(image ? { image } : {}),
    body: blogBody(
      site,
      BLOG.path,
      postListPane(site, "All posts", around, post, from),
      article(site, post),
    ),
    jsonLd: [
      {
        "@type": "BlogPosting",
        headline: meta.title,
        description,
        datePublished: meta.date,
        url: site.absolute(post.urlPath),
        ...(meta.author ? { author: { "@type": "Person", name: meta.author } } : {}),
        ...(image ? { image } : {}),
        ...(meta.tags.length ? { keywords: meta.tags.join(", ") } : {}),
      },
      breadcrumbs(site, crumbs),
    ],
  });
}

/** A list of posts with its newest open, as Beacon opens a feed. On a phone
 *  the list is the page. */
function feedPage(
  ctx: PageContext,
  page: Pick<Shell, "path" | "title" | "description" | "crumbs" | "jsonLd" | "hidden">,
  heading: string,
  posts: readonly BlogPostPage[],
  from?: number,
): string {
  const { site } = ctx;
  const [newest] = posts;
  return shell(ctx, {
    ...page,
    layout: "blog",
    icon: "rss-square",
    body: blogBody(
      site,
      page.path,
      postListPane(site, heading, posts, newest, from),
      newest ? article(site, newest) : "",
      "panes listing",
    ),
  });
}

export function blogIndexPage(ctx: PageContext): string {
  const { site } = ctx;
  const [posts, from] = postsAround(site, undefined);
  return feedPage(
    ctx,
    {
      path: BLOG.path,
      title: "Development blog",
      description: `How Yore gets built: ${String(site.content.posts.length)} posts on its emulators, toolkit, network and the bugs along the way.`,
      crumbs: [BLOG],
      jsonLd: [{ "@type": "Blog", name: "Yore development blog", url: site.absolute(BLOG.path) }],
    },
    "All posts",
    posts,
    from,
  );
}

// Months and topics only list posts that have pages of their own, so search
// engines are sent to those.

export function monthPage(ctx: PageContext, month: string): string {
  const label = monthLabel(month);
  const posts = ctx.site.months.get(month) ?? [];
  const path = blogMonthPath(month);
  return feedPage(
    ctx,
    {
      path,
      title: `Blog, ${label}`,
      description: `The ${String(posts.length)} posts on the Yore development blog from ${label}.`,
      crumbs: [BLOG, { label, path }],
      hidden: true,
    },
    label,
    posts,
  );
}

export function topicPage(ctx: PageContext, topic: Topic): string {
  const { label, path, posts } = topic;
  const count = posts.length === 1 ? "One post" : `${String(posts.length)} posts`;
  return feedPage(
    ctx,
    {
      path,
      title: `Blog, ${label}`,
      description: `${count} on the Yore development blog about ${label}.`,
      crumbs: [BLOG, { label: "Topics", path: TOPICS_PATH }, { label, path }],
      hidden: true,
    },
    label,
    posts,
  );
}

export function topicsPage(ctx: PageContext): string {
  const { site } = ctx;
  const crumbs: Crumb[] = [BLOG, { label: "Topics", path: TOPICS_PATH }];
  const list = (rows: readonly (readonly [string, string, number])[]): string =>
    `<ul class="directory">${rows.map(([label, path, count]) => `<li><a href="${escapeHtml(site.href(path))}">${escapeHtml(label)}</a> <span>${String(count)}</span></li>`).join("")}</ul>`;
  const topics = [...site.topics].sort((a, b) => a.label.localeCompare(b.label));
  return shell(ctx, {
    path: TOPICS_PATH,
    title: "Blog topics",
    description: `The ${String(topics.length)} topics of the Yore development blog.`,
    layout: "blog",
    icon: "rss-square",
    crumbs,
    body: `<div class="panes unlisted">
${feedPane(site, TOPICS_PATH)}
<div class="reader"><main id="site-main"><article class="prose wide"><h1>Topics</h1>
${list(topics.map((t) => [t.label, t.path, t.posts.length]))}
<h2>Months</h2>
${list([...site.months].map(([month, posts]) => [monthLabel(month), blogMonthPath(month), posts.length]))}</article></main>${footer(site)}</div>
</div>`,
    jsonLd: [breadcrumbs(site, crumbs)],
  });
}

/** `posts.json`: title, day, address, newest first. */
export type PostRow = readonly [string, string, string];
export const postsJson = (site: Site): PostRow[] =>
  site.content.posts.map((post) => [post.meta.title, dayOf(post), site.href(post.urlPath)]);

// ── Home ─────────────────────────────────────────────────────────────

const HOME_POSTS = 12;
/** Modules a reference group names before it only counts the rest: some have
 *  more than a hundred. */
const HOME_MODULES = 6;

export function homePage(ctx: PageContext): string {
  const { site } = ctx;
  const link = (path: string, label: string): string =>
    `<a href="${escapeHtml(site.href(path))}">${escapeHtml(label)}</a>`;
  const names = (nodes: readonly OutlineNode[], shown: number): string => {
    const [next] = nodes.slice(shown);
    const more = next ? [link(nodePath(next), `${String(nodes.length - shown)} more`)] : [];
    return [...nodes.slice(0, shown).map((n) => link(nodePath(n), n.label)), ...more].join(", ");
  };
  const panel = (section: Section): string => {
    const nodes = site.nodes.get(section.id)?.children ?? [];
    const shown = section.id === "grp:ref" ? HOME_MODULES : Infinity;
    const rows = nodes.map((node) =>
      node.children?.length
        ? `<dt>${icon("notebook")}${escapeHtml(node.label)}</dt><dd>${names(node.children, shown)}</dd>`
        : `<dt>${icon("file-text")}${link(nodePath(node), node.label)}</dt>`,
    );
    return `<section class="panel"><h3>${icon("book")}${link(section.path, section.label)}</h3><dl>${rows.join("")}</dl></section>`;
  };
  const posts = site.content.posts
    .slice(0, HOME_POSTS)
    .map(
      (post) =>
        `<li><a href="${escapeHtml(site.href(post.urlPath))}"><strong>${escapeHtml(post.meta.title)}</strong><span>${FEED_TITLE} · ${dayOf(post)}</span></a><p>${escapeHtml(post.meta.summary)}</p></li>`,
    );
  return shell(ctx, {
    path: "/",
    title: "Yore Desktop Environment",
    description: HOME_DESCRIPTION,
    layout: "home",
    icon: "home",
    crumbs: [{ label: "Home", path: "/" }],
    body: `<main id="site-main">
<section class="hero"><div><h1>Yore</h1>
<p>A desktop environment that runs in a web browser, on macOS and on Linux. It has its own window manager, file system, peer-to-peer network, apps and app builder.</p>
<p>It also runs programs made for Windows 98, classic Mac OS, Mac OS X 10.6, Palm OS, DOS and Linux.</p></div>
<figure><a href="${YORE_APP_URL}"><picture><source srcset="${escapeHtml(site.href(HOME_PICTURE_DARK))}" media="(prefers-color-scheme: dark)"><img src="${escapeHtml(site.href(HOME_PICTURE_LIGHT))}" width="1440" height="810" alt="The Yore desktop with Atlas, Executor (classic 68k Mac launcher), Amp, Calc and Clock open over the blueprint grid."></picture></a><figcaption>Atlas, Executor, Amp, Calc and Clock on the Yore desktop</figcaption></figure></section>
<section class="board"><h2>Help</h2><div class="panels">${HELP_SECTIONS.filter((s) => s !== WELCOME)
      .map(panel)
      .join("\n")}</div></section>
<section class="board"><h2>Blog</h2><ul class="latest">${posts.join("\n")}</ul><p>${link(BLOG.path, "All posts")}</p></section>
</main>
${footer(site)}`,
    jsonLd: [
      {
        "@type": "WebSite",
        name: "Yore",
        url: site.absolute("/"),
        description: HOME_DESCRIPTION,
      },
    ],
  });
}

// ── Search and index ─────────────────────────────────────────────────

/** `search.json`: title, where it is, address, more words to find it by. */
export type SearchRow = readonly [string, string, string, string];
export function searchJson(site: Site): SearchRow[] {
  return [
    ...site.content.helpPages.map((page): SearchRow => {
      const section = sectionOf(site.content.helpOutline, page.id);
      const more = page.keywords.join(" ").toLowerCase();
      // Two modules may each have a `Window`: the module tells them apart.
      const module = /^\/docs\/reference\/([^/]+\/.+)\/[^/]+\/$/.exec(page.urlPath)?.[1];
      return [page.title, module ?? section.label, site.href(page.urlPath), more];
    }),
    ...site.content.posts.map((post): SearchRow => {
      const more = `${post.meta.tags.join(" ")} ${post.meta.summary}`.toLowerCase();
      return [post.meta.title, BLOG.label, site.href(post.urlPath), more];
    }),
  ];
}

/** `index.json`: Help's Index. Thousands of names lead to the same few hundred
 *  pages, so a name gives its page's place in the list. */
export interface IndexFile {
  readonly pages: readonly string[];
  readonly names: readonly (readonly [label: string, page: number])[];
}
export function indexJson(site: Site): IndexFile {
  const places = new Map<string, number>();
  const names = site.content.helpIndex.map(({ label, value }) => {
    const address = site.href(helpValueToPath(value));
    const place = places.get(address) ?? places.size;
    places.set(address, place);
    return [label, place] as const;
  });
  return { pages: [...places.keys()], names };
}
