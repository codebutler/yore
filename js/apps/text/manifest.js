export const manifest = {
  label: "Text",
  kind: "app",
  category: "tool",
  icon: "px-file-text",
  fileIcon: "px-file-text",
  description: "Plain-text editor.",
  help: "js/apps/text/help.md",
  keywords: ["editor", "text", "txt", "notepad", "plain text", "code", "edit"],
  opens: ["txt"],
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
  module: () => import("./index.js"),

  // Scriptable surface — see docs/cross-app-scripting.md §7. Editing verbs
  // (insertText / content / save) act on the frontmost open text window.
  verbs: {
    new: {
      description: "Open a fresh draft window, optionally seeded with text.",
      args: { text: { type: "string", optional: true } },
      returns: { type: "string", description: "VFS path of the new draft" },
      jsMethod: "newDoc", // `new` is a Wren keyword-adjacent name kept off the instance
    },
    insertText: {
      description: "Insert text at the caret of the frontmost text window.",
      args: { text: { type: "string" } },
    },
    content: {
      description: "Return the full text of the frontmost text window.",
      args: {},
      returns: { type: "string" },
    },
    save: {
      description: "Flush the frontmost text window's pending edits to disk.",
      args: {},
    },
  },
};
