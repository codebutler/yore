import { CREDITS } from "../../sdk/system/apps/credits.ts";

export const manifest = {
  label: "TCP/IP",
  kind: "app",
  category: "setting", // lives in /System/Settings
  icon: "px-globe",
  description: "Configure the self-contained virtual network (gateway, DHCP, DNS).",
  credits: [CREDITS.tcpip],
  keywords: ["tcpip", "tcp/ip", "network", "settings", "dhcp", "dns", "gateway", "virtual", "vnet"],
  // There it is the computer's own network.
  linux: {
    label: "Network",
    description: "See how the computer is connected, and its addresses.",
    keywords: ["network", "internet", "ethernet", "cable", "address", "dns", "ip"],
  },
  help: "apps/settings-network/help.md",
  module: () => import("./index.ts"),
  worker: new URL("./index.ts", import.meta.url).href,
};
