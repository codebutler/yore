// The words in a file, whatever kind it is: plain text as it is, a document's
// text out of its zip (Word, OpenDocument, EPUB…) or its PDF. A file is a
// stranger's: what it says of its own size is not believed, and this runs in a
// process of its own (reader.ts).
import { extname } from "node:path";
import { inflateRawSync } from "node:zlib";
import { isSecret } from "../../../sdk/system/files/internal/kept-paths.ts";

/** The most of one file's text that is kept, in characters. */
export const MOST_TEXT = 1_000_000;
/** The most of a plain file that is read. */
export const MOST_PLAIN = 2_000_000;
/** The largest document that is opened: it has to be read whole. */
export const MOST_DOCUMENT = 64_000_000;
/** The most that one part of a zip may become. */
const MOST_PART = 16_000_000;

/** Which parts of a zipped document hold its text. */
const ZIPPED: Readonly<Record<string, RegExp>> = Object.fromEntries(
  (
    [
      [
        ["docx", "docm", "dotx"],
        /^word\/(document|footnotes|endnotes|comments|header\d*|footer\d*)\.xml$/,
      ],
      [["pptx", "pptm", "ppsx"], /^ppt\/(slides|notesSlides)\/[^/]+\.xml$/],
      [["xlsx", "xlsm"], /^xl\/(sharedStrings|worksheets\/[^/]+)\.xml$/],
      [["odt", "ods", "odp", "odg", "ott"], /^content\.xml$/],
      [["epub"], /\.x?html?$/i],
    ] as const
  ).flatMap(([kinds, parts]) => kinds.map((kind) => [kind, parts])),
);
const MARKED = new Set(["html", "htm", "xhtml", "xml", "svg", "fb2"]);
/** Known to hold no text, so that they are not even opened. */
const WITHOUT = new Set(
  `jpg jpeg jpe png gif webp avif heic heif bmp tif tiff ico icns psd xcf raw cr2 cr3 nef arw dng orf rw2
  mp3 m4a aac flac ogg oga opus wav aif aiff wma mid mp4 m4v mkv webm mov avi wmv mpg mpeg ts vob srm
  zip gz tgz bz2 xz zst 7z rar tar iso img dmg deb rpm pkg jar apk appimage flatpak qcow2 vdi vmdk
  exe dll msi so o a pyc class wasm bin dat db sqlite sqlite3 mdb woff woff2 ttf otf eot
  kdbx gpg pgp p12 pfx jks keystore age`.split(/\s+/),
);

const kindOf = (name: string) => extname(name).slice(1).toLowerCase();

export type FileKind = "none" | "plain" | "document";
export function fileKind(name: string): FileKind {
  const kind = kindOf(name);
  if (WITHOUT.has(kind)) return "none";
  return kind === "pdf" || Object.hasOwn(ZIPPED, kind) ? "document" : "plain";
}

const ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** The text of XML or HTML. A tag parts words only where it starts a line. */
export function unmarked(text: string): string {
  return text
    .replace(/<!--[\s\S]*?(?:-->|$)/g, " ")
    .replace(/<(script|style)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, " ")
    .replace(/<\/?([\w:.-]*)[^<>]*>/g, (_tag, name: string) =>
      // (Word cuts a word in runs of its own: they stay one.)
      /^(?:w:(?:r|t|rPr|b|i|u|color|sz|szCs|lang|rFonts|proofErr|bookmark\w*)|a:(?:r|t|rPr)|text:span|b|i|u|em|strong|span|a|code|sup|sub|font|small|mark)$/i.test(
        name,
      )
        ? ""
        : " ",
    )
    .replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(\w{1,8}));/gi, (all, ten, sixteen, name) => {
      const code = ten ? Number(ten) : sixteen ? Number.parseInt(String(sixteen), 16) : 0;
      if (code) return code <= 0x10ffff ? String.fromCodePoint(code) : " ";
      return ENTITIES[String(name).toLowerCase()] ?? all;
    });
}

/** Plain text; null when it is none. `isCut`: the file goes on after `bytes`. */
export function plainText(bytes: Uint8Array, isCut = false): string | null {
  const [a, b] = bytes;
  if ((a === 0xff && b === 0xfe) || (a === 0xfe && b === 0xff))
    return new TextDecoder(a === 0xff ? "utf-16le" : "utf-16be").decode(bytes);
  if (bytes.subarray(0, 8192).includes(0)) return null;
  try {
    // (Cut off, it may end in the middle of a character. A whole one that does
    // is not UTF-8.)
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: isCut });
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/** The parts of a zip whose names `wanted` takes, one after the other. */
export function* zipParts(bytes: Uint8Array, wanted: RegExp): Generator<Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  let end = bytes.length - 22;
  const last = Math.max(0, end - 65_535);
  while (end >= last && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < last) return;
  let at = view.getUint32(end + 16, true);
  for (let left = view.getUint16(end + 10, true); left > 0; left--) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== 0x02014b50) return;
    const [way, size, nameLength] = [
      view.getUint16(at + 10, true),
      view.getUint32(at + 20, true),
      view.getUint16(at + 28, true),
    ];
    const local = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    if (!wanted.test(name) || local + 30 > bytes.length) continue;
    const from = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const packed = bytes.subarray(from, from + size);
    if (way === 0) yield packed;
    else if (way === 8)
      try {
        yield inflateRawSync(packed, { maxOutputLength: MOST_PART });
      } catch {
        // Broken, or larger than any text: the others may do.
      }
  }
}

/** Whether a private key is anywhere in it: after its certificates, or in the
 *  settings of a program. (A text that only names how one begins has none.) */
const holdsKey = (text: string) =>
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----(?:\\[rn]|\s)*[A-Za-z0-9+/]/.test(text);

/** The words of the file `name` that holds `bytes`; null when it has none, or a
 *  private key. `pdf` reads one of those. */
export async function wordsOf(
  name: string,
  bytes: Uint8Array,
  pdf: (bytes: Uint8Array, most: number) => Promise<string | null>,
): Promise<string | null> {
  // (A PDF's may be a little over it: a page ends with a line's end.)
  const text = (await textOf(name, bytes, pdf))?.slice(0, MOST_TEXT) ?? null;
  return text === null || holdsKey(text) ? null : text;
}

async function textOf(
  name: string,
  bytes: Uint8Array,
  pdf: (bytes: Uint8Array, most: number) => Promise<string | null>,
): Promise<string | null> {
  const kind = kindOf(name);
  if (kind === "pdf") return pdf(bytes, MOST_TEXT);
  const parts = Object.hasOwn(ZIPPED, kind) ? ZIPPED[kind] : undefined;
  if (parts) {
    let text = "";
    for (const part of zipParts(bytes, parts)) {
      text += `${unmarked(new TextDecoder().decode(part))}\n`;
      if (text.length > MOST_TEXT) break;
    }
    return text.trim() ? text : null;
  }
  if (isSecret(name, bytes)) return null;
  const text = plainText(bytes, bytes.length >= MOST_PLAIN);
  if (text === null) return null;
  return MARKED.has(kind) ? unmarked(text) : text;
}
