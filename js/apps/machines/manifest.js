export const manifest = {
  label: "Machines",
  kind: "app",
  category: "system",
  icon: "px-monitor",
  description: "Run virtual machines — a library of guest OSes (x86 via v86).",
  keywords: ["vm", "virtual", "machine", "emulator", "virtualbox", "vmware", "v86", "x86", "os"],
  module: () => import("./index.js"),
};
