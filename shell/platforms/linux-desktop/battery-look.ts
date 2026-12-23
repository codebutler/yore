// A battery as the tray and the Power settings show it.
import type { Battery } from "../../../sdk/platform/battery.ts";

export function batteryLook(battery: Battery): { icon: string; label: string } {
  const { level, charging, minutes } = battery;
  const time =
    minutes === null
      ? ""
      : `, ${String(Math.floor(minutes / 60))}:${String(minutes % 60).padStart(2, "0")} ${charging ? "until full" : "left"}`;
  return {
    icon:
      level > 70
        ? "px-battery-full"
        : level > 30
          ? "px-battery-medium"
          : level > 10
            ? "px-battery-low"
            : "px-battery",
    label: `Battery ${String(level)}%${charging ? ", plugged in" : ""}${time}`,
  };
}
