import { TEXTEDIT_DOCUMENTS } from "../../../../apps/champagne/documents.ts";
import { CREDITS } from "../../../../sdk/system/apps/credits.ts";

// Champagne on Linux: the engine is a program of its own (packaging/arch/champagne),
// and each Mac program's windows are windows of the desktop. What it is
// elsewhere is apps/champagne.
export const manifest = {
  label: "Champagne",
  kind: "app",
  category: "legacy",
  icon: "px-wine-glass",
  description:
    "Runs programs of Mac OS X 10.6 Snow Leopard (TextEdit, Calculator, Stickies) on Apple's own system libraries.",
  credits: [CREDITS.champagne, CREDITS.champagneUnicornQemu, CREDITS.champagneTinf],
  content: ["apps/champagne/icons/"],
  keywords: [
    "mac",
    "os x",
    "snow leopard",
    "10.6",
    "darwin",
    "cocoa",
    "apple",
    "textedit",
    "calculator",
    "stickies",
  ],
  // Open With only.
  secondaryOpens: [{ ext: TEXTEDIT_DOCUMENTS }],
  help: "shell/platforms/linux-programs/champagne/help.md",
  module: () => import("./index.ts"),
};
