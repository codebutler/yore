// Deterministic URL mapping and link rewriting for the static Yore web site
// (blog and documentation). Pure functions, headless-importable for unit tests.
//
// A "route" is a site-relative path (`/docs/apps/calc/`). Pages live under a
// base path when the site is served from one (`/yore` on GitHub Pages without
// a custom domain), so every link in HTML goes through `withBasePath`.

export const GITHUB_REPO_URL = "https://github.com/codebutler/yore";
export const YORE_APP_URL = "https://yore.computer/";

/** Slugify a tag or path segment for clean, Google-friendly URLs. */
export function slugifySegment(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Map a Help topic value (from `apps/help/store.ts`) to a site-relative URL
 *  path (always starting and ending with `/`). */
export function helpValueToPath(value: string): string {
  if (value === "welcome") return "/docs/";
  if (value === "app-index") return "/docs/apps/";
  if (value === "scripting-ref") return "/docs/scripting/";
  if (value.startsWith("app:")) {
    return `/docs/apps/${encodeURIComponent(value.slice("app:".length))}/`;
  }
  if (value.startsWith("doc:")) {
    const rel = value.slice("doc:".length).replace(/\.md$/i, "");
    const clean = rel === "README" ? "overview" : rel.replace(/^docs\//, "");
    return `/docs/guides/${clean
      .split("/")
      .map((seg) => encodeURIComponent(seg))
      .join("/")}/`;
  }
  if (value === "wren") return "/docs/wren/";
  if (value === "wren:app-classes") return "/docs/wren/app-classes/";
  if (value === "wren:license") return "/docs/wren/license/";
  if (value.startsWith("wren:guide:")) {
    return `/docs/wren/guide/${encodeURIComponent(value.slice("wren:guide:".length))}/`;
  }
  if (value.startsWith("wren:core:")) {
    return `/docs/wren/core/${encodeURIComponent(value.slice("wren:core:".length))}/`;
  }
  if (value === "ref") return "/docs/reference/";
  if (value.startsWith("ref:")) {
    const rest = value.slice("ref:".length);
    const colon = rest.indexOf(":");
    if (colon < 0) {
      return `/docs/reference/${rest
        .split("/")
        .map((seg) => encodeURIComponent(seg))
        .join("/")}/`;
    }
    const mod = rest.slice(0, colon);
    const cls = rest.slice(colon + 1);
    return `/docs/reference/${mod
      .split("/")
      .map((seg) => encodeURIComponent(seg))
      .join("/")}/${encodeURIComponent(cls)}/`;
  }
  return `/docs/topic/${encodeURIComponent(value)}/`;
}

export function blogPostPath(slug: string): string {
  return `/blog/${encodeURIComponent(slug)}/`;
}

export function blogTagPath(tag: string): string {
  return `/blog/tags/${encodeURIComponent(slugifySegment(tag) || tag)}/`;
}

/** A month's list of posts; `month` is `YYYY-MM`. */
export function blogMonthPath(month: string): string {
  return `/blog/${month.replace("-", "/")}/`;
}

/** A post's `pr:` as a link. Posts give a full URL or a bare number; anything
 *  else (`…/pull/TBD`) is no pull request. */
export function pullRequestUrl(pr: string | undefined): string | undefined {
  const value = pr?.trim() ?? "";
  if (/^#?\d+$/.test(value)) return `${GITHUB_REPO_URL}/pull/${value.replace("#", "")}`;
  return /^https:\/\/\S+\/\d+\/?$/.test(value) ? value : undefined;
}

/** The path a site is served under: `/yore` for `https://x.github.io/yore`,
 *  empty at the root of a domain. */
export function basePathOf(baseUrl: string): string {
  return new URL(baseUrl).pathname.replace(/\/+$/, "");
}

/** Join a site-relative path onto a configured base URL (or base path). */
export function withBasePath(basePath: string, routePath: string): string {
  const cleanBase = basePath.replace(/\/+$/, "");
  const cleanRoute = routePath.startsWith("/") ? routePath : `/${routePath}`;
  return cleanBase ? `${cleanBase}${cleanRoute}` : cleanRoute;
}

export function toAbsoluteUrl(baseUrl: string, routePath: string): string {
  const origin = baseUrl.replace(/\/+$/, "");
  const cleanRoute = routePath.startsWith("/") ? routePath : `/${routePath}`;
  return `${origin}${cleanRoute}`;
}

/** Convert a URL path like `/docs/apps/calc/` to a relative output filename
 *  like `docs/apps/calc/index.html`. */
export function pathToOutputFile(routePath: string): string {
  const trimmed = routePath.replace(/^\/+/, "");
  if (!trimmed) return "index.html";
  if (trimmed.endsWith("/")) return `${trimmed}index.html`;
  return `${trimmed}/index.html`;
}

/** Rewrite a link target inside a Help markdown document. */
export function rewriteHelpHref(
  rawHref: string,
  basePath: string,
  knownDocPaths: ReadonlySet<string>,
): string {
  const href = rawHref.trim();
  if (!href || href.startsWith("#") || /^(?:mailto:|tel:|data:)/i.test(href)) {
    return href;
  }
  if (/^https?:\/\//i.test(href)) return href;

  if (href.startsWith("help://")) {
    const [rawTarget, hash] = href.slice("help://".length).split("#");
    const dest = withBasePath(basePath, helpValueToPath(rawTarget ?? ""));
    return hash ? `${dest}#${hash}` : dest;
  }

  // Relative repo links (e.g. docs/cross-app-scripting.md, README.md, ../...).
  const [cleanPath, hash] = href.split("#");
  const normalized = (cleanPath ?? "").replace(/^\.\//, "");
  if (knownDocPaths.has(normalized)) {
    const dest = withBasePath(basePath, helpValueToPath(`doc:${normalized}`));
    return hash ? `${dest}#${hash}` : dest;
  }
  if (normalized && !normalized.startsWith("/")) {
    const gh = `${GITHUB_REPO_URL}/blob/main/${normalized.replace(/^(\.\.\/)+/, "")}`;
    return hash ? `${gh}#${hash}` : gh;
  }
  return href;
}

/** Rewrite an href or media src inside a blog post (`blog/<slug>.md`). */
export function rewriteBlogHref(
  rawHref: string,
  basePath: string,
  knownBlogSlugs: ReadonlySet<string>,
  knownDocPaths: ReadonlySet<string>,
  copiedScreenshots: ReadonlyMap<string, string>,
): string {
  const href = rawHref.trim();
  if (!href || href.startsWith("#") || /^(?:mailto:|tel:|data:)/i.test(href)) {
    return href;
  }
  if (/^https?:\/\//i.test(href)) return href;

  const [rawPath, hash] = href.split("#");
  const clean = rawPath ?? "";

  // ./assets/<slug>/foo.png or assets/<slug>/foo.png
  if (clean.startsWith("./assets/") || clean.startsWith("assets/")) {
    const rel = clean.replace(/^\.\//, "");
    const dest = withBasePath(basePath, `/blog/${rel}`);
    return hash ? `${dest}#${hash}` : dest;
  }

  // Sibling blog post: ./2026-07-08-resurrecting-macintalk.md
  const siblingMatch = /^(?:\.\/)?(\d{4}-\d{2}-\d{2}-[^/]+)\.md$/i.exec(clean);
  if (siblingMatch?.[1] && knownBlogSlugs.has(siblingMatch[1])) {
    const dest = withBasePath(basePath, blogPostPath(siblingMatch[1]));
    return hash ? `${dest}#${hash}` : dest;
  }

  // Legacy committed screenshots: ../.screenshots/...
  if (clean.startsWith("../.screenshots/")) {
    const repoRel = clean.slice("../".length);
    const mapped = copiedScreenshots.get(repoRel);
    if (mapped) return withBasePath(basePath, mapped);
  }

  // Live desktop comparison pages
  if (clean === "../emoji.html") return `${YORE_APP_URL}emoji.html`;

  // Relative link up to repo root: ../docs/... or ../apps/...
  if (clean.startsWith("../")) {
    const repoRel = clean.slice("../".length);
    if (knownDocPaths.has(repoRel)) {
      const dest = withBasePath(basePath, helpValueToPath(`doc:${repoRel}`));
      return hash ? `${dest}#${hash}` : dest;
    }
    const gh = `${GITHUB_REPO_URL}/blob/main/${repoRel}`;
    return hash ? `${gh}#${hash}` : gh;
  }

  return href;
}
