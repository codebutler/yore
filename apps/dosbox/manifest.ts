import { CREDITS } from "../../sdk/system/apps/credits.ts";

// DOSBox — DOSBox compiled to wasm (js-dos 6.22, vendored under
// vendor/dosbox/). Single windowed app: boots straight to a C:\> prompt
// on a virtual disk. engine.ts owns the wasm + canvas binding; this
// manifest is pure data so importing it at boot stays cheap.
export const manifest = {
  label: "DOSBox",
  kind: "app",
  category: "legacy",
  icon: "px-dosbox",
  description: "DOS prompt — DOSBox (MS-DOS emulator) compiled to WebAssembly.",
  credits: [CREDITS.dosbox],
  keywords: ["dos", "dosbox", "ms-dos", "emulator", "prompt", "retro", "command", "game"],
  // Secondary handler for .zip archives: openFile extracts onto C: and
  // drops to the prompt. Not a default opener (zips otherwise download) —
  // surfaced via the "Open With ▸" context-menu submenu. See #114.
  // DOS executables auto-route here (mounted onto C: and run). `.exe` is
  // Wine's by default now (it content-sniffs and hands DOS-only MZ programs
  // back here), so exe stays reachable via "Open With ▸" only.
  openExts: ["com", "bat"],
  secondaryOpens: [{ type: "file", ext: ["zip", "exe"] }],
  help: "apps/dosbox/help.md",
  module: () => import("./index.ts"),

  // Scriptable surface — see docs/app-isolation.md §4.
  scripting: () => import("./scripting.ts"),
  verbs: {
    openProgram: {
      description:
        "Boot a DOS executable or archive at the given VFS path in a transient C: drive.",
      args: {
        path: { type: "string" },
        name: { type: "string", optional: true },
        origName: { type: "string", optional: true },
      },
    },
  },
};
