// Setup wizard — an NSIS-style multi-page installer driven by
// sdk/system/packages.js. ensureDisc() loads this app via the registry and
// calls installerUI() to get the controller (begin/progress/fail/finish).
// The flow is Welcome → install → Finish:
//   - begin() shows the Welcome page first and WAITS for Next (or Cancel),
//     then switches to the progress page and returns the abort signal. An
//     update reuses this same Welcome page (update copy via isUpdate) — there
//     is no separate Update/Keep confirmation screen.
//   - finish() shows the Finish page and WAITS for Finish, then closes.
// Both are awaited by installCore, so the install gates on the user's clicks.
//
// Each installerUI() is one session with its own Setup window, so installs
// for different apps run side by side. A second install for an app whose
// Setup window is still open is refused with an alert (CancelError).

import type { Window } from "../../sdk/gui/toolkit.ts";
import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { alertDialog } from "../../sdk/system/dialog.ts";
import { CancelError } from "../../sdk/system/packages/cancel.ts";
import { closeWindow } from "../../sdk/system/windows.ts";
import { persisted } from "../../sdk/system/storage.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { buildInstallerView, type ComponentsRequest, type InstallerView } from "./view.ts";

const STORAGE_WARNING =
  "The browser may remove your files and packages when storage is low. " +
  "You can request storage protection in Settings → Packages.";

interface BeginOpts {
  title: string;
  totalBytes: number;
  isUpdate?: boolean;
}

/** The app an install session is for: one Setup window at a time each. */
export interface InstallerOwner {
  id: string;
  label: string;
}

/** One Setup window, opened for one install session. */
interface Session {
  view: InstallerView["handle"];
  win: Window;
  closed: boolean;
}

export function create(context: AppFactoryContext) {
  // Each install session gets a window of its own, so an install another
  // app starts opens beside this one instead of taking its window over.
  const app = toolkitApp<{ view: InstallerView; win: Window }>(
    context,
    {
      app: "installer",
      title: "Setup",
      noResize: true,
      noMaximize: true,
      // NSIS Modern UI's proportions, with room for the component tree.
      width: 560,
      height: 460,
    },
    (window) => ({ view: buildInstallerView(window), win: window }),
    {
      // The close box answers the page as Cancel would (Finish on the Finish
      // page), so the install it is waiting on ends.
      onClose: ({ view, win }) => {
        const session = sessions.get(win);
        if (session) session.closed = true;
        sessions.delete(win);
        for (const [id, w] of busy) if (w === win) busy.delete(id);
        view.handle.dismiss();
      },
      onQuit: ({ view }) => {
        view.dispose();
      },
    },
  );

  const sessions = new Map<Window, Session>();
  // The window each app's install is running in.
  const busy = new Map<string, Window>();

  async function openSession(): Promise<Session> {
    const value = await app.show();
    if (!value) throw new Error("installer: window failed to mount");
    const session: Session = { view: value.view.handle, win: value.win, closed: false };
    sessions.set(value.win, session);
    return session;
  }

  function closeSession(session: Session | null): void {
    if (!session || session.closed) return;
    session.closed = true;
    void closeWindow(session.win);
  }

  function installerUI(owner?: InstallerOwner) {
    let session: Session | null = null;
    let welcomed = false;
    let pkgTitle = "";
    // The title the Choose Components page set: the window and the Finish
    // page keep it while each of its discs downloads under its own name.
    let setupTitle: string | null = null;
    let updating = false;

    // The session's window, opened on first use. An app has one install at
    // a time: a second one is refused while its first Setup window is open.
    async function ensureView(): Promise<InstallerView["handle"]> {
      if (session) return session.view;
      if (owner) {
        const running = busy.get(owner.id);
        if (running) {
          running.activate();
          void alertDialog(
            `Setup is already installing ${owner.label}. Finish or cancel it before starting another installation.`,
            { title: "Setup", parent: running },
          );
          throw new CancelError(owner.id);
        }
      }
      session = await openSession();
      if (owner) busy.set(owner.id, session.win);
      return session.view;
    }

    function current(): InstallerView["handle"] | null {
      return session && !session.closed ? session.view : null;
    }

    return {
      async begin({ title, totalBytes, isUpdate = false }: BeginOpts) {
        const controller = new AbortController();
        // The user closed the window while the previous disc finished.
        if (session?.closed) {
          controller.abort();
          return { signal: controller.signal };
        }
        const view = await ensureView();
        pkgTitle = title;
        updating = isUpdate;
        const verb = isUpdate ? "Update" : "Install";
        view.retitle(`${setupTitle ?? title} Setup`);

        // Welcome page (first attempt only — retries skip straight to install).
        if (!welcomed) {
          const warning = (await persisted()) === true ? "" : `${STORAGE_WARNING}\n\n`;
          view.showBanner(
            "welcome",
            `Welcome to the ${title} Setup`,
            `This will ${verb.toLowerCase()} ${title} on your computer.\n\n` +
              warning +
              "Click Next to continue, or Cancel to exit Setup.",
          );
          view.setFooter({
            back: { enabled: false },
            next: { enabled: true },
            cancel: { enabled: true },
          });
          const choice = await view.awaitClick({ next: "next", cancel: "cancel" });
          if (choice === "cancel") {
            // Hand installCore an already-aborted signal → its downloadStream
            // throws AbortError → CancelError, the normal cancel path.
            controller.abort();
            closeSession(session);
            return { signal: controller.signal };
          }
          welcomed = true;
        }

        // Download (progress) page — determinate bar + byte stats. After the
        // stream finishes, beginInstalling() flips to the indeterminate phase.
        view.showProgress("Downloading", `Please wait while ${title} is downloaded…`, false);
        view.beginProgress(totalBytes);
        view.setFooter({
          back: { enabled: false },
          next: { enabled: false },
          cancel: { enabled: true },
        });
        // Cancel (or the close box) aborts the in-flight download and closes
        // the window, which frees the app for another install.
        const cancelled = session;
        void view.awaitClick({ cancel: "cancel" }).then(() => {
          controller.abort();
          closeSession(cancelled);
        });
        return {
          signal: controller.signal,
          beginPublishing() {
            view.setFooter({
              back: { enabled: false },
              next: { enabled: false },
              cancel: { enabled: false },
            });
          },
        };
      },

      progress(loaded: number) {
        current()?.progress(loaded);
      },

      // Post-download: verify → write → mount have no byte-level progress, so
      // drop the stuck 100% bar for a marching indeterminate hatch.
      beginInstalling() {
        const view = current();
        if (!view) return;
        view.showProgress(
          updating ? "Updating" : "Installing",
          `Please wait while ${pkgTitle} is ${updating ? "updated" : "installed"}…`,
          false,
        );
        view.beginInstalling();
      },

      async fail(message: string) {
        if (session?.closed) return "cancel";
        const view = await ensureView();
        view.showProgress("Error", `Couldn't install: ${message}`, true);
        view.freezeProgress();
        view.setFooter({
          back: { enabled: false },
          next: { enabled: false },
          cancel: { enabled: true },
        });
        await view.awaitClick({ cancel: "cancel" });
        closeSession(session);
        return "cancel";
      },

      // NSIS-style "Choose Components" page: the components as a tree
      // (components.ts). Required and installed components are checked and
      // greyed; the rest toggle, singly or by group. Resolves to the list
      // of checked pkgIds (null on Cancel). Sets the welcome latch so the
      // per-component begin() calls go straight to the progress page.
      async chooseComponents(request: ComponentsRequest & { appIcon?: string }) {
        const { appTitle } = request;
        const view = await ensureView();
        pkgTitle = appTitle;
        setupTitle = appTitle;
        view.retitle(`${appTitle} Setup`);
        const warning = (await persisted()) === true ? "" : ` ${STORAGE_WARNING}`;
        view.showComponents(
          "Choose Components",
          `Choose which features of ${appTitle} you want to install.${warning}`,
          request,
          request.appIcon,
        );
        view.setFooter({
          back: { enabled: false },
          next: { enabled: true, label: "Install" },
          cancel: { enabled: true },
        });
        const choice = await view.awaitClick({ next: "next", cancel: "cancel" });
        if (choice === "cancel") {
          closeSession(session);
          return null;
        }
        const picked = view.checkedComponents();
        welcomed = true; // skip the per-component Welcome page
        return picked;
      },

      // Close the wizard without a Finish page (used when a component
      // selection required no actual download).
      close() {
        closeSession(session);
      },

      async finish({ isUpdate = false }: { isUpdate?: boolean } = {}) {
        if (session?.closed) return;
        const view = await ensureView();
        view.showBanner(
          "finish",
          `Completed the ${setupTitle ?? pkgTitle} Setup`,
          `${setupTitle ?? pkgTitle} has been ${isUpdate ? "updated" : "installed"} and mounted.\n\n` +
            "Click Finish to close Setup.",
        );
        view.setFooter({
          back: { enabled: false },
          next: { enabled: true, label: "Finish" },
        });
        await view.awaitClick({ next: "finish" });
        closeSession(session);
      },
    };
  }

  async function show() {
    // Direct launch (Start menu): a benign idle Welcome page, not a half-built
    // progress view. Installs open windows of their own.
    const session = await openSession();
    const view = session.view;
    view.showBanner("welcome", "Setup", "No installation in progress.");
    view.setFooter({
      back: { enabled: false },
      next: false,
      cancel: { enabled: true, label: "Close" },
    });
    void view.awaitClick({ cancel: "close" }).then(() => {
      closeSession(session);
    });
  }

  return { ...app, show, installerUI };
}
