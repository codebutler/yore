import { CREDITS } from "../../sdk/system/apps/credits.ts";

// ClassiCube — the open-source Minecraft Classic engine (classicube.net),
// compiled to WebAssembly and vendored under vendor/classicube/. Single
// windowed app that boots into ClassiCube's launcher; Singleplayer generates
// and lets you build in a voxel world (worlds + settings persist to
// IndexedDB). engine.ts owns the wasm + canvas binding; this manifest is pure
// data so importing it at boot stays cheap.
export const manifest = {
  label: "ClassiCube",
  kind: "app",
  category: "legacy",
  icon: "px-classicube",
  description: "ClassiCube — open-source Minecraft Classic. Build in a voxel world.",
  credits: [CREDITS.classicube],
  keywords: ["classicube", "minecraft", "classic", "voxel", "blocks", "sandbox", "3d", "game"],
  help: "apps/classicube/help.md",
  module: () => import("./index.ts"),
};
