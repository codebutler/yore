export const manifest = {
  label: "Linux (aarch64)",
  kind: "app",
  category: "legacy",
  icon: "px-linux",
  description: "Run aarch64 Linux programs in a worker.",
  keywords: ["unkernel", "nix", "terminal"],
  module: () => import("./index.ts"),
};
