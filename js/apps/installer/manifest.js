export const manifest = {
  label: "Setup",
  kind: "app",
  category: "service",
  icon: "px-cd",
  description: "Installs disc packages on demand.",
  keywords: ["setup", "install", "installer", "disc", "package"],
  // category:"service" → /System/Apps, the home for behind-the-scenes apps.
  // The Start menu only enumerates /Apps, so Setup stays out of it (it's a
  // driver for ensureDisc, not a user-launched app) while remaining
  // browsable in Filer. Add/Remove Programs is the user-facing entry point.
  module: () => import("./index.ts"),
};
