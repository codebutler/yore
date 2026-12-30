// The site's pages, as whole HTML documents.

import { readFileSync } from "node:fs";
import type { OutlineNode } from "../../apps/help/store.ts";
import {
  allSectionsColumns,
  docsColumns,
  monthColumns,
  pageColumn,
  postColumns,
  topicColumns,
} from "./columns.ts";
import { BLOG_LEGACY_SCREENSHOTS, type BlogPostPage, type HelpDocPage } from "./content.ts";
import { escapeHtml, groupBy } from "./html.ts";
import { renderPage } from "./markdown.ts";
import {
  blogMonthPath,
  GITHUB_REPO_URL,
  pullRequestUrl,
  rewriteBlogHref,
  rewriteHelpHref,
  YORE_APP_URL,
} from "./routes.ts";
import {
  BLOG,
  dateLabel,
  dayLabel,
  dayOf,
  lineage,
  monthLabel,
  monthOf,
  nodePath,
  pageSection,
  SECTIONS,
  sectionOf,
  WELCOME,
  type Section,
  type Site,
  type Stock,
  type Topic,
} from "./site.ts";

const HOME_DESCRIPTION =
  "Yore is a desktop environment for the browser, macOS and Linux, with its own windows, files, " +
  "network and apps. Read the documentation and the development blog.";
/** Stickies from Mac OS X 10.6, open on the desktop. */
const HOME_PICTURE = "/blog/assets/2026-12-06-snow-leopard-on-the-desktop/stickies.png";
const LATEST_POSTS = 30;

export interface PageContext {
  readonly site: Site;
  /** Appended to the stylesheet's and script's addresses, so a new deployment
   *  is never read with the last one's look. */
  readonly version: string;
  /** Slugs of the posts that have a small picture for the lists. */
  readonly thumbnails: ReadonlySet<string>;
}

// ── The document ─────────────────────────────────────────────────────

const icon = (path: string): string =>
  readFileSync(new URL(`../../img/icons/${path}`, import.meta.url), "utf8")
    .replace("<svg ", '<svg aria-hidden="true" ')
    .replace(/fill="#[0-9a-f]+"/i, 'fill="currentColor"')
    .trim();
const ICONS = {
  computer: icon("yore/computer-favicon.svg"),
  columns: icon("yore/column-browser.svg"),
  moon: icon("pixelarticons/moon.svg"),
};

interface Crumb {
  readonly label: string;
  readonly path: string;
}

interface Shell {
  readonly path: string;
  readonly title: string;
  readonly description: string;
  readonly stock: Stock;
  readonly crumbs: readonly Crumb[];
  readonly main: string;
  readonly columns?: string;
  /** Start with the columns shut (a post: people come for the text). */
  readonly closed?: boolean;
  readonly type?: "article" | "website";
  /** Full URL of the picture shown where the page is shared. */
  readonly image?: string;
  /** Article time, for shared links. */
  readonly published?: string;
  readonly jsonLd?: readonly object[];
  /** Keep the page out of search engines. */
  readonly hidden?: boolean;
}

/** Runs before the first paint: the saved look, and whether the columns start open. */
const bootScript = (closed: boolean): string =>
  `(()=>{const r=document.documentElement,g=k=>{try{return localStorage.getItem(k)}catch{}};` +
  `r.classList.remove("no-js");const s=g("yore-scheme");if(s)r.dataset.scheme=s;` +
  `r.dataset.lang=g("yore-lang")||"ts";` +
  `if(${closed ? "true" : "innerWidth<=760"})r.classList.add("browser-closed")})()`;

const scriptJson = (value: object): string => JSON.stringify(value).replace(/</g, "\\u003c");

function shell(ctx: PageContext, page: Shell): string {
  const { site } = ctx;
  const url = site.absolute(page.path);
  const image = page.image ?? site.absolute(HOME_PICTURE);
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
    ...["vt323", "slab-bold"].map(
      (font) =>
        `<link rel="preload" href="${asset(`/assets/fonts/${font}.woff2`)}" as="font" type="font/woff2" crossorigin>`,
    ),
    `<link rel="stylesheet" href="${asset(`/assets/site.css?v=${ctx.version}`)}">`,
    ...(page.jsonLd ?? []).map(
      (data) =>
        `<script type="application/ld+json">${scriptJson({ "@context": "https://schema.org", ...data })}</script>`,
    ),
    `<script>${bootScript(page.closed === true)}</script>`,
  ];
  const crumbs = page.crumbs.map((crumb, i) =>
    i === page.crumbs.length - 1
      ? `<li aria-current="page">${escapeHtml(crumb.label)}</li>`
      : `<li><a href="${asset(crumb.path)}">${escapeHtml(crumb.label)}</a></li>`,
  );
  const browse = page.columns
    ? `<button class="browse" type="button" aria-expanded="true" aria-controls="site-columns">${ICONS.columns}Browse</button>\n`
    : "";
  const columns = page.columns
    ? `<nav class="columns" id="site-columns" data-stock="${page.stock}" aria-label="Browse">${page.columns}</nav>\n`
    : "";
  return `<!doctype html>
<html lang="en" class="no-js" data-base="${escapeHtml(site.basePath)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${head.join("\n")}
</head>
<body data-stock="${page.stock}">
<a class="skip" href="#site-main">Skip to the text</a>
<header class="bar">
<nav class="where" aria-label="Path"><ol class="path"><li><a class="mark" href="${asset("/")}">${ICONS.computer}Yore</a></li>${crumbs.join("")}</ol></nav>
${browse}<div class="search" role="search"><input type="search" placeholder="Search" aria-label="Search" autocomplete="off" spellcheck="false"><ul class="results" hidden></ul></div>
<button class="scheme" type="button" aria-label="Light or dark">${ICONS.moon}</button>
<a class="open" href="${YORE_APP_URL}">Open Yore</a>
</header>
${columns}<main id="site-main">
${page.main}
</main>
<footer><a href="${GITHUB_REPO_URL}">Source code</a><a href="${asset("/blog/feed.xml")}">Atom feed</a><a href="${GITHUB_REPO_URL}/blob/main/LICENSE">MIT License</a></footer>
<script src="${asset(`/assets/site.js?v=${ctx.version}`)}"></script>
</body>
</html>
`;
}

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

// ── Documentation ────────────────────────────────────────────────────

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
  const here = wren
    ? pageColumn(text.marks, "ts") + pageColumn(wren.marks, "wren")
    : pageColumn(text.marks);

  const section = pageSection(site, page);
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
    stock: section.stock,
    crumbs,
    columns: docsColumns(site, page, here),
    type: "article",
    main: `<article class="doc"><div class="titleline"><h1>${text.title || escapeHtml(page.title)}</h1>${languages}</div>
${body}</article>`,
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

export function postPage(
  ctx: PageContext,
  post: BlogPostPage,
  older?: BlogPostPage,
  newer?: BlogPostPage,
): string {
  const { site } = ctx;
  const { meta } = post;
  const pr = pullRequestUrl(meta.pr);
  const topics = site.topics.filter((topic) => topic.posts.includes(post));
  const side = [
    '<div class="facts">',
    `<p><time datetime="${escapeHtml(meta.date)}">${dateLabel(dayOf(post))}</time></p>`,
    meta.author ? `<p>${escapeHtml(meta.author)}</p>` : "",
    pr ? `<p><a href="${escapeHtml(pr)}">Pull request</a></p>` : "",
    `<ul class="tags">${topics.map((t) => `<li><a href="${escapeHtml(site.href(t.path))}">${escapeHtml(t.label)}</a></li>`).join("")}</ul>`,
    "</div>",
  ].join("");
  const text = renderPage(postText(post), { rewriteUrl: blogUrlRewriter(site), side });
  // An H1 of the post's own that is not its title is still a heading.
  const ownHeading = text.title ? `<h2 class="own">${text.title}</h2>` : "";

  const month = monthOf(post);
  const crumbs: Crumb[] = [
    BLOG,
    { label: monthLabel(month), path: blogMonthPath(month) },
    { label: meta.title, path: post.urlPath },
  ];
  const description = meta.summary || meta.title;
  const image = sharedPicture(site, post);
  const pager = [
    { label: "Older", post: older },
    { label: "Newer", post: newer },
  ].flatMap((link) =>
    link.post
      ? [
          `<a href="${escapeHtml(site.href(link.post.urlPath))}"><span>${link.label}</span><strong>${escapeHtml(link.post.meta.title)}</strong></a>`,
        ]
      : [],
  );
  return shell(ctx, {
    path: post.urlPath,
    title: meta.title,
    description,
    stock: BLOG.stock,
    crumbs,
    columns: postColumns(site, post, pageColumn(text.marks)),
    closed: true,
    type: "article",
    published: meta.date,
    ...(image ? { image } : {}),
    main: `<article><header class="posthead"><div><h1>${escapeHtml(meta.title)}</h1></div></header>
<div class="doc post">${ownHeading}${text.html}</div></article>
<nav class="pager" aria-label="More posts">${pager.join("")}</nav>`,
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

/** Posts under their days, each with its summary and small picture. */
function entries(ctx: PageContext, posts: readonly BlogPostPage[], withYear = false): string {
  const { site } = ctx;
  const entry = (post: BlogPostPage): string => {
    const picture = ctx.thumbnails.has(post.meta.slug)
      ? `<img src="${escapeHtml(site.href(`/assets/thumbs/${encodeURIComponent(post.meta.slug)}.webp`))}" width="160" height="100" alt="" loading="lazy" decoding="async">`
      : "";
    return (
      `<li><div><h3><a href="${escapeHtml(site.href(post.urlPath))}">${escapeHtml(post.meta.title)}</a></h3>` +
      `<p>${escapeHtml(post.meta.summary)}</p></div>${picture}</li>`
    );
  };
  return [...groupBy(posts, dayOf)]
    .map(
      ([day, list]) =>
        `<section class="part l2"><div class="side"><h2><time datetime="${day}">${withYear ? dateLabel(day) : dayLabel(day)}</time></h2></div>` +
        `<ul class="body entries">${list.map(entry).join("")}</ul></section>`,
    )
    .join("\n");
}

const listMain = (title: string, body: string): string =>
  `<div class="doc"><div class="titleline"><h1>${escapeHtml(title)}</h1></div>\n${body}</div>`;

export function blogIndexPage(ctx: PageContext): string {
  const { site } = ctx;
  const { posts } = site.content;
  const [month] = site.months.keys();
  const more = month
    ? `<p class="more"><a href="${escapeHtml(site.href(blogMonthPath(month)))}">All of ${monthLabel(month)}</a></p>`
    : "";
  return shell(ctx, {
    path: BLOG.path,
    title: "Development blog",
    description: `How Yore gets built: ${String(posts.length)} posts on its emulators, toolkit, network and the bugs along the way.`,
    stock: BLOG.stock,
    crumbs: [BLOG],
    columns: topicColumns(site),
    main: listMain("Development blog", entries(ctx, posts.slice(0, LATEST_POSTS)) + more),
    jsonLd: [{ "@type": "Blog", name: "Yore development blog", url: site.absolute(BLOG.path) }],
  });
}

export function monthPage(ctx: PageContext, month: string): string {
  const posts = ctx.site.months.get(month) ?? [];
  const crumbs: Crumb[] = [BLOG, { label: monthLabel(month), path: blogMonthPath(month) }];
  return shell(ctx, {
    path: blogMonthPath(month),
    title: `Blog, ${monthLabel(month)}`,
    description: `The ${String(posts.length)} posts on the Yore development blog from ${monthLabel(month)}.`,
    stock: BLOG.stock,
    crumbs,
    columns: monthColumns(ctx.site, month),
    main: listMain(monthLabel(month), entries(ctx, posts)),
    jsonLd: [breadcrumbs(ctx.site, crumbs)],
  });
}

const TOPICS_PATH = "/blog/tags/";

export function topicPage(ctx: PageContext, topic: Topic): string {
  const count = topic.posts.length;
  const crumbs: Crumb[] = [
    BLOG,
    { label: "Topics", path: TOPICS_PATH },
    { label: topic.label, path: topic.path },
  ];
  return shell(ctx, {
    path: topic.path,
    title: `Blog, ${topic.label}`,
    description: `${count === 1 ? "One post" : `${String(count)} posts`} on the Yore development blog about ${topic.label}.`,
    stock: BLOG.stock,
    crumbs,
    columns: topicColumns(ctx.site, topic),
    main: listMain(topic.label, entries(ctx, topic.posts, true)),
    jsonLd: [breadcrumbs(ctx.site, crumbs)],
  });
}

export function topicsPage(ctx: PageContext): string {
  const { site } = ctx;
  const crumbs: Crumb[] = [BLOG, { label: "Topics", path: TOPICS_PATH }];
  const sorted = [...site.topics].sort((a, b) => a.label.localeCompare(b.label));
  const list = sorted.map(
    (topic) =>
      `<li><a href="${escapeHtml(site.href(topic.path))}">${escapeHtml(topic.label)}</a> <span>${String(topic.posts.length)}</span></li>`,
  );
  return shell(ctx, {
    path: TOPICS_PATH,
    title: "Blog topics",
    description: `The ${String(sorted.length)} topics of the Yore development blog.`,
    stock: BLOG.stock,
    crumbs,
    columns: topicColumns(site),
    main: listMain("Topics", `<ul class="alltopics">${list.join("")}</ul>`),
    jsonLd: [breadcrumbs(site, crumbs)],
  });
}

// ── Home and not found ───────────────────────────────────────────────

const HOME_POSTS = 26;

export function homePage(ctx: PageContext): string {
  const { site } = ctx;
  const link = (path: string, label: string): string =>
    `<a href="${escapeHtml(site.href(path))}">${escapeHtml(label)}</a>`;
  const run = (nodes: readonly OutlineNode[]): string =>
    nodes.length
      ? `<ul class="run">${nodes.map((n) => `<li>${link(nodePath(n), n.label)}</li>`).join("")}</ul>`
      : "";
  /** Modules one level down: `system/apps`, not `system/apps/credits`. */
  const isShallow = (node: OutlineNode): boolean => !/^(?:grp:)?ref:[^/]+\/[^/]+\//.test(node.id);
  const outline = (section: Section): string => {
    const nodes = site.nodes.get(section.id)?.children ?? [];
    const groups = nodes.filter((n) => n.children?.length);
    return (
      run(nodes.filter((n) => !n.children?.length)) +
      groups
        .map((g) => `<h3>${escapeHtml(g.label)}</h3>${run((g.children ?? []).filter(isShallow))}`)
        .join("")
    );
  };
  const recent = (): string =>
    [...groupBy(site.content.posts.slice(0, HOME_POSTS), dayOf)]
      .map(
        ([day, posts]) =>
          `<h3>${dateLabel(day)}</h3><ul class="rows">${posts.map((p) => `<li>${link(p.urlPath, p.meta.title)}</li>`).join("")}</ul>`,
      )
      .join("");
  const sheets = SECTIONS.filter((s) => s !== WELCOME).map(
    (section) =>
      `<section class="sheet" data-stock="${section.stock}"><h2>${link(section.path, section.label)}</h2>${section === BLOG ? recent() : outline(section)}</section>`,
  );
  return shell(ctx, {
    path: "/",
    title: "Yore documentation and blog",
    description: HOME_DESCRIPTION,
    stock: WELCOME.stock,
    crumbs: [],
    main: `<section class="intro"><div><h1>Yore documentation and blog</h1>
<p>Yore is a desktop environment that runs in a web browser, on macOS and on Linux. It has its own window manager, file system, peer-to-peer network, apps and app builder.</p>
<p>It also runs programs made for Windows 98, classic Mac OS, Mac OS X 10.6, Palm OS, DOS and Linux.</p></div>
<figure><img src="${escapeHtml(site.href(HOME_PICTURE))}" width="1280" height="577" alt="The Yore desktop with Stickies from Mac OS X 10.6 open: yellow and blue notes over a dark grid, with Yore's own window, icons and taskbar around them."><figcaption>Stickies from Mac OS X 10.6, open in Yore</figcaption></figure></section>
<div class="sheets">${sheets.join("\n")}</div>`,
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

export function notFoundPage(ctx: PageContext): string {
  return shell(ctx, {
    path: "/404.html",
    title: "Page not found",
    description: "There is no page at this address.",
    stock: WELCOME.stock,
    crumbs: [{ label: "Page not found", path: "/404.html" }],
    columns: allSectionsColumns(ctx.site),
    main: `<div class="doc"><div class="titleline"><h1>Page not found</h1></div>
<section class="part"><div class="side"></div><div class="body"><p>There is no page at this address. Search for it, or pick a section above.</p></div></section></div>`,
    hidden: true,
  });
}

// ── Search ───────────────────────────────────────────────────────────

/** `search.json`: title, where it is, its paper, address, more words to find it by. */
export type SearchRow = readonly [string, string, Stock, string, string];
export function searchJson(site: Site): SearchRow[] {
  return [
    ...site.content.helpPages.map((page): SearchRow => {
      const section = sectionOf(site.content.helpOutline, page.id);
      const more = page.keywords.join(" ").toLowerCase();
      return [page.title, section.label, section.stock, site.href(page.urlPath), more];
    }),
    ...site.content.posts.map((post): SearchRow => {
      const more = `${post.meta.tags.join(" ")} ${post.meta.summary}`.toLowerCase();
      return [post.meta.title, BLOG.label, BLOG.stock, site.href(post.urlPath), more];
    }),
  ];
}
