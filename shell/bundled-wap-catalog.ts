import { SAMPLES } from "../apps/wrench/sample-catalog.ts";
import type { BundledWap } from "../sdk/system/apps/internal/app-volumes.ts";

/** Files shipped with the system; their YAML is read directly from these URLs. */
export const SHIPPED_WRAP_PROJECTS: readonly BundledWap[] = [
  {
    path: "/Apps/Accessories/Calc.wap",
    url: new URL("../apps/calc/calc.wap", import.meta.url).href,
    icon: "px-calculator",
  },
  {
    path: "/Apps/Accessories/Clock.wap",
    url: new URL("../apps/clock/clock.wap", import.meta.url).href,
    icon: "px-clock",
  },
  {
    path: "/Apps/Internet/Telnet.wap",
    url: new URL("../apps/telnet/telnet.wap", import.meta.url).href,
    icon: "px-modem",
  },
  ...SAMPLES.filter((sample) => sample.category === "games").map((sample) => ({
    path: `/Apps/Games/${sample.title}.wap`,
    url: new URL(`../apps/wrench/samples/${sample.file}`, import.meta.url).href,
    icon: sample.icon.startsWith("px-") ? sample.icon : `px-${sample.icon}`,
  })),
];
