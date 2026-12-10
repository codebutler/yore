import { CREDITS } from "../../sdk/system/apps/credits.ts";

export const manifest = {
  label: "Text",
  kind: "app",
  category: "accessories",
  icon: "px-file-text",
  fileIcon: "px-file-text",
  description: "Plain-text editor.",
  credits: [CREDITS.codemirror, CREDITS.yjs, CREDITS.yCodemirror, CREDITS.marked, CREDITS.jsPdf],
  help: "apps/text/help.md",
  keywords: ["editor", "text", "txt", "notepad", "plain text", "code", "edit"],
  opens: ["txt"],
  secondaryOpens: ["wap"],
  // Default opener for plain-text `file` records. `opens` only matches the
  // 'txt' *type code*; files written outside the New flow (terminal
  // redirection, drag-in, etc.) land as generic `type: "file"` and route by
  // mime/extension instead — so Text claims text/plain plus the common
  // text/code/config extensions. The file-opener also content-sniffs an
  // unrecognized file and re-resolves text/plain back here, so an
  // extension-less text file still opens in Text.
  openMimes: ["text/plain"],
  openExts: [
    "txt",
    "text",
    "log",
    "md",
    "markdown",
    "csv",
    "tsv",
    "ini",
    "cfg",
    "conf",
    "json",
    "yaml",
    "yml",
    "toml",
    "xml",
    "sh",
    "bash",
    "js",
    "mjs",
    "cjs",
    "ts",
    "jsx",
    "tsx",
    "css",
    "py",
    "rb",
    "lua",
    "sql",
    "c",
    "h",
    "cpp",
    "hpp",
    "java",
    "go",
    "rs",
    "diff",
    "patch",
  ],
  creates: [
    {
      label: "Text",
      type: "txt",
      defaultName: "Untitled.txt",
      defaultRecord: { type: "txt", creator: "text", body: "" },
    },
  ],
  module: () => import("./index.ts"),
  worker: new URL("./index.ts", import.meta.url).href,

  // Scriptable surface — see docs/app-isolation.md §4. Editing verbs
  // (insertText / content / save) act on the frontmost open text window.
  scripting: () => import("./scripting.ts"),
  verbs: {
    new: {
      description: "Open a fresh draft window, optionally seeded with text.",
      args: { text: { type: "string", optional: true } },
      returns: { type: "string", description: "VFS path of the new draft" },
    },
    insertText: {
      description:
        "Insert text at the CARET of the frontmost text window (mid-document). For 'add a line', prefer appendLine; for 'write …', prefer setContent.",
      args: { text: { type: "string" } },
    },
    appendLine: {
      description:
        "Append text as a NEW LINE at the end of the frontmost text window (starts a new line unless the document is empty). Use for 'add a line that says …'.",
      args: { text: { type: "string" } },
    },
    setContent: {
      description:
        "Replace the ENTIRE text of the frontmost window with `text`. Use for 'write …' or 'set the document to …'.",
      args: { text: { type: "string" } },
    },
    content: {
      description: "Return the full text of the frontmost text window.",
      args: {},
      returns: { type: "string" },
      raises: false, // read-only query — don't raise the window (issue #440)
    },
    save: {
      description: "Flush the frontmost text window's pending edits to disk.",
      args: {},
    },
  },
};
