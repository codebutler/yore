// The sign-in sheet a neighbor host (or one of its volumes) asks for. One
// system dialog, hung as a sheet on the window that started the connect
// (Filer's, the file picker's) or desktop-modal when none did. The Neighbors
// service asks through the prompt the shell binds (shell/neighbors/ui.ts);
// the service itself stays headless and never sees this module.
//
// Shown: the host's glyph and name, "Connect as: Guest / Registered User"
// only for the ways the host offers, a name and a masked password, the
// source's notice ("sends passwords unencrypted"), and why the last try was
// refused, with the fields kept. A volume's own password is the reduced form:
// the password field alone.
//
// What is typed is handed back and dropped: nothing here keeps or logs it.

import { shownName } from "../../sdk/std/shown-name.ts";
import { customDialog, type DialogParent } from "../../sdk/system/dialog.ts";
import type { NeighborCredentials, NeighborSignInRequest } from "../../sdk/system/neighbors.ts";
import {
  Box,
  Icon,
  Input,
  Notice,
  Radio,
  Text,
  dangerColor,
  foregroundColor,
  signal,
  computed,
} from "../../sdk/gui/toolkit.ts";

let sheetGroups = 0;

/** Asks for a way into a host (or a volume's password). Resolves to the
 *  credentials to try, or null when cancelled. */
export async function openNeighborSignIn(
  request: NeighborSignInRequest,
  parent: DialogParent | null,
): Promise<NeighborCredentials | null> {
  const { host, volume } = request;
  const where = shownName(host.name) || "this computer";
  const forVolume = volume !== null;
  const offersGuest = !forVolume && request.methods.includes("guest");
  const offersUser = forVolume || request.methods.includes("password");
  // Registered unless guest is all there is; a refusal of a name keeps it.
  const asGuest = signal(offersGuest && !offersUser);
  const editable = computed(() => !asGuest.get());

  const body = new Box().flexCol().gap(10).w(340);
  body.child(
    new Box()
      .flexRow()
      .gap(10)
      .child(new Icon(host.icon, { box: 32, icon: 32, accent: 1 }).flexNone())
      .child(
        new Text(
          forVolume
            ? `Enter the password for “${shownName(volume)}” on ${where}.`
            : `Connect to ${where}.`,
        ),
      ),
  );

  if (offersGuest && offersUser) {
    const group = `neighbors-sign-in-${String(++sheetGroups)}`;
    const guest = new Radio(asGuest.get()).group(group).text("Guest");
    const registered = new Radio(!asGuest.get()).group(group).text("Registered User");
    guest.onChange((on) => {
      if (!on) return;
      registered.checked(false);
      asGuest.set(true);
    });
    registered.onChange((on) => {
      if (!on) return;
      guest.checked(false);
      asGuest.set(false);
    });
    body.child(
      new Box()
        .flexRow()
        .gap(12)
        .child(new Text("Connect as:").foreground(foregroundColor(0.7)))
        .child(guest)
        .child(registered),
    );
  }

  const name = new Input().placeholder("Name").value(request.user ?? "");
  const password = new Input().type("password").placeholder("Password");
  if (offersUser) {
    const fields = new Box().flexCol().gap(6);
    if (!forVolume) {
      fields.child(new Text("Name").style("caption")).child(name.bindEnabled(editable));
    }
    fields.child(new Text("Password").style("caption")).child(password.bindEnabled(editable));
    body.child(fields);
  }

  if (request.notice) {
    body.child(new Notice().padX(8).padY(6).child(new Text(request.notice).style("inline")));
  }
  if (request.refused) {
    body.child(new Text(request.refused).foreground(dangerColor()));
  }

  const focusName = offersUser && !forVolume && !request.user;
  const dialog = customDialog({
    parent,
    title: forVolume ? "Volume Password" : `Connect to ${where}`,
    body,
    okLabel: forVolume ? "Mount" : "Connect",
    cancelLabel: "Cancel",
    ...(offersUser ? { initialFocus: focusName ? name : password } : {}),
  });
  if (!(await dialog.result())) return null;
  if (asGuest.get()) return { method: "guest" };
  return forVolume
    ? { method: "password", password: password.getValue() }
    : { method: "password", user: name.getValue().trim(), password: password.getValue() };
}
