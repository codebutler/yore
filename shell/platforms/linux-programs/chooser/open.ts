// Opens what another computer offers, each in the program it belongs to.
import { errorText } from "../../../../sdk/std/errors.ts";
import type { Window } from "../../../../sdk/gui/toolkit.ts";
import { alertDialog } from "../../../../sdk/system/dialog.ts";
import { list } from "../../../../sdk/system/files.ts";
import type { NearbyOffer } from "../../../../sdk/system/nearby.ts";
import { Filer, Terminal } from "../../../../sdk/system/scripting/clients.ts";
import { dispatchUrl } from "../../../../sdk/system/urls.ts";
import { openFileServer } from "../../../file-manager/file-server.ts";

async function open(offer: NearbyOffer, where: string, parent: Window): Promise<void> {
  if (offer === "shell") await Terminal.openWith({ shell: "remote", peer: where });
  else if (offer !== "files") await dispatchUrl(where);
  else {
    const isNeighbor = where.startsWith("/");
    // A server's folder is asked for first, and is then one of this computer.
    const path = isNeighbor ? where : await openFileServer(where, parent);
    if (path === null) return;
    // It may share some at any time, so it can be asked for them.
    if (isNeighbor && !(await list(path)).length)
      await alertDialog("This computer shares no folders now.", { title: "Chooser", parent });
    else await Filer.openFolder({ path });
  }
}

/** `where` is what `NearbyThing.offers` says. What goes wrong is told. */
export function openOffer(offer: NearbyOffer, where: string, parent: Window): void {
  open(offer, where, parent).catch((error: unknown) =>
    alertDialog(errorText(error), { title: "Chooser", parent }),
  );
}
