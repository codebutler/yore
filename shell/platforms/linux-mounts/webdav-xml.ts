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

const PIECES =
  /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<(\/?)([^\s<>/!?]+)([^<>]*)>|([^<]+)/g;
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

/** Each file it tells of; with those it refuses to tell of left out. `refused`
 *  are the statuses it gave instead. */
export function readMultistatus(xml: string): {
  readonly entries: readonly DavEntry[];
  readonly refused: readonly number[];
} {
  const entries: DavEntry[] = [];
  const refused: number[] = [];
  const open: string[] = [];
  let said = "";
  let href = "";
  let isTold = false;
  let props = new Map<string, string>();
  /** Those of one `propstat`, whose status comes after them. */
  let some = new Map<string, string>();
  let status = 0;
  const end = (name: string) => {
    const value = said.trim();
    said = "";
    const parent = open.at(-1);
    if (name === "href" && parent === "response") href = value;
    else if (name === "status") {
      status = statusIn(value);
      if (parent === "response" && status >= 300) refused.push(status);
    } else if (name === "collection" && parent === "resourcetype") some.set("collection", "yes");
    else if (parent === "prop") some.set(name, value);
    else if (name === "propstat") {
      if (status >= 200 && status < 300) {
        isTold = true;
        for (const [key, each] of some) props.set(key, each);
      } else refused.push(status);
      some = new Map();
      status = 0;
    } else if (name === "response") {
      if (href && isTold)
        entries.push({
          href,
          isFolder: props.has("collection"),
          size: count(props.get("getcontentlength")),
          modifiedAt: Date.parse(props.get("getlastmodified") ?? "") || 0,
          free: count(props.get("quota-available-bytes")),
          used: count(props.get("quota-used-bytes")),
        });
      href = "";
      isTold = false;
      props = new Map();
    }
  };
  for (const [, raw, close, name, rest, text] of xml.matchAll(PIECES)) {
    if (raw !== undefined) said += raw;
    else if (text !== undefined) said += plain(text);
    else if (name) {
      const local = name.slice(name.indexOf(":") + 1);
      if (close) {
        // (One that closes what is not open is no XML; nothing more is read.)
        if (open.pop() !== local) break;
        end(local);
      } else {
        said = "";
        if (rest?.endsWith("/")) end(local);
        else open.push(local);
      }
    }
  }
  return { entries, refused };
}
