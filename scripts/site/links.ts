// Checks a built site's own links: every page, file and anchor it points at
// is there. The build reports what it finds and still finishes, so one post
// with a mistyped link does not hold up everything else.

export interface BrokenLink {
  readonly page: string;
  readonly target: string;
}

/** `pages` maps routes to HTML; `hasFile` answers for everything else, by its
 *  path below the site's root. */
export function brokenLinks(
  pages: ReadonlyMap<string, string>,
  basePath: string,
  hasFile: (path: string) => boolean,
): BrokenLink[] {
  const anchors = new Map<string, Set<string>>();
  const anchorsOf = (route: string, html: string): Set<string> => {
    let ids = anchors.get(route);
    if (!ids) {
      ids = new Set([...html.matchAll(/ id="([^"]+)"/g)].map((m) => decode(m[1] ?? "")));
      anchors.set(route, ids);
    }
    return ids;
  };
  /** The same few thousand addresses recur on every page. */
  const known = new Map<string, boolean>();
  const resolves = (address: string): boolean => {
    let ok = known.get(address);
    if (ok === undefined) {
      const path = decodeURIComponent(address.replace(/\?.*$/, ""));
      const inside = path.startsWith(`${basePath}/`);
      const route = path.slice(basePath.length);
      ok = inside && (pages.has(encodeRoute(route)) || hasFile(route));
      known.set(address, ok);
    }
    return ok;
  };

  const broken: BrokenLink[] = [];
  for (const [page, html] of pages) {
    for (const match of html.matchAll(/ (?:href|src|srcset)="([^"]*)"/g)) {
      const target = decode(match[1] ?? "");
      if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(target)) continue;
      const [address = "", hash = ""] = target.split("#");
      if (address && !resolves(address)) {
        broken.push({ page, target });
        continue;
      }
      if (!hash) continue;
      const route = address ? address.slice(basePath.length) : page;
      const there = pages.get(route);
      if (there !== undefined && !anchorsOf(route, there).has(decodeURIComponent(hash))) {
        broken.push({ page, target });
      }
    }
  }
  return broken;
}

/** Routes keep each segment encoded, as `routes.ts` makes them. */
const encodeRoute = (route: string): string => route.split("/").map(encodeURIComponent).join("/");

const decode = (attribute: string): string =>
  attribute
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
