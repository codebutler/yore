// Type and creator codes for files that carry none. A classic Mac picks the
// application that opens a document by its creator, and the icon by both; a
// file from Yore has an extension instead. This small table names what a
// System 7.5 Mac most plausibly has for each (SimpleText, PictureViewer,
// MoviePlayer, StuffIt Expander, Acrobat Reader); anything else is an
// unknown document ("????"), which the Finder shows and copies as it is.

export interface TypeCreator {
  readonly macType: string;
  readonly macCreator: string;
}

const TEXT: TypeCreator = { macType: "TEXT", macCreator: "ttxt" };
const BY_EXTENSION: Readonly<Record<string, TypeCreator>> = {
  txt: TEXT,
  text: TEXT,
  md: TEXT,
  csv: TEXT,
  log: TEXT,
  json: TEXT,
  wren: TEXT,
  js: TEXT,
  ts: TEXT,
  c: TEXT,
  h: TEXT,
  html: TEXT,
  htm: TEXT,
  css: TEXT,
  rtf: TEXT,
  hqx: { macType: "TEXT", macCreator: "SITx" },
  pict: { macType: "PICT", macCreator: "ttxt" },
  pct: { macType: "PICT", macCreator: "ttxt" },
  jpg: { macType: "JPEG", macCreator: "ogle" },
  jpeg: { macType: "JPEG", macCreator: "ogle" },
  gif: { macType: "GIFf", macCreator: "ogle" },
  png: { macType: "PNGf", macCreator: "ogle" },
  tif: { macType: "TIFF", macCreator: "ogle" },
  tiff: { macType: "TIFF", macCreator: "ogle" },
  bmp: { macType: "BMPf", macCreator: "ogle" },
  pdf: { macType: "PDF ", macCreator: "CARO" },
  sit: { macType: "SIT!", macCreator: "SITx" },
  sea: { macType: "APPL", macCreator: "????" },
  zip: { macType: "ZIP ", macCreator: "SITx" },
  bin: { macType: "BINA", macCreator: "SITx" },
  mov: { macType: "MooV", macCreator: "TVOD" },
  mid: { macType: "Midi", macCreator: "TVOD" },
  midi: { macType: "Midi", macCreator: "TVOD" },
  aif: { macType: "AIFF", macCreator: "TVOD" },
  aiff: { macType: "AIFF", macCreator: "TVOD" },
  wav: { macType: "WAVE", macCreator: "TVOD" },
  mp3: { macType: "MPG3", macCreator: "TVOD" },
};
const UNKNOWN: TypeCreator = { macType: "????", macCreator: "????" };

/**
 * The codes for a file: its own when it has them, else by extension, else
 * TEXT for a note (Yore's inline text record), else unknown.
 */
export function typeCreatorFor(name: string, own: TypeCreator | null, vfsType = ""): TypeCreator {
  if (own && own.macType.length === 4 && own.macCreator.length === 4) return own;
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase();
  const byExt = ext ? BY_EXTENSION[ext] : undefined;
  if (byExt) return byExt;
  if (vfsType === "note") return TEXT;
  return UNKNOWN;
}
