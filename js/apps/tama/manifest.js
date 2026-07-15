export const manifest = {
  label: "Tama",
  kind: "app",
  category: "legacy",
  icon: "px-tama",
  description:
    "Original 1996 Tamagotchi P1 keychain pet, emulated cycle-accurately (TamaLIB). Bring your own ROM dump.",
  keywords: [
    "tamagotchi",
    "virtual pet",
    "pet",
    "keychain",
    "bandai",
    "emulator",
    "tamalib",
    "p1",
    "legacy",
  ],
  // The standard P1 dump circulates as "tama.b"; .b is claimed as a
  // secondary opener only (too generic to default-route every .b file).
  secondaryOpens: [{ type: "file", ext: ["b"] }],
  help: "js/apps/tama/help.md",
  module: () => import("./index.ts"),
};
