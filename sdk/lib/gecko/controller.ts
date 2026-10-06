// Surf's Gecko policy bundle. This module supplies the platform capability
// with VFS/package/network/dialog services without exposing native surfaces to
// the application view or the renderer.

import { handlePicker } from "./pickers.ts";
import { ensureDisc } from "../../system/packages.ts";
import { readBlob, readURL } from "../../system/files.ts";
import { enable, hostResolve, isEnabled } from "../../system/vnet.ts";
import { hostConnect } from "../../net/socket.ts";
import { listProxyDnsZones } from "../../system/vnet/internal/proxy/index.ts";
import { ensureGuestServices } from "../../system/vnet/internal/guest-services.ts";
import { pushHandler } from "../../system/keyboard.ts";
import { handlePrompt, showContextMenuAt, type GeckoPromptReq } from "./chrome.ts";
import type { Window } from "../../gui/toolkit.ts";
import type {
  GeckoPromptReply,
  GeckoContextMenuActions,
  GeckoContextMenuRequest,
  GeckoSurfaceController,
} from "../../platform/renderer/engine-surface-contract.ts";

/** `parent` is asked each time a picker or prompt opens: a page can move to
 *  another window (Surf's tabs), and its dialogs belong to the one it is in. */
export function createGeckoController(parent: () => Window | null): GeckoSurfaceController {
  return {
    async resources() {
      const mount = await ensureDisc("gecko");
      const disc = JSON.parse(await (await readBlob(`${mount}/disc.json`)).text()) as {
        wasm: string;
        compressed: boolean;
      };
      return {
        bundleUrl: await readURL(`${mount}/gecko.js`),
        wasmUrl: await readURL(`${mount}/${disc.wasm}`),
        compressed: disc.compressed,
      };
    },
    connect: (host, port) => hostConnect(host, port),
    zones: () => listProxyDnsZones(),
    async warmGateway() {
      try {
        await ensureGuestServices();
      } catch {
        // Best effort; the first Necko dial can still retry.
      }
      try {
        if (!isEnabled()) await enable({ persist: false });
        await hostResolve(`local.${listProxyDnsZones()[0] || "yore.internal"}`);
      } catch {
        // Best effort; the first Necko dial can still retry.
      }
    },
    onPicker: (request, signal) => handlePicker(request, parent(), signal),
    onPrompt: (request): Promise<GeckoPromptReply> =>
      handlePrompt(request as GeckoPromptReq, parent()),
    onContextMenu: (request: GeckoContextMenuRequest, actions: GeckoContextMenuActions) =>
      showContextMenuAt(request.info, actions, request.point),
    keyboardHandler: (name, handler) => pushHandler(name, (event) => handler({ key: event.key })),
  };
}
