// The desktop's Gecko services: the disc, the virtual network, prompts and the
// context menu a Gecko EngineSurface needs. The shell installs them for every
// surface at boot (sdk/gui/internal/engine-services.ts); no program supplies
// them. Only light modules load with the shell: the disc, the network stack
// and the prompt chrome are imported the first time a surface asks for them.

import { listProxyDnsZones } from "../../system/vnet/internal/proxy/registry.ts";
import { pushHandler } from "../../system/keyboard.ts";
import { createScopeIndexLookup } from "./scope-catalogue.ts";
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
      const [{ ensureDisc }, { readBlob, readURL }] = await Promise.all([
        import("../../system/packages.ts"),
        import("../../system/files.ts"),
      ]);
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
    connect: async (host, port, scopeIndex) =>
      (await import("../../system/vnet.ts")).hostConnect(host, port, scopeIndex),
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
      void import("./chrome.ts").then((chrome) =>
        chrome.showContextMenuAt(request.info, actions, request.point),
      );
    },
    keyboardHandler: (name, handler) => pushHandler(name, (event) => handler({ key: event.key })),
  };
}
