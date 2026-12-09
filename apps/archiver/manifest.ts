import { CREDITS } from "../../sdk/system/apps/credits.ts";

// Archiver — open / browse / extract archive files (zip, rar, 7z, tar,
// gz, bz2, xz, iso, cab, …) via the vendored libarchive.js WASM engine.
// WinRAR-inspired chrome: toolbar of labeled icon buttons, a path field
// for navigating folders inside the archive, and a file list.
//
// Archives are the catch-all `file` VFS type, so we can't claim them via
// `opens` (a type code) without grabbing every file. Instead the known
// archive extensions route to Archiver as the default `file` handler in
// file-opener.js, and `secondaryOpens` lists them so Archiver also shows
// up in the "Open With ▸" menu for anything else.
const ARCHIVE_EXTS = [
  "zip",
  "rar",
  "7z",
  "tar",
  "gz",
  "tgz",
  "bz2",
  "tbz",
  "tbz2",
  "xz",
  "txz",
  "lzma",
  "zst",
  "zstd",
  "cab",
  "iso",
  "cpio",
  "ar",
  "jar",
  "war",
  "apk",
  "sit",
];

export const manifest = {
  label: "Archiver",
  kind: "app",
  category: "accessories",
  icon: "px-archive",
  fileIcon: "px-archive",
  description: "Open, browse, and extract archive files — zip, rar, 7z, tar, gz, and more.",
  credits: [CREDITS.libarchive, CREDITS.stuffit],
  keywords: [
    "archive",
    "zip",
    "unzip",
    "rar",
    "unrar",
    "7z",
    "7zip",
    "tar",
    "gzip",
    "extract",
    "decompress",
    "winzip",
    "winrar",
    "compress",
    "sit",
    "stuffit",
    "macintosh",
    "resource fork",
  ],
  // Default opener for archive extensions (file-opener.js scans
  // manifests' openExts) — except .iso, which mounts as a removable
  // volume by default; Archiver stays available for it via the
  // secondaryOpens ("Open With ▸") list below.
  openExts: ARCHIVE_EXTS.filter((ext) => ext !== "iso"),
  secondaryOpens: [{ type: "file", ext: ARCHIVE_EXTS }],
  // Context-menu plugin: contribute an "Extract" verb for archive files so
  // right-clicking one in Filer/Desktop can extract it without those shells
  // knowing Archiver exists (see sdk/system/files/internal/file-actions.js). The action is offered
  // from this pure manifest data; Archiver's code loads only on click, via
  // the runFileAction hook in index.ts.
  fileActions: [
    {
      id: "extract",
      label: "Extract",
      icon: "px-archive",
      match: { type: "file", ext: ARCHIVE_EXTS },
    },
  ],
  help: "apps/archiver/help.md",
  module: () => import("./index.ts"),
};

export { ARCHIVE_EXTS };
