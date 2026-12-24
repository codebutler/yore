// The question polkit asks through the desktop: a program wants an
// administrator's permission, and the user's password gives it.
import { Box, Checkbox, dangerColor, Input, Text } from "../../../sdk/gui/toolkit.ts";
import { keepOutOfDumps } from "../../../sdk/platform/native/linux/core-dumps.ts";
import type {
  PermissionPrompt,
  PermissionRequest,
} from "../../../sdk/platform/native/linux/polkit.ts";
import { customDialog } from "../../../sdk/system/dialog.ts";
import { moreText } from "../../../sdk/system/dialog/internal/more.ts";

export function permissionPrompt(request: PermissionRequest): PermissionPrompt & {
  /** Says no, as Cancel does. */
  cancel(): void;
} {
  const ended = new AbortController();
  let cancelled = false;
  let dismiss = () => {};
  return {
    async ask(question, secret, refused) {
      if (cancelled) return null;
      const answer = new Input().type(secret ? "password" : "text").wFull();
      const body = new Box().flexCol().gap(8).w(340);
      body.child(new Text(request.message));
      // "Password:" is every question but a rare one's.
      const asked = /^password:?$/i.test(question) ? `${request.user}’s password` : question;
      body.child(new Text(asked).style("caption"));
      body.child(answer);
      if (secret)
        body.child(
          new Checkbox("Show the password").onChange((on) => {
            answer.type(on ? "text" : "password");
          }),
        );
      if (refused) body.child(new Text(refused).foreground(dangerColor()));
      body.child(moreText(request.action));
      const dialog = customDialog({
        title: "Permission Needed",
        body,
        okLabel: "Allow",
        cancelLabel: "Cancel",
        initialFocus: answer,
        signal: ended.signal,
      });
      dismiss = () => {
        dialog.dismiss();
      };
      const release = keepOutOfDumps(ended.signal);
      return (await dialog.result().finally(release)) ? answer.getValue() : null;
    },
    cancel() {
      cancelled = true;
      dismiss();
    },
    close() {
      ended.abort();
    },
  };
}
