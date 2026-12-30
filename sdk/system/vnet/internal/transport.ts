// Remote Virtual Network transport installed inside an isolated app worker
// realm (#2703). Mirrors VnetConfig + status snapshots for synchronous reads
// and forwards enable/disable/setConfig/applyWanPrefs RPCs to main.

import type { VnetConfig } from "./config.ts";
import type { TailscaleConnectOptions } from "./tailscale/tun.ts";
import type { WanPrefs } from "../wan/config.ts";

export interface VnetWorkerTransport {
  getConfig(): VnetConfig;
  isEnabled(): boolean;
  getStatus(): unknown;
  setConfig(next: VnetConfig): Promise<void>;
  enable(opts?: { persist?: boolean }): Promise<void>;
  disable(opts?: { persist?: boolean }): Promise<void>;
  applyWanPrefs(prefs: WanPrefs): Promise<string | null>;
  connectTailscale(opts?: TailscaleConnectOptions): Promise<string | null>;
  loginTailscaleWithAuthKey(authKey: string): Promise<string | null>;
  disconnectTailscale(): Promise<void>;
  logoutTailscale(): Promise<void>;
}

let transport: VnetWorkerTransport | null = null;

export function setVnetWorkerTransport(next: VnetWorkerTransport): () => void {
  transport = next;
  return () => {
    if (transport === next) transport = null;
  };
}

export function vnetWorkerTransport(): VnetWorkerTransport | null {
  return transport;
}
