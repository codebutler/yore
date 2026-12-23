import { errorText } from "../../../std/errors.ts";
import { Box, Button, Text, type Widget } from "../../../gui/toolkit.ts";
import { Color } from "../../../std/color.ts";
import { shownName } from "../../../std/shown-name.ts";
import { openApp } from "../../../system/apps.ts";
import { parseSharePayload } from "./calendar-share.ts";
import { confirmDialog } from "../../../system/dialog.ts";
import { joinCalendarLink } from "./sharing.ts";

export function renderShareCard(raw: unknown): Widget {
  const env = raw as { body?: string; fromName?: string } | null;
  const payload = parseSharePayload(env?.body || "");
  if (!payload) return new Text("(Could not parse calendar share.)");
  const color = Color.parse(payload.color) ?? Color.share;
  const from = shownName(env?.fromName) || "Someone";
  const name = shownName(payload.name) || "Calendar";
  const status = new Text().size(12);
  const button = new Button("Add to Calendar").onClick(() => {
    button.enabled(false);
    void confirmDialog(
      `Add ${from}'s calendar “${name}”? Everyone with its share link can see and change its events. The link is the calendar's key.`,
      { title: "Add shared calendar", okLabel: "Add to Calendar" },
    )
      .then(async (agreed) => (agreed ? joinCalendarLink(payload.link) : null))
      .then(async (result) => {
        if (result === null) {
          button.enabled(true);
          return;
        }
        if (result === "already-elsewhere") {
          status.text("Already synced outside Calendar. Move its folder into Calendar to see it.");
          return;
        }
        await openApp("calendar");
        status.text(result === "added" ? "Calendar added." : "Calendar already joined.");
      })
      .catch((error: unknown) => {
        status.text(errorText(error));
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
      new Text(`${from} shared the calendar ${name}`).weight(700),
      new Text("Everyone with its link can see and change events.").size(12),
      button,
      status,
    ]);
}
