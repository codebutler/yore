import { openApp, type AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import {
  RemoteDesktopDirectory,
  type RemoteDesktopConnection,
  type RemoteHost,
} from "../../sdk/net/remote-desktop.ts";
import { buildRemoteDesktopView, type RemoteDesktopView } from "./view.ts";
import { decodeNpubOrHex } from "../../sdk/system/nostr.ts";
import { isPageHidden, onPageHide, onVisibilityChange } from "../../sdk/system/host-lifecycle.ts";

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

interface Session {
  readonly id: string;
  readonly pubkey: string;
  readonly invite?: string;
  host: RemoteHost | null;
  connection: RemoteDesktopConnection | null;
  pendingRequest: AbortController | null;
  hasFrame: boolean;
  connecting: boolean;
  closed: boolean;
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
      const sessions = new Map<string, Session>();
      const viewerSuspended = () => window.isSuspended() || isPageHidden();
      const releaseAllControl = () => {
        if (closing) return;
        for (const session of sessions.values()) session.connection?.releaseControl();
      };
      const stopVisibility = onVisibilityChange((hidden) => {
        if (hidden) releaseAllControl();
      });
      const stopPageHide = onPageHide(releaseAllControl);

      function closeSession(id: string, reason = "Disconnected"): void {
        const session = sessions.get(id);
        if (!session) return;
        sessions.delete(id);
        session.closed = true;
        session.pendingRequest?.abort();
        session.pendingRequest = null;
        session.connection?.close();
        session.connection = null;
        view.closeTab(id, reason);
      }

      function connectSession(session: Session, host: RemoteHost): void {
        if (!directory || session.closed || session.connecting || session.connection) return;
        session.host = host;
        session.connecting = true;
        const request = new AbortController();
        session.pendingRequest = request;
        view.titleTab(session.id, host.name);
        view.setTabStatus(session.id, `Asking ${host.name} to share…`);
        void directory
          .connect(
            host,
            (frame) => {
              if (!session.closed) {
                session.hasFrame = true;
                view.showFrame(session.id, frame);
              }
            },
            (reason) => {
              if (!session.closed) closeSession(session.id, reason);
            },
            (control) => {
              if (session.closed) return;
              if (control && viewerSuspended()) {
                session.connection?.releaseControl();
                return;
              }
              view.setControl(session.id, control);
            },
            session.invite,
            request.signal,
          )
          .then((connection) => {
            if (session.closed || closing) connection.close();
            else {
              session.connection = connection;
              if (viewerSuspended()) connection.releaseControl();
              if (!session.hasFrame)
                view.setTabStatus(session.id, `Waiting for ${host.name}'s desktop frame…`);
            }
          })
          .catch((error: unknown) => {
            if (!session.closed && !closing)
              closeSession(session.id, error instanceof Error ? error.message : String(error));
          })
          .finally(() => {
            if (session.pendingRequest === request) session.pendingRequest = null;
            session.connecting = false;
          });
      }

      function findPending(hosts: readonly RemoteHost[]): void {
        for (const session of sessions.values()) {
          if (session.closed || session.host) continue;
          const host = hosts.find((candidate) => candidate.pubkey === session.pubkey);
          if (host) connectSession(session, host);
        }
      }

      function openSession(pubkey: string, invite?: string, host?: RemoteHost): void {
        const existing = [...sessions.values()].find((session) => session.pubkey === pubkey);
        if (existing) {
          view.focusTab(existing.id);
          return;
        }
        const id = crypto.randomUUID();
        const session: Session = {
          id,
          pubkey,
          ...(invite ? { invite } : {}),
          host: null,
          connection: null,
          pendingRequest: null,
          hasFrame: false,
          connecting: false,
          closed: false,
        };
        sessions.set(id, session);
        view.openTab(id, host?.name ?? `Key ${pubkey.slice(0, 8)}…`, {
          disconnect: () => closeSession(id),
          requestControl: () => {
            if (viewerSuspended()) return;
            if (session.connection?.requestControl())
              view.setTabStatus(id, "Waiting for host to approve control…");
          },
          releaseControl: () => session.connection?.releaseControl(),
          pointer: (sample) => session.connection?.pointer(sample),
          wheel: (sample) => session.connection?.wheel(sample),
          key: (sample) => session.connection?.key(sample),
          text: (value) => session.connection?.text(value),
          preedit: (text, start, length) => session.connection?.preedit(text, start, length),
          cancelComposition: () => session.connection?.cancelComposition(),
        });
        const available = host ?? directory?.hosts.find((candidate) => candidate.pubkey === pubkey);
        if (available) connectSession(session, available);
        else view.setTabStatus(id, "Waiting for this desktop to advertise on YoreNet…");
      }

      const view = buildRemoteDesktopView(window, {
        connect(host) {
          openSession(host.pubkey, undefined, host);
        },
        connectAddress(value) {
          const address = parseAddress(value);
          if (!address) {
            view.setStatus("Enter a valid npub, 64-digit host key, or Remote Desktop invite link.");
            return false;
          }
          openSession(address.key, address.invite);
          return true;
        },
        closeTab: closeSession,
      });
      window.onSuspendedChange((suspended) => {
        if (suspended) releaseAllControl();
      });

      const resolveInvite = () => {
        if (!invitedPubkey) return;
        const key = invitedPubkey;
        const token = invitedToken;
        invitedPubkey = null;
        invitedToken = null;
        openSession(key, token ?? undefined);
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
            view.setStatus("Choose a Yore desktop or enter its key.");
            stopHosts = opened.directory.onHosts((hosts) => {
              view.setHosts(hosts);
              findPending(hosts);
              resolveInvite();
            });
          } catch (error) {
            view.setStatus(String(error));
          }
        },
        stop() {
          closing = true;
          stopVisibility();
          stopPageHide();
          if (acceptInvite === resolveInvite) {
            acceptInvite = null;
            invitedPubkey = null;
            invitedToken = null;
          }
          for (const session of sessions.values()) closeSession(session.id);
          stopHosts?.();
          stopHosts = null;
          releaseDirectory?.();
          releaseDirectory = null;
          directory = null;
          view.dispose();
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
