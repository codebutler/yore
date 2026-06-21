export const manifest = {
  label: "Network",
  kind: "app",
  category: "system",
  icon: "px-globe",
  description: "Configure the self-contained virtual network (gateway, DHCP, DNS).",
  keywords: ["network", "settings", "dhcp", "dns", "gateway", "virtual", "vnet"],
  module: () => import("./index.js"),
};
