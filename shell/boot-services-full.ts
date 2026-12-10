import type { DesktopBootService, DesktopBootServices } from "./boot-services.ts";
import { initNetwork } from "./tray/yorenet.ts";
import { initInternetToast } from "./internet-toast.ts";
import { initAppleTalkTrigger } from "./appletalk-trigger.ts";
import { initSmbTrigger } from "./smb-trigger.ts";
import { installAwareness } from "./awareness.ts";
import { readLocalStorage } from "../sdk/platform/storage.ts";
import type * as VirtualNetwork from "../sdk/system/vnet.ts";
import { registerDesktopWorkerServiceHandlers } from "../sdk/system/apps/internal/worker/worker-service-handlers.ts";

function createWorkerDesktopServices(): DesktopBootService {
  return {
    afterShellMounted(own) {
      own(
        registerDesktopWorkerServiceHandlers({
          "packages.list": async () => {
            const { packages } = await import("../sdk/system/packages.ts");
            return packages();
          },
          "packages.install": async (id) => {
            const { install } = await import("../sdk/system/packages.ts");
            return install(id as string);
          },
          "packages.remove": async (id) => {
            const { remove } = await import("../sdk/system/packages.ts");
            return remove(id as string);
          },
          "packages.ensureDisc": async (id) => {
            const { ensureDisc } = await import("../sdk/system/packages.ts");
            return ensureDisc(id as string);
          },
          "packages.ensurePackage": async (id) => {
            const { ensurePackage } = await import("../sdk/system/packages.ts");
            return ensurePackage(id as string);
          },
          "packages.ensureApp": async (appId) => {
            const { ensureApp } = await import("../sdk/system/packages.ts");
            return ensureApp(appId as string);
          },
          "sync.shares": async () => {
            const { shares } = await import("../sdk/system/sync.ts");
            return shares();
          },
          "sync.createShare": async (name, opts) => {
            const { createShare } = await import("../sdk/system/sync.ts");
            return createShare(name as string, (opts as { localRoot?: string } | undefined) ?? {});
          },
          "sync.joinShare": async (inviteLink, opts) => {
            const { joinShare } = await import("../sdk/system/sync.ts");
            return joinShare(
              inviteLink as string,
              (opts as { localRoot?: string } | undefined) ?? {},
            );
          },
          "sync.invite": async (id) => {
            const { invite } = await import("../sdk/system/sync.ts");
            return invite(id as string);
          },
          "sync.leaveShare": async (id) => {
            const { leaveShare } = await import("../sdk/system/sync.ts");
            return leaveShare(id as string);
          },
          "sync.setSharePaused": async (id, paused) => {
            const { setSharePaused } = await import("../sdk/system/sync.ts");
            return setSharePaused(id as string, paused as boolean);
          },
        }),
      );
    },
  };
}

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

export const DESKTOP_BOOT_SERVICES: DesktopBootServices = [
  createNetworkBootService,
  createWorkerDesktopServices,
];
