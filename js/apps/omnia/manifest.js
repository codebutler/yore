export const manifest = {
  label: "Omnia",
  kind: "app",
  category: "reference",
  icon: "px-book",
  description:
    "Omnia — a multimedia reference library: the 1911 Encyclopædia Britannica, Webster's 1913 dictionary, and more, all offline. A time capsule.",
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
  help: "js/apps/omnia/help.md",
  // The encyclopedia corpus ships as an on-demand disc package (issue #288).
  packages: ["omnia"],
  module: () => import("./index.js"),
};
