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

import type { AppFactoryContext } from "../../sdk/system/apps.ts";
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

export function create(context: AppFactoryContext) {
  const app = toolkitApp<InstallerView>(
    context,
    {
      app: "installer",
      title: "Setup",
      singleton: true,
      noResize: true,
      noMaximize: true,
      // NSIS Modern UI's proportions, with room for the component tree.
      width: 560,
      height: 460,
    },
    (window) => buildInstallerView(window),
    {
      onQuit: (view) => {
        view.dispose();
      },
    },
  );

  // Step changes reuse the active view. Showing an already-mounted window
  // replays its arrival animation, making the wizard appear to reopen.
  async function ensureView(): Promise<InstallerView["handle"]> {
    const view = app.active() ?? (await app.show());
    if (!view) throw new Error("installer: window failed to mount");
    return view.handle;
  }

  function installerUI() {
    let welcomed = false;
    let pkgTitle = "";
    // The title the Choose Components page set: the window and the Finish
    // page keep it while each of its discs downloads under its own name.
    let setupTitle: string | null = null;
    let updating = false;
    return {
      async begin({ title, totalBytes, isUpdate = false }: BeginOpts) {
        const view = await ensureView();
        pkgTitle = title;
        updating = isUpdate;
        const verb = isUpdate ? "Update" : "Install";
        view.retitle(`${setupTitle ?? title} Setup`);
        const controller = new AbortController();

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
            app.hide();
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
        // Cancel now aborts the in-flight download instead of resolving a wait.
        void view.awaitClick({ cancel: "cancel" }).then(() => {
          controller.abort();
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
        app.active()?.handle.progress(loaded);
      },

      // Post-download: verify → write → mount have no byte-level progress, so
      // drop the stuck 100% bar for a marching indeterminate hatch.
      beginInstalling() {
        const view = app.active()?.handle;
        if (!view) return;
        view.showProgress(
          updating ? "Updating" : "Installing",
          `Please wait while ${pkgTitle} is ${updating ? "updated" : "installed"}…`,
          false,
        );
        view.beginInstalling();
      },

      async fail(message: string) {
        const view = await ensureView();
        view.showProgress("Error", `Couldn't install: ${message}`, true);
        view.freezeProgress();
        view.setFooter({
          back: { enabled: false },
          next: { enabled: false },
          cancel: { enabled: true },
        });
        await view.awaitClick({ cancel: "cancel" });
        app.hide();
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
          app.hide();
          return null;
        }
        const picked = view.checkedComponents();
        welcomed = true; // skip the per-component Welcome page
        return picked;
      },

      // Close the wizard without a Finish page (used when a component
      // selection required no actual download).
      close() {
        app.hide();
      },

      async finish({ isUpdate = false }: { isUpdate?: boolean } = {}) {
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
        app.hide();
      },
    };
  }

  async function show() {
    await app.show();
    const view = await ensureView();
    // Direct launch (Start menu): a benign idle Welcome page, not a half-built
    // progress view. When ensureDisc drives the wizard, begin() takes over.
    view.showBanner("welcome", "Setup", "No installation in progress.");
    view.setFooter({
      back: { enabled: false },
      next: false,
      cancel: { enabled: true, label: "Close" },
    });
    void view.awaitClick({ cancel: "close" }).then(() => {
      app.hide();
    });
  }

  return { ...app, show, installerUI };
}
