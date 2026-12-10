import { CREDITS } from "../../sdk/system/apps/credits.ts";

export const manifest = {
  label: "Omnia",
  kind: "app",
  category: "reference",
  icon: "px-book",
  description:
    "Omnia — a multimedia reference library: the 1911 Encyclopædia Britannica, Webster's 1913 dictionary, and more, all offline. A time capsule.",
  credits: [CREDITS.omniaData],
  keywords: [
    "encyclopedia",
    "encyclopaedia",
    "britannica",
    "reference",
    "dictionary",
    "webster",
    "knowledge",
    "lookup",
    "define",
    "article",
    "omnia",
  ],
  help: "apps/omnia/help.md",
  // The encyclopedia corpus ships as an on-demand disc package (issue #288).
  // "omnia-images" is an optional companion disc carrying the EB1911 plate
  // scans (#291) — the reader installs it on demand when a figure is shown.
  packages: ["omnia", { id: "omnia-images", optional: true }],
  module: () => import("./index.ts"),
  worker: new URL("./index.ts", import.meta.url).href,
};
