// Joining a Wi-Fi network, with the question it may need: shared by the
// Network panel and the tray.
import { Box, Checkbox, dangerColor, Input, Text, type Window } from "../../gui/toolkit.ts";
import { joinWifi, WifiPasswordError, type WifiNetwork } from "../connections.ts";
import { customDialog } from "../dialog.ts";

async function askPassword(
  network: string,
  refused: string,
  options: { readonly parent?: Window; readonly signal?: AbortSignal },
): Promise<string | null> {
  const password = new Input().type("password").placeholder("Password").wFull();
  const show = new Checkbox("Show the password").onChange((on) => {
    password.type(on ? "text" : "password");
  });
  const body = new Box().flexCol().gap(8).w(280);
  body
    .child(new Text(`“${network}” needs a password.`))
    .child(password)
    .child(show);
  if (refused) body.child(new Text(refused).foreground(dangerColor()));
  const dialog = customDialog({
    ...options,
    title: "Join a Wi-Fi Network",
    body,
    okLabel: "Join",
    cancelLabel: "Cancel",
    initialFocus: password,
  });
  return (await dialog.result()) ? password.getValue() : null;
}

/** Joins `network`, asking for its password when it has one the computer
 *  does not know, and again while it is not right. Rejects with why it could
 *  not be joined otherwise. */
export async function joinWithPassword(
  network: WifiNetwork,
  options: { readonly parent?: Window; readonly signal?: AbortSignal } = {},
): Promise<void> {
  let refused = "";
  let known = network.known;
  for (;;) {
    let password: string | undefined;
    if (network.secure && !known) {
      const given = await askPassword(network.name, refused, options);
      if (given === null) return;
      password = given;
    }
    try {
      await joinWifi(network.name, { password });
      return;
    } catch (error) {
      if (!(error instanceof WifiPasswordError)) throw error;
      refused = error.message;
      // The one it knew may have changed.
      known = false;
    }
  }
}
