import type { DesktopBootService, DesktopBootServices } from "./boot-services.ts";
import { initNetwork } from "./tray/yorenet.ts";
import { initInternetToast } from "./internet-toast.ts";
import { initAppleTalkTrigger } from "./appletalk-trigger.ts";
import { initSmbTrigger } from "./smb-trigger.ts";
import { installAwareness } from "./awareness.ts";
import { readLocalStorage } from "../sdk/platform/storage.ts";
import type * as VirtualNetwork from "../sdk/system/vnet.ts";

function createNetworkBootService(): DesktopBootService {
  let active = true;
  let virtualNetwork: typeof VirtualNetwork | null = null;
  let networkRestore: Promise<void> = Promise.resolve();
  return {
    afterShellMounted(own) {
      // The tray container exists now. Subscribe to uplink changes even when
      // TCP/IP starts disabled, so enabling it later still narrates the dial.
      own(initNetwork());
      own(initInternetToast());
      own(initAppleTalkTrigger());
      own(initSmbTrigger());
      if (readLocalStorage("yore.vnet.enabled") !== "0") {
        networkRestore = import("../sdk/system/vnet.ts")
          .then((vnet) => {
            virtualNetwork = vnet;
            if (active) return vnet.restore();
            return undefined;
          })
          .catch((error: unknown) => {
            console.error("[desktop] virtual network restore failed:", error);
          });
      }
    },
    beforeStartupItems(own) {
      own(installAwareness());
    },
    beginShutdown() {
      active = false;
      // Cancel publication synchronously when loaded. TCP/IP might have been
      // enabled in Settings after boot, so also stop it when restore never ran.
      const shutdown = virtualNetwork
        ? virtualNetwork.disable({ persist: false })
        : import("../sdk/system/vnet.ts").then((vnet) => vnet.disable({ persist: false }));
      return Promise.allSettled([networkRestore, shutdown]).then((results) => {
        for (const result of results) if (result.status === "rejected") throw result.reason;
      });
    },
  };
}

export const DESKTOP_BOOT_SERVICES: DesktopBootServices = [createNetworkBootService];
