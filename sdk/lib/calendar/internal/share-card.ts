import { errorText } from "../../../std/errors.ts";
import { Box, Button, Text, type Widget } from "../../../gui/toolkit.ts";
import { Color } from "../../../std/color.ts";
import { shownName } from "../../../std/shown-name.ts";
import { openApp } from "../../../system/apps.ts";
import { parseSharePayload } from "./calendar-share.ts";
import { confirmDialog } from "../../../system/dialog.ts";
import { joinCalendarLink, joinedText } from "./sharing.ts";

export function renderShareCard(raw: unknown): Widget {
  const env = raw as { body?: string; fromName?: string } | null;
  const payload = parseSharePayload(env?.body || "");
  if (!payload) return new Text("This calendar can’t be read.");
  const color = Color.parse(payload.color) ?? Color.share;
  const from = shownName(env?.fromName) || "Someone";
  const name = shownName(payload.name) || "Calendar";
  const status = new Text().size(12);
  const button = new Button("Add to Calendar").onClick(() => {
    button.enabled(false);
    void confirmDialog(
      `Add “${name}” from ${from}? Everyone with its link can see and change its events.`,
      { title: "Add Shared Calendar", okLabel: "Add" },
    )
      .then(async (agreed) => (agreed ? joinCalendarLink(payload.link) : null))
      .then(async (result) => {
        if (result === null) {
          button.enabled(true);
          return;
        }
        if (result !== "already-elsewhere") await openApp("calendar");
        status.text(joinedText(result));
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
    .children([new Text(`${from} shared the calendar ${name}`).weight(700), button, status]);
}
