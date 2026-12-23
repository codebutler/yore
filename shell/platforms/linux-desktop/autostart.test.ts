import { expect, test } from "bun:test";
import { parseDesktopEntry } from "../../../sdk/platform/native/linux/desktop-entry.ts";
import { autostarted, startAutostart } from "./autostart.ts";

const entry = (id: string, ...lines: string[]) => {
  const found = parseDesktopEntry(
    id,
    ["[Desktop Entry]", "Type=Application", `Name=${id}`, `Exec=${id}`, ...lines].join("\n"),
  );
  if (!found) throw new Error(id);
  return found;
};

test("only what is meant for this desktop starts with it", () => {
  const all = [
    entry("plain", "NoDisplay=true"),
    entry("gnome", "OnlyShowIn=GNOME;"),
    entry("not-here", "NotShowIn=Yore;"),
    entry("off", "X-GNOME-Autostart-enabled=false"),
    entry("gone", "TryExec=/no/such"),
    entry("there", "TryExec=there"),
  ];
  expect(autostarted(all, (name) => name === "there").map(({ id }) => id)).toEqual([
    "plain",
    "there",
  ]);
});

test("folders that are not there start nothing", async () => {
  await startAutostart({ run: () => Promise.reject(new Error("no")) }, ["/no/such"], () => {});
});
