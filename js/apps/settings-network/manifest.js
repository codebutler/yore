export const manifest = {
  label: "TCP/IP",
  kind: "app",
  category: "setting", // lives in /System/Settings
  icon: "px-globe",
  description: "Configure the self-contained virtual network (gateway, DHCP, DNS).",
  keywords: ["tcpip", "tcp/ip", "network", "settings", "dhcp", "dns", "gateway", "virtual", "vnet"],
  help: "js/apps/settings-network/help.md",
  module: () => import("./index.js"),
};
