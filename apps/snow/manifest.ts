import { CREDITS } from "../../sdk/system/apps/credits.ts";

export const manifest = {
  label: "Snow",
  kind: "wallpaper",
  icon: "px-cloud",
  credits: [CREDITS.matterJs],
  module: () => import("./index.ts"),
};
