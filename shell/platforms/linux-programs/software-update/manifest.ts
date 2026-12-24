// The updates of the computer's own software, where its packages are pacman's.
export const manifest = {
  label: "Software Update",
  kind: "app",
  category: "setting",
  icon: "px-download",
  description: "Update Yore and everything else on this computer.",
  keywords: ["update", "upgrade", "pacman", "packages", "version", "settings"],
  module: () => import("./index.ts"),
};
