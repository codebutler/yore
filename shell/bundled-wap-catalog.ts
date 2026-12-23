import { SAMPLES } from "../apps/wrench/sample-catalog.ts";
import type { BundledWap } from "../sdk/system/apps/internal/app-volumes.ts";
import { parseProject } from "../sdk/wren/runtime/project-model.ts";
import { wapPresentation } from "./wap-presentation.ts";

const present = (icon: string) => (body: string) => wapPresentation(parseProject(body), icon);

/** Files shipped with the system; their YAML is read directly from these URLs. */
export const SHIPPED_WRAP_PROJECTS: readonly BundledWap[] = [
  {
    path: "/Apps/Accessories/Calc.wap",
    url: new URL("../apps/calc/calc.wap", import.meta.url).href,
    icon: "px-calculator",
    present: present("px-calculator"),
  },
  {
    path: "/Apps/Accessories/Clock.wap",
    url: new URL("../apps/clock/clock.wap", import.meta.url).href,
    icon: "px-clock",
    present: present("px-clock"),
  },
  {
    path: "/Apps/Internet/Telnet.wap",
    url: new URL("../apps/telnet/telnet.wap", import.meta.url).href,
    icon: "px-modem",
    present: present("px-modem"),
  },
  {
    path: "/Apps/Internet/Porthole.wap",
    url: new URL("../apps/porthole/porthole.wap", import.meta.url).href,
    icon: "px-monitor",
    present: present("px-monitor"),
  },
  {
    path: "/Apps/Internet/Beacon.wap",
    url: new URL("../apps/beacon/beacon.wap", import.meta.url).href,
    icon: "px-rss-square",
    present: present("px-rss-square"),
  },
  {
    path: "/Apps/Internet/Chirp.wap",
    url: new URL("../apps/chirp/chirp.wap", import.meta.url).href,
    icon: "px-twitter",
    present: present("px-twitter"),
  },
  {
    path: "/Apps/Internet/Mail.wap",
    url: new URL("../apps/mail/mail.wap", import.meta.url).href,
    icon: "px-mail",
    present: present("px-mail"),
  },
  {
    path: "/Apps/Personal/Calendar.wap",
    url: new URL("../apps/calendar/calendar.wap", import.meta.url).href,
    icon: "px-calendar-2",
    present: present("px-calendar-2"),
  },
  {
    path: "/Apps/Personal/Cards.wap",
    url: new URL("../apps/cards/cards.wap", import.meta.url).href,
    icon: "px-contact",
    present: present("px-contact"),
  },
  {
    path: "/Apps/Accessories/Archiver.wap",
    url: new URL("../apps/archiver/archiver.wap", import.meta.url).href,
    icon: "px-archive",
    present: present("px-archive"),
  },
  {
    path: "/Apps/Accessories/Disk Usage.wap",
    url: new URL("../apps/usage/usage.wap", import.meta.url).href,
    icon: "px-chart",
    present: present("px-chart"),
  },
  {
    path: "/Apps/Personal/Tasks.wap",
    url: new URL("../apps/tasks/tasks.wap", import.meta.url).href,
    icon: "px-list-box",
    present: present("px-list-box"),
  },
  ...SAMPLES.filter((sample) => sample.category === "games").map((sample) => ({
    path: `/Apps/Games/${sample.title}.wap`,
    url: new URL(`../apps/wrench/samples/${sample.file}`, import.meta.url).href,
    icon: sample.icon.startsWith("px-") ? sample.icon : `px-${sample.icon}`,
    present: present(sample.icon.startsWith("px-") ? sample.icon : `px-${sample.icon}`),
    ...(sample.libraries
      ? {
          libraries: Object.fromEntries(
            Object.entries(sample.libraries).map(([name, file]) => [
              name,
              new URL(`../apps/wrench/samples/${file}`, import.meta.url).href,
            ]),
          ),
        }
      : {}),
  })),
];
