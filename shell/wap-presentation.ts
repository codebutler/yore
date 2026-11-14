import { itemAt } from "../sdk/std/array.ts";
import type { ProjectDoc } from "../sdk/wren/runtime/project-model.ts";

/** File presentation derived from the package's own manifest. */
export function wapPresentation(project: ProjectDoc, fallbackIcon?: string) {
  const target =
    project.project.app.entries.find((item) => item.category === "game" && item.kind === "app") ??
    project.project.app.entries.find((item) => item.id === project.project.defaultTarget) ??
    itemAt(project.project.app.entries, 0);
  if (!target) throw new Error("No app entries declared.");
  const icon = project.project.icon;
  return {
    appId: target.id,
    launchable: true,
    label: project.project.name,
    icon: {
      base: icon ? (icon.startsWith("px-") ? icon : `px-${icon}`) : (fallbackIcon ?? "px-wrench"),
    },
    appError: null,
  };
}
