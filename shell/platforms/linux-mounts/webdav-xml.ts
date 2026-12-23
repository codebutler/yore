// What a WebDAV server says of its files (RFC 4918, `multistatus`). Only the
// few elements that are asked for are read; whatever else is there is passed
// over.
export interface DavEntry {
  readonly href: string;
  readonly isFolder: boolean;
  /** Null where it says none. */
  readonly size: number | null;
  readonly modifiedAt: number;
  readonly free: number | null;
  readonly used: number | null;
}

export const PROPFIND = `<?xml version="1.0" encoding="utf-8"?>
<propfind xmlns="DAV:"><prop><resourcetype/><getcontentlength/><getlastmodified/></prop></propfind>`;
export const PROPFIND_SPACE = `<?xml version="1.0" encoding="utf-8"?>
<propfind xmlns="DAV:"><prop><quota-available-bytes/><quota-used-bytes/></prop></propfind>`;
export const changeTime = (at: number) => `<?xml version="1.0" encoding="utf-8"?>
<propertyupdate xmlns="DAV:"><set><prop><getlastmodified>${new Date(at).toUTCString()}</getlastmodified></prop></set></propertyupdate>`;

const NAMED: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

const plain = (text: string) =>
  text.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z]+));/gi, (all, hex, decimal, name) => {
    if (name) return NAMED[String(name)] ?? all;
    const code = hex ? parseInt(String(hex), 16) : Number(decimal);
    return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });

const count = (said: string | undefined): number | null =>
  said !== undefined && /^\d{1,16}$/.test(said) ? Number(said) : null;

/** The status in `HTTP/1.1 404 Not Found`. */
const statusIn = (said: string) => Number(/\s(\d{3})\b/.exec(said)?.[1] ?? 0);

/** What an answer says. Whoever goes by what is *not* in it (an empty folder)
 *  looks at more than `entries`. */
export interface Multistatus {
  /** Each file it tells something of. */
  readonly entries: readonly DavEntry[];
  /** How many it names, those it tells nothing of among them. */
  readonly named: number;
  /** What it says of a file instead of telling of it. */
  readonly refused: readonly number[];
  /** The same of single facts of a file (one it does not have is a 404). */
  readonly unset: readonly number[];
  /** Whether it was read from its beginning to its end. */
  readonly isWhole: boolean;
}

/** Those that begin and end so are no elements. */
const APART = [
  ["<!--", "-->"],
  ["<?", "?>"],
  ["<!DOCTYPE", ">"],
] as const;
const CDATA = ["<![CDATA[", "]]>"] as const;

/** Where the element's tag ends that begins at `from`; -1: nowhere. (A `>` may
 *  stand in quotes.) */
function tagEnd(xml: string, from: number): number {
  let quote = "";
  for (let at = from + 1; at < xml.length; at++) {
    const each = xml[at];
    if (each === "<") return -1;
    if (quote) {
      if (each === quote) quote = "";
    } else if (each === '"' || each === "'") quote = each;
    else if (each === ">") return at;
  }
  return -1;
}

/** Goes over it once, from the front to the back, and stops at the first thing
 *  that is no XML. */
export function readMultistatus(xml: string): Multistatus {
  const entries: DavEntry[] = [];
  const refused: number[] = [];
  const unset: number[] = [];
  let named = 0;
  let root = "";
  const open: string[] = [];
  let said = "";
  let hrefs: string[] = [];
  let isTold = false;
  let props = new Map<string, string>();
  /** Those of one `propstat`, whose status comes after them. */
  let some = new Map<string, string>();
  let status = 0;
  const end = (name: string) => {
    const value = said.trim();
    said = "";
    const parent = open.at(-1);
    if (name === "href" && parent === "response") hrefs.push(value);
    else if (name === "status") {
      status = statusIn(value);
      if (parent === "response" && !(status >= 200 && status < 300)) refused.push(status);
    } else if (name === "collection" && parent === "resourcetype") some.set("collection", "yes");
    else if (parent === "prop") some.set(name, value);
    else if (name === "propstat") {
      if (status >= 200 && status < 300) {
        isTold = true;
        for (const [key, each] of some) props.set(key, each);
      } else unset.push(status);
      some = new Map();
      status = 0;
    } else if (name === "response") {
      named += Math.max(1, hrefs.length);
      const [href] = hrefs;
      if (href && isTold)
        entries.push({
          href,
          isFolder: props.has("collection"),
          size: count(props.get("getcontentlength")),
          modifiedAt: Date.parse(props.get("getlastmodified") ?? "") || 0,
          free: count(props.get("quota-available-bytes")),
          used: count(props.get("quota-used-bytes")),
        });
      hrefs = [];
      isTold = false;
      props = new Map();
    }
  };
  const read = (): boolean => {
    let at = 0;
    while (at < xml.length) {
      if (xml[at] !== "<") {
        const next = xml.indexOf("<", at);
        const to = next < 0 ? xml.length : next;
        if (open.length) said += plain(xml.slice(at, to));
        at = to;
        continue;
      }
      const apart = APART.find(([begins]) => xml.startsWith(begins, at));
      if (apart) {
        const to = xml.indexOf(apart[1], at + apart[0].length);
        if (to < 0) return false;
        at = to + apart[1].length;
        continue;
      }
      if (xml.startsWith(CDATA[0], at)) {
        const to = xml.indexOf(CDATA[1], at);
        if (to < 0) return false;
        said += xml.slice(at + CDATA[0].length, to);
        at = to + CDATA[1].length;
        continue;
      }
      const to = tagEnd(xml, at);
      if (to < 0) return false;
      const tag = xml.slice(at + 1, to);
      at = to + 1;
      const [, close = "", name = ""] = /^(\/?)([^\s/!?]+)/.exec(tag) ?? [];
      if (!name) return false;
      const local = name.slice(name.indexOf(":") + 1);
      if (close) {
        if (open.pop() !== local) return false;
        end(local);
        continue;
      }
      if (!open.length) {
        // (There is one, with everything in it.)
        if (root) return false;
        root = local;
      }
      said = "";
      if (tag.endsWith("/")) end(local);
      else open.push(local);
    }
    return open.length === 0;
  };
  const isWhole = read() && root === "multistatus";
  return { entries, named, refused, unset, isWhole };
}
