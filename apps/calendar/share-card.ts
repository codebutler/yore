import { Box, Button, Text, type Widget } from "../../sdk/gui/toolkit.ts";
import { Color } from "../../sdk/std/color.ts";
import { loadAppModule } from "../../sdk/system/apps.ts";
import { parseSharePayload } from "./calendar-share.ts";
import { joinCalendarLink } from "./sharing.ts";

export function renderShareCard(raw: unknown): Widget {
  const env = raw as { body?: string; fromName?: string } | null;
  const payload = parseSharePayload(env?.body || "");
  if (!payload) return new Text("(Could not parse calendar share.)");
  const color = Color.parse(payload.color) ?? Color.share;
  const status = new Text().size(12);
  const button = new Button("Add to Calendar").onClick(() => {
    button.enabled(false);
    void joinCalendarLink(payload.link, env?.fromName || "Someone")
      .then(async (result) => {
        if (result === "cancelled") {
          button.enabled(true);
          return;
        }
        if (result === "already-elsewhere") {
          status.text("Already synced outside Calendar. Move its folder into Calendar to see it.");
          return;
        }
        const app = await loadAppModule("calendar");
        await app?.show?.();
        status.text(result === "added" ? "Calendar added." : "Calendar already joined.");
      })
      .catch((error: unknown) => {
        status.text(String(error));
        button.enabled(true);
      });
  });
  return new Box()
    .borderLeft(color, 3)
    .background(color.withOpacity(0.07))
    .p(10)
    .flexCol()
    .gap(6)
    .children([
      new Text(`${env?.fromName || "Someone"} shared the calendar ${payload.name}`).weight(700),
      new Text("Everyone with its link can see and change events.").size(12),
      button,
      status,
    ]);
}
