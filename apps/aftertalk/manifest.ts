export const manifest = {
  label: "AfterTalk",
  kind: "app",
  category: "internet",
  icon: "px-apple-finder",
  description:
    "Discover AppleTalk and AFP servers, mount Classic Mac volumes into YoreFS, and share folders over AppleShare.",
  keywords: [
    "aftertalk",
    "appletalk",
    "afp",
    "appleshare",
    "chooser",
    "classic mac",
    "ethertalk",
    "dsi",
    "volumes",
    "mount",
    "file sharing",
  ],
  help: "apps/aftertalk/help.md",
  module: () => import("./index.ts"),
};
