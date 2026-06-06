// Tray-capability privilege probe (#33). Confirms the per-app pc-os/tray facade
// (createAppTray) enforces the privilege model: every id is namespaced so an app
// touches only its OWN icons (a remove of chrome's "volume" is a no-op), trayIcons()
// returns only this app's (the namespace stripped), and there is NO setTrayHost
// (the host stays unforgeable). Launched by id (no manifest); the e2e reads the
// rendered [data-trayprobe] report + the taskbar's [data-tray-icon] entries.
//
// oxlint-disable typescript/consistent-type-assertions -- the probe intentionally
// inspects the cap surface for a host-only escape; the type omits setTrayHost.
import { Window, Box, Text } from "pc-ui";
import * as tray from "pc-os/tray";

export function App() {
  const surface = tray as unknown as Record<string, unknown>;
  const hasSetHost = typeof surface["setTrayHost"] === "function";
  // Add this app's own icon (→ "tray-probe:badge" host-side).
  tray.addTrayIcon({ id: "badge", icon: "px-calendar-2", tooltip: "Tray probe" });
  // Attempt to remove a CHROME icon by its real id — namespacing must rewrite it
  // to "tray-probe:volume", leaving the real "volume" untouched.
  tray.removeTrayIcon("volume");
  const own = tray.trayIcons();
  const report = JSON.stringify({
    hasSetHost,
    ownIds: own.map((i) => i.id),
    sawVolume: own.some((i) => i.id === "volume"),
  });
  return (
    <Window title="Tray Probe" width={320} height={120} singleton>
      <Box style={{ padding: "8px", fontSize: "12px" }} data-trayprobe={report}><Text>{report}</Text></Box>
    </Window>
  );
}
