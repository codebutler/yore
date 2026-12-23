// The desktop's Gecko services: the disc, the virtual network, prompts and the
// context menu a Gecko EngineSurface needs. The desktop's Gecko engine
// (shell/engines.ts) makes them for each surface it starts; no program supplies
// them. Only light modules load with the shell: the disc, the network stack
// and the prompt chrome are imported the first time a surface asks for them.

import { listProxyDnsZones } from "../../system/vnet/internal/proxy/registry.ts";
import { pushHandler } from "../../system/keyboard.ts";
import { createScopeIndexLookup } from "./scope-catalogue.ts";
import { isYoreSite } from "./url.ts";
import type { GeckoPromptReq } from "./chrome.ts";
import type { Window } from "../../gui/toolkit.ts";
import type {
  GeckoPromptReply,
  GeckoContextMenuActions,
  GeckoContextMenuRequest,
  GeckoSurfaceController,
} from "../../platform/vendors/gecko-contract.ts";

export function createGeckoController(owner: () => Window | null): GeckoSurfaceController {
  return {
    async resources() {
      const { ensureDisc } = await import("../../system/packages.ts");
      const { readBlob } = await import("../../system/files.ts");
      const root = await ensureDisc("gecko");
      const [wasm, data] = await Promise.all([
        readBlob(`${root}/gecko.wasm.zst`),
        readBlob(`${root}/gecko.data.zst`),
      ]);
      return { wasm, data };
    },
    async connect(host, port, scopeIndex) {
      const { hostAddress, hostConnect } = await import("../../system/vnet.ts");
      const gateway = isYoreSite(host, port, listProxyDnsZones()) ? hostAddress() : null;
      return gateway
        ? hostConnect(gateway, port, "browser")
        : hostConnect(host, port, "browser", scopeIndex);
    },
    async scopeCatalog() {
      const { getHostScopes } = await import("../../system/vnet.ts");
      return createScopeIndexLookup(getHostScopes);
    },
    zones: () => listProxyDnsZones(),
    async warmGateway() {
      try {
        const { ensureGuestServices } =
          await import("../../system/vnet/internal/guest-services.ts");
        await ensureGuestServices();
      } catch {
        // Best effort; the first Necko dial can still retry.
      }
      try {
        const { enable, hostResolve, isEnabled } = await import("../../system/vnet.ts");
        if (!isEnabled()) await enable({ persist: false });
        await hostResolve(`local.${listProxyDnsZones()[0] || "yore.internal"}`);
      } catch {
        // Best effort; the first Necko dial can still retry.
      }
    },
    onPicker: async (request, signal) =>
      (await import("./pickers.ts")).handlePicker(request, owner(), signal),
    onSave: async (request, signal) =>
      (await import("./saves.ts")).chooseSave(request, owner(), signal),
    onSaveError: async (message, signal) =>
      (await import("../../system/dialog.ts")).alertDialog(message, {
        title: "Save Failed",
        parent: owner(),
        signal,
      }),
    onPrompt: async (request, signal): Promise<GeckoPromptReply> =>
      (await import("./chrome.ts")).handlePrompt(request as GeckoPromptReq, owner(), signal),
    onContextMenu: (request: GeckoContextMenuRequest, actions: GeckoContextMenuActions) => {
      void import("./chrome.ts").then((chrome) => {
        chrome.showContextMenuAt(request.info, actions, request.point);
      });
    },
    keyboardHandler: (name, handler) => pushHandler(name, (event) => handler({ key: event.key })),
  };
}
