import { requiredValue as checkedInvariant } from "../../../platform/required-value.ts";
// Names between Yore's files and a classic Mac's, both ways.
//
// A Mac file name is at most 31 bytes of MacRoman and never contains ':'
// (the HFS path separator); a volume name at most 27. Yore names are any
// Unicode and never contain '/'. The engine converts UTF-8 ↔ MacRoman, but a
// name it cannot encode it sends as raw UTF-8 bytes (gibberish on the Mac)
// and a long one it cuts at 31 bytes (and the cut name no longer finds the
// file). So the host hands it only names that survive:
//
// - ':' and '/' swap, as Mac OS X does: "Q3: Report" shows as "Q3/ Report"
//   on the Mac, and a Mac file "A/B" lands in Yore as "A:B". The swap is its
//   own inverse.
// - A name that still does not fit — a character MacRoman lacks, or longer
//   than the limit — is MANGLED: a character MacRoman lacks becomes its
//   letter without accents when MacRoman has that ("ő" → "o", "Ł" stays
//   unmapped), else '_', one '_' for a run of them; the stem is cut, and
//   `#XXXX` (4 hex digits of a hash of the whole original name) goes before
//   the extension: "日本語 notes.txt" becomes "_ notes#E8A6.txt",
//   "rocket 🚀.txt" "rocket _#BCA5.txt", and a 40-character name
//   "A very long name …#XXXX.txt" cut to 31. (Before November 2026 each
//   unmapped character was its own '_' and accented letters were not
//   simplified, so a Mac's alias to such a file names the old form; the
//   hash, and every name that fits as it is, did not change.)
//   Deterministic, so the same file has the same
//   Mac name in every listing; reversible through the listing, because the
//   host finds a Mac name by mapping each entry of the folder and comparing
//   (case-insensitively, as HFS does), never by inverting the mangle.
// - Names are compared and produced in NFC: MacRoman has precomposed
//   accented letters only.

/** Unicode code points for MacRoman 0x80–0xFF (Apple's table; the engine's
 *  MacRomanCodec uses the same one). */
const HIGH: readonly number[] = [
  0x00c4, 0x00c5, 0x00c7, 0x00c9, 0x00d1, 0x00d6, 0x00dc, 0x00e1, 0x00e0, 0x00e2, 0x00e4, 0x00e3,
  0x00e5, 0x00e7, 0x00e9, 0x00e8, 0x00ea, 0x00eb, 0x00ed, 0x00ec, 0x00ee, 0x00ef, 0x00f1, 0x00f3,
  0x00f2, 0x00f4, 0x00f6, 0x00f5, 0x00fa, 0x00f9, 0x00fb, 0x00fc, 0x2020, 0x00b0, 0x00a2, 0x00a3,
  0x00a7, 0x2022, 0x00b6, 0x00df, 0x00ae, 0x00a9, 0x2122, 0x00b4, 0x00a8, 0x2260, 0x00c6, 0x00d8,
  0x221e, 0x00b1, 0x2264, 0x2265, 0x00a5, 0x00b5, 0x2202, 0x2211, 0x220f, 0x03c0, 0x222b, 0x00aa,
  0x00ba, 0x03a9, 0x00e6, 0x00f8, 0x00bf, 0x00a1, 0x00ac, 0x221a, 0x0192, 0x2248, 0x2206, 0x00ab,
  0x00bb, 0x2026, 0x00a0, 0x00c0, 0x00c3, 0x00d5, 0x0152, 0x0153, 0x2013, 0x2014, 0x201c, 0x201d,
  0x2018, 0x2019, 0x00f7, 0x25ca, 0x00ff, 0x0178, 0x2044, 0x20ac, 0x2039, 0x203a, 0xfb01, 0xfb02,
  0x2021, 0x00b7, 0x201a, 0x201e, 0x2030, 0x00c2, 0x00ca, 0x00c1, 0x00cb, 0x00c8, 0x00cd, 0x00ce,
  0x00cf, 0x00cc, 0x00d3, 0x00d4, 0xf8ff, 0x00d2, 0x00da, 0x00db, 0x00d9, 0x0131, 0x02c6, 0x02dc,
  0x00af, 0x02d8, 0x02d9, 0x02da, 0x00b8, 0x02dd, 0x02db, 0x02c7,
];
const HIGH_SET = new Set(HIGH);

/** The longest Mac file or folder name, in MacRoman bytes. */
export const MAC_NAME_MAX = 31;
/** The longest AFP volume name. */
export const MAC_VOLUME_MAX = 27;

/** Whether MacRoman has the code point (control characters excluded). */
export function inMacRoman(codePoint: number): boolean {
  if (codePoint >= 0x20 && codePoint < 0x7f) return true;
  return HIGH_SET.has(codePoint);
}

/** A placeholder for a character MacRoman cannot hold, while mangling. */
const UNMAPPED = "\u0000";

/** FNV-1a over UTF-16 code units: 4 upper-case hex digits. */
function hash4(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return ((h ^ (h >>> 16)) & 0xffff).toString(16).toUpperCase().padStart(4, "0");
}

function swapSeparators(name: string, from: string, to: string): string {
  return name.split(from).join(to);
}

/** The Mac name for a Yore name, at most `max` MacRoman bytes. */
export function toMacName(name: string, max = MAC_NAME_MAX): string {
  const nfc = name.normalize("NFC");
  const swapped = swapSeparators(nfc, ":", "/");
  const chars = Array.from(swapped);
  const fits = chars.every((c) =>
    inMacRoman(checkedInvariant(c.codePointAt(0), "required c.codePointAt(0)")),
  );
  if (fits && chars.length <= max && chars.length > 0) return swapped;
  // Mangle: unencodable → its letter without accents when MacRoman has
  // that, else '_' (a run of them one '_'); keep a short extension, cut
  // the stem.
  const clean: string[] = [];
  for (const c of chars) {
    if (inMacRoman(checkedInvariant(c.codePointAt(0), "required c.codePointAt(0)"))) clean.push(c);
    else {
      const plain = Array.from(c.normalize("NFD").replace(/\p{M}+/gu, ""));
      if (
        plain.length &&
        plain.every((p) =>
          inMacRoman(checkedInvariant(p.codePointAt(0), "required p.codePointAt(0)")),
        )
      )
        clean.push(...plain);
      else if (clean.at(-1) !== UNMAPPED) clean.push(UNMAPPED);
    }
  }
  for (let i = 0; i < clean.length; i++) if (clean[i] === UNMAPPED) clean[i] = "_";
  const dot = clean.lastIndexOf(".");
  const ext = dot > 0 && clean.length - dot <= 6 ? clean.slice(dot) : [];
  const stem = ext.length ? clean.slice(0, dot) : clean;
  const tag = `#${hash4(nfc)}`;
  const room = Math.max(1, max - tag.length - ext.length);
  return stem.slice(0, room).join("") + tag + ext.join("");
}

/** The Yore name for a name a Mac gave a new file (':' cannot occur; '/' can). */
export function fromMacName(name: string): string {
  return swapSeparators(name.normalize("NFC"), "/", ":");
}

/** Whether two Mac names name the same file (HFS compares without case). */
export function sameMacName(a: string, b: string): boolean {
  if (a === b) return true;
  return a.normalize("NFC").toLocaleLowerCase("en") === b.normalize("NFC").toLocaleLowerCase("en");
}

/**
 * Mac names for a folder's entries, unique within it: a name another entry
 * already maps to (two Yore names differing only in case, or two mangles
 * that collide) gets " 2", " 3"… before its extension. Entries keep their
 * order, so the same folder always maps the same way.
 */
export function macNamesFor(names: readonly string[], max = MAC_NAME_MAX): string[] {
  const taken: string[] = [];
  const out: string[] = [];
  for (const name of names) {
    let mac = toMacName(name, max);
    for (let n = 2; taken.some((t) => sameMacName(t, mac)); n++) {
      const dot = mac.lastIndexOf(".");
      const ext = dot > 0 && mac.length - dot <= 6 ? mac.slice(dot) : "";
      const stem = ext ? mac.slice(0, dot) : mac;
      const suffix = ` ${String(n)}`;
      mac =
        Array.from(stem)
          .slice(0, max - suffix.length - ext.length)
          .join("") +
        suffix +
        ext;
    }
    taken.push(mac);
    out.push(mac);
  }
  return out;
}

// ── The other direction: a Mac's own names, read by Yore (the Neighbors
// source, a Mac's volumes in /Neighbors). The same ':'/'/' swap, inverted:
// a Mac name with '/' ("Notes 1/2") is the Yore segment "Notes 1:2", and
// back. Nothing is mangled this way: a Mac name always has a Yore name.

/** The Yore path segment for a name a Mac lists (its '/' becomes ':'). */
export function segmentForMacName(name: string): string {
  return fromMacName(name);
}

/** The Mac name a Yore path segment names on a Mac ("Notes 1:2" →
 *  "Notes 1/2"), or null when a Mac cannot have that name (a character
 *  MacRoman lacks, more than `max` bytes, a control character). */
export function macNameForSegment(segment: string, max = MAC_NAME_MAX): string | null {
  const mac = swapSeparators(segment.normalize("NFC"), ":", "/");
  let count = 0;
  for (const c of mac) {
    const cp = c.codePointAt(0);
    if (cp === undefined || !inMacRoman(cp)) return null;
    count++;
    if (count > max) return null;
  }
  if (!count) return null;
  return mac;
}

/** A string's MacRoman bytes (a password as a Mac stores it), or null when
 *  MacRoman cannot hold it. */
export function macRomanBytes(text: string): Uint8Array | null {
  const out: number[] = [];
  for (const c of text.normalize("NFC")) {
    const cp = c.codePointAt(0);
    if (cp === undefined) return null;
    if (cp < 0x80) out.push(cp);
    else {
      const at = HIGH.indexOf(cp);
      if (at < 0) return null;
      out.push(0x80 + at);
    }
  }
  return Uint8Array.from(out);
}

/** Whether a name a Mac sent may name a Yore file. */
export function isValidMacName(name: string): boolean {
  if (!name || name === "." || name === "..") return false;
  if (Array.from(name).length > MAC_NAME_MAX) return false;
  return !Array.from(name).some(
    (c) => c === ":" || checkedInvariant(c.codePointAt(0), "required c.codePointAt(0)") < 0x20,
  );
}
