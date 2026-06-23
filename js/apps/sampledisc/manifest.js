export const manifest = {
  label: "Sample Disc",
  kind: "app",
  category: "tool",
  icon: "px-cd",
  description: "Demo: installs and mounts the sample disc package on demand.",
  keywords: ["sample", "disc", "package", "install", "demo", "cd"],
  module: () => import("./index.js"),
};
