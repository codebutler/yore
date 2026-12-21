import { CREDITS } from "../../sdk/system/apps/credits.ts";

export const manifest = {
  label: "Viewer",
  kind: "app",
  category: "accessories",
  icon: "px-sunglasses",
  fileIcon: "px-file-text",
  description: "PDF document and 3D model viewer.",
  credits: [CREDITS.pdfium],
  keywords: [
    "pdf",
    "document",
    "reader",
    "preview",
    "acrobat",
    "view",
    "book",
    "obj",
    "3d",
    "model",
  ],
  openMimes: ["application/pdf", "model/obj"],
  openExts: ["pdf", "obj"],
  help: "apps/viewer/help.md",
  module: () => import("./index.ts"),
  worker: new URL("./index.ts", import.meta.url).href,
};
