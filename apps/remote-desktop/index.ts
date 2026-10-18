import { openApp, type AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import {
  RemoteDesktopDirectory,
  type RemoteDesktopConnection,
  type RemoteHost,
} from "../../sdk/net/remote-desktop.ts";
import { buildRemoteDesktopView, type RemoteDesktopView } from "./view.ts";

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
      let connection: RemoteDesktopConnection | null = null;
      let closing = false;
      let connecting = false;
      let attempt = 0;
      let pendingRequest: AbortController | null = null;
      const actions: Parameters<typeof buildRemoteDesktopView>[1] = {
        connect(host: RemoteHost, invite?: string) {
          if (!directory || connecting || closing) return;
          const currentAttempt = ++attempt;
          pendingRequest?.abort();
          const request = new AbortController();
          pendingRequest = request;
          connection?.close();
          connection = null;
          view.setControl(false);
          view.clearFrame();
          connecting = true;
          view.setStatus(`Asking ${host.name} to share…`);
          void directory
            .connect(
              host,
              (frame) => view.showFrame(frame),
              (reason) => {
                if (currentAttempt !== attempt || closing) return;
                connection = null;
                view.setControl(false);
                view.clearFrame();
                view.setStatus(reason);
              },
              (control) => view.setControl(control),
              invite,
              request.signal,
            )
            .then((next) => {
              if (closing || currentAttempt !== attempt) next.close();
              else {
                connection = next;
                view.setStatus(`Waiting for ${host.name}'s desktop frame…`);
              }
            })
            .catch((error: unknown) => {
              if (!closing && currentAttempt === attempt) view.setStatus(String(error));
            })
            .finally(() => {
              if (pendingRequest === request) pendingRequest = null;
              if (currentAttempt === attempt) connecting = false;
            });
        },
        disconnect() {
          attempt++;
          connecting = false;
          pendingRequest?.abort();
          pendingRequest = null;
          connection?.close();
          connection = null;
          view.setControl(false);
          view.clearFrame();
          view.setStatus("Disconnected");
        },
        requestControl() {
          if (connection?.requestControl()) view.setStatus("Waiting for host to approve control…");
        },
        releaseControl() {
          connection?.releaseControl();
        },
        pointer(sample) {
          connection?.pointer(sample);
        },
        wheel(sample) {
          connection?.wheel(sample);
        },
        key(sample) {
          connection?.key(sample);
        },
        text(value) {
          connection?.text(value);
        },
        preedit(text, start, length) {
          connection?.preedit(text, start, length);
        },
        cancelComposition() {
          connection?.cancelComposition();
        },
      };
      const view = buildRemoteDesktopView(window, actions);
      const resolveInvite = () => {
        const invited =
          invitedPubkey && directory?.hosts.find((host) => host.pubkey === invitedPubkey);
        if (!invited) return;
        const token = invitedToken;
        invitedPubkey = null;
        invitedToken = null;
        actions.connect(invited, token ?? undefined);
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
            view.setStatus(
              invitedPubkey ? "Waiting for invited desktop…" : "Choose a Yore desktop to view.",
            );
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
          attempt++;
          pendingRequest?.abort();
          pendingRequest = null;
          if (acceptInvite === resolveInvite) {
            acceptInvite = null;
            invitedPubkey = null;
            invitedToken = null;
          }
          connection?.close();
          connection = null;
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
