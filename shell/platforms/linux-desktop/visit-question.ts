// The question whether someone at another computer may see this desktop, or use
// it. They choose when it comes, so nothing meant for what lies under it may
// agree: it takes no keys by itself, Enter and Escape say no once it has them,
// and the buttons that agree wait until it could be read.
import { Box, Button, Text, Window } from "../../../sdk/gui/toolkit.ts";
import type { VisitAnswer } from "../../../sdk/platform/native/linux/visit-wire.ts";
import type { UiEnvironment } from "../../../sdk/platform/ui-environment.ts";

/** How long it shows before it can be agreed to. */
const READ_MS = 1000;

/** A question as the user reads it. */
export interface Shown {
  readonly title: string;
  readonly message: string;
}

/** The user's answer; closing it says no. Never settles once `signal` aborts. */
export function askAboutVisit(
  { title, message }: Shown,
  signal: AbortSignal,
  environment: UiEnvironment,
): Promise<VisitAnswer> {
  return new Promise((resolve, reject) => {
    const decide = (answer: VisitAnswer) => {
      if (!signal.aborted) resolve(answer);
      void win.close();
    };
    const button = (label: string, answer: VisitAnswer) =>
      new Button(label).dialog({ primary: answer === "deny" }).onClick(() => {
        decide(answer);
      });
    const deny = button("Deny", "deny").defaultButton(true);
    const agreeing = [button("Always Allow", "always"), button("Allow Once", "once")];
    const win = new Window({
      frame: {
        name: title,
        label: title,
        dialog: "alert",
        noMinimize: true,
        noMaximize: true,
        noCollapse: true,
        noResize: true,
        noTaskButton: true,
        noActivate: true,
        alwaysOnTop: true,
      },
    })
      .child(
        new Text(message)
          .preWrap()
          .maxW(452)
          .selectable()
          .padX(16)
          .padT(16)
          .padB(18)
          .size(17)
          .lineHeight(1.3),
      )
      .child(
        new Box()
          .flexRow()
          .gap(8)
          .padX(16)
          .padB(16)
          .children([button("Block", "block"), new Box().grow(), ...agreeing, deny]),
      )
      .initialFocus(deny)
      .startPosition("center")
      .onCloseRequest(() => {
        decide("deny");
      })
      .onKey((key) => {
        if (key.key !== "Escape") return;
        key.consume();
        decide("deny");
      });

    let reading: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      clearTimeout(reading);
      for (const each of agreeing) each.enabled(false);
      if (win.isSuspended()) return;
      reading = setTimeout(() => {
        for (const each of agreeing) each.enabled(true);
      }, READ_MS);
    };
    win.onSuspendedChange(look);
    look();
    win.own(() => {
      clearTimeout(reading);
      if (!signal.aborted) resolve("deny");
    });
    win.show(null, signal, undefined, undefined, environment).catch(reject);
  });
}
