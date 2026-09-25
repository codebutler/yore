// Surf's Gecko policy bundle. This module supplies the platform capability
// with VFS/package/network/dialog services without exposing native surfaces to
// the application view or the renderer.

import { ensureDisc } from "../../sdk/system/packages.ts";
import { readBlob, readURL } from "../../sdk/system/files.ts";
import { enable, hostResolve, isEnabled } from "../../sdk/system/vnet.ts";
import { hostConnect } from "../socket.ts";
import { listProxyDnsZones } from "../../sdk/system/vnet/internal/proxy/index.ts";
import { ensureGuestServices } from "../../sdk/system/vnet/internal/guest-services.ts";
import { pushHandler } from "../../sdk/system/keyboard.ts";
import { handlePrompt, showContextMenuAt, type GeckoPromptReq } from "./chrome.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import type {
  GeckoPromptReply,
  GeckoContextMenuActions,
  GeckoContextMenuRequest,
  GeckoSurfaceController,
} from "../../sdk/platform/renderer/engine-surface-contract.ts";

export function createGeckoController(parent: Window | null): GeckoSurfaceController {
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
    onPrompt: (request): Promise<GeckoPromptReply> =>
      handlePrompt(request as GeckoPromptReq, parent),
    onContextMenu: (request: GeckoContextMenuRequest, actions: GeckoContextMenuActions) =>
      showContextMenuAt(request.info, actions, request.point),
    keyboardHandler: (name, handler) => pushHandler(name, (event) => handler({ key: event.key })),
  };
}
