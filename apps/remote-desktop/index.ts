import { openApp, type AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { RemoteDesktopDirectory } from "../../sdk/net/remote-desktop.ts";
import { buildRemoteDesktopView, type RemoteDesktopView } from "./view.ts";
import { decodeNpubOrHex } from "../../sdk/system/nostr.ts";

let invitedPubkey: string | null = null;
let invitedToken: string | null = null;
let acceptInvite: (() => void) | null = null;
let sharedDirectory: {
  pending: Promise<RemoteDesktopDirectory>;
  directory: RemoteDesktopDirectory | null;
  owners: number;
} | null = null;

async function acquireDirectory(): Promise<{
  directory: RemoteDesktopDirectory;
  release(): void;
}> {
  const owner = (sharedDirectory ??= {
    pending: RemoteDesktopDirectory.open(),
    directory: null,
    owners: 0,
  });
  owner.owners++;
  let directory: RemoteDesktopDirectory;
  try {
    directory = await owner.pending;
    owner.directory = directory;
  } catch (error) {
    if (--owner.owners === 0 && sharedDirectory === owner) sharedDirectory = null;
    throw error;
  }
  let released = false;
  return {
    directory,
    release() {
      if (released) return;
      released = true;
      if (--owner.owners === 0) {
        if (sharedDirectory === owner) sharedDirectory = null;
        owner.directory?.close();
      }
    },
  };
}

/** A link selects a verified host key; the host still has to approve viewing. */
export async function openUrl(value: URL | string): Promise<void> {
  const url = typeof value === "string" ? new URL(value) : value;
  const key = url.searchParams.get("key");
  if (!key || !/^[0-9a-f]{64}$/.test(key))
    throw new Error("Remote Desktop invite needs a host public key");
  const token = url.searchParams.get("invite");
  if (token && !/^[0-9a-f]{32}$/.test(token))
    throw new Error("Remote Desktop invite token is invalid");
  invitedPubkey = key;
  invitedToken = token;
  await openApp("remote-desktop");
  acceptInvite?.();
}

function parseAddress(value: string): { key: string; invite?: string } | null {
  const input = value.trim();
  if (!input) return null;
  if (/^remote-desktop:join\?/i.test(input)) {
    try {
      const url = new URL(input);
      const key = decodeNpubOrHex(url.searchParams.get("key") ?? "");
      const invite = url.searchParams.get("invite");
      if (!key || (invite && !/^[0-9a-f]{32}$/.test(invite))) return null;
      return { key, ...(invite ? { invite } : {}) };
    } catch {
      return null;
    }
  }
  const key = decodeNpubOrHex(input);
  return key ? { key } : null;
}

interface Instance extends RemoteDesktopView {
  start(): Promise<void>;
  stop(): void;
}

export function create(context: AppFactoryContext) {
  return toolkitApp<Instance>(
    context,
    {
      app: "remote-desktop",
      title: "Remote Desktop",
      label: "Remote Desktop",
      singleton: false,
      minimized: true,
      width: 860,
      height: 430,
      minWidth: 460,
      minHeight: 300,
    },
    (window) => {
      let directory: RemoteDesktopDirectory | null = null;
      let releaseDirectory: (() => void) | null = null;
      let stopHosts: (() => void) | null = null;
      let closing = false;
      const view = buildRemoteDesktopView(window, {
        connectAddress(value) {
          const address = parseAddress(value);
          if (!address) {
            view.setStatus("Enter a valid npub, 64-digit host key, or Remote Desktop invite link.");
            return false;
          }
          view.openTab(address.key, address.invite);
          return true;
        },
      });
      const resolveInvite = () => {
        if (!invitedPubkey) return;
        const key = invitedPubkey;
        const token = invitedToken;
        invitedPubkey = null;
        invitedToken = null;
        view.openTab(key, token ?? undefined);
      };
      return {
        ...view,
        async start() {
          if (directory || closing) return;
          view.setStatus("Connecting to YoreNet…");
          try {
            const opened = await acquireDirectory();
            if (closing) return opened.release();
            directory = opened.directory;
            releaseDirectory = opened.release;
            acceptInvite = resolveInvite;
            view.setDirectory(opened.directory);
            view.setStatus("Choose a Yore desktop or enter its key.");
            stopHosts = opened.directory.onHosts((hosts) => {
              view.setHosts(hosts);
              resolveInvite();
            });
          } catch (error) {
            view.setStatus(String(error));
          }
        },
        stop() {
          closing = true;
          if (acceptInvite === resolveInvite) {
            acceptInvite = null;
            invitedPubkey = null;
            invitedToken = null;
          }
          stopHosts?.();
          stopHosts = null;
          view.dispose();
          releaseDirectory?.();
          releaseDirectory = null;
          directory = null;
        },
      };
    },
    {
      onShow: (view) => view.start(),
      onClose: (view) => view.stop(),
      onQuit: (view) => view.stop(),
    },
  );
}
