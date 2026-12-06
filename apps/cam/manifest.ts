import { CREDITS } from "../../sdk/system/apps/credits.ts";

export const manifest = {
  label: "Cam",
  kind: "app",
  category: "media",
  icon: "px-video",
  description: "Webcam viewer for snapshots and video.",
  credits: [CREDITS.mediapipeSelfie],
  keywords: ["webcam", "camera", "photo", "picture", "selfie", "video", "photobooth"],
  help: "apps/cam/help.md",
  module: () => import("./index.ts"),
};
