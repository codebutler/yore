import {
  acquireResourceLock,
  resourceLocksSupported,
  type ResourceLock,
} from "../sdk/system/locks.ts";
import {
  browserPageHost,
  checkProfileWorker,
  onProfilePageCache,
  showProfileNotice,
} from "../sdk/platform/browser-page-host.ts";
import { browserStorage } from "../sdk/platform/browser-storage.ts";

const reclaim = "yore.profile.reclaim";
type ProfileMessage = MessageEvent<{ request?: string; type?: string } | null>;
const name = "yore.profile";

export type BrowserProfileOwnership = ((stop: () => Promise<void>) => void) & {
  release(): Promise<void>;
};

/** A blocked document imports no desktop modules. The Web Lock, shared by
 * every path and user name on the origin, is the only authority to boot. */
export async function enterBrowserProfile(): Promise<BrowserProfileOwnership> {
  if (!resourceLocksSupported()) throw new Error("Yore needs Web Locks to open this profile.");
  const channel = new BroadcastChannel(name);
  const requested = browserStorage.session.get(reclaim);
  if (requested) browserStorage.session.delete(reclaim);
  let lock = await acquireResourceLock(name);
  if (!lock) {
    const notice = showProfileNotice();
    lock = await new Promise<ResourceLock>((resolve) => {
      let timer: ReturnType<typeof setTimeout>;
      let request = "";
      const attempt = async (ask: boolean) => {
        const held = await acquireResourceLock(name);
        if (held) {
          // A free lock on the initial click means the old owner disappeared.
          // Keep the lock through any recovery navigation. The new document
          // must win its own lock before booting.
          if (ask) {
            try {
              const worker = await checkProfileWorker();
              if (worker === "reloading") return;
              if (worker === "updating") {
                await held.release();
                notice.retry("Yore is updating. Try again in a moment.");
                return;
              }
            } catch (error) {
              await held.release();
              throw error;
            }
          }
          clearTimeout(timer);
          channel.onmessage = null;
          notice.close();
          resolve(held);
        } else if (ask) {
          request = crypto.randomUUID();
          channel.postMessage({ type: "request", request });
          timer = setTimeout(() => {
            notice.retry("The other tab could not be reached. Check it and try again.");
          }, 6000);
        } else notice.retry("Another tab holds the profile. Try again.");
      };
      const requestHandoff = () => {
        notice.wait("Contacting the other tab…");
        void attempt(true).catch(() => {
          notice.retry("Could not check profile ownership. Try again.");
        });
      };
      notice.onRequest(requestHandoff);
      if (requested) requestHandoff();
      channel.onmessage = ({ data }: ProfileMessage) => {
        if (data?.request !== request) return;
        clearTimeout(timer);
        if (data.type === "closing") {
          notice.wait("Waiting for the other tab to save and close…");
          timer = setTimeout(() => {
            notice.retry("The other tab has not finished closing. Check it and try again.");
          }, 60000);
        } else if (data.type === "closed")
          void attempt(false).catch(() => {
            notice.retry("Could not check profile ownership. Try again.");
          });
        else if (data.type === "failed")
          notice.retry("The other tab could not finish saving. Check it and try again.");
      };
    });
  }
  const held = lock;
  let released: Promise<void> | undefined;
  const release = () => {
    released ??= (async () => {
      channel.onmessage = null;
      await held.release();
    })();
    return released;
  };
  onProfilePageCache({
    onPersist() {
      void release();
    },
    onRestore() {
      browserPageHost.reload();
    },
  });
  const registerHandoff = (stop: () => Promise<void>) => {
    if (released) return;
    let closing: Promise<void> | undefined;
    channel.onmessage = ({ data }: ProfileMessage) => {
      if (data?.type !== "request" || typeof data.request !== "string") return;
      const reply = (type: string) => {
        channel.postMessage({ type, request: data.request });
      };
      reply("closing");
      closing ??= Promise.resolve().then(async () => {
        const notice = showProfileNotice("Closing this session");
        notice.wait("Saving your files…");
        try {
          await stop();
        } catch (error) {
          notice.title("This session could not close cleanly");
          notice.wait("The profile is still held by this tab.");
          throw error;
        }
        notice.title("Yore is open in another tab");
        notice.retry("");
        notice.onRequest(() => {
          browserStorage.session.set(reclaim, "1");
          browserPageHost.reload();
        });
        await release();
      });
      void closing.then(
        () => {
          reply("closed");
        },
        (error: unknown) => {
          console.error("[profile] handoff failed", error);
          reply("failed");
        },
      );
    };
  };
  return Object.assign(registerHandoff, { release });
}
