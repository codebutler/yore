import { CREDITS } from "../../sdk/system/apps/credits.ts";

// Champagne — Mac OS X 10.6 Snow Leopard programs, on a reimplemented Darwin
// kernel running Apple's own 10.6.7 libraries (vendor/champagne). The Mac OS X
// counterpart of Executor (classic Mac OS) and Wine (Win32).

/** The documents Open With can hand TextEdit (opened from /Volumes/Yore). */
export const TEXTEDIT_DOCUMENTS = ["txt", "text", "rtf", "html", "htm", "doc", "docx", "odt"];

export const manifest = {
  label: "Champagne",
  kind: "app",
  category: "legacy",
  icon: "px-wine-glass",
  description:
    "Runs Mac OS X 10.6 Snow Leopard programs — TextEdit, Calculator, Stickies — on Apple's own system libraries, in WebAssembly.",
  credits: [CREDITS.champagne, CREDITS.champagneUnicornQemu, CREDITS.champagneTinf],
  keywords: [
    "mac",
    "os x",
    "snow leopard",
    "10.6",
    "darwin",
    "textedit",
    "calculator",
    "stickies",
    "cocoa",
    "apple",
  ],
  help: "apps/champagne/help.md",
  packages: ["champagne-root"],
  // Open With ▸ Champagne (never the default): TextEdit opens the file where
  // it is, on the Yore volume (yore-volume.ts).
  secondaryOpens: [{ ext: TEXTEDIT_DOCUMENTS }],
  module: () => import("./index.ts"),
};
