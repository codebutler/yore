// Secrets: lifecycle only; what is kept is store.ts's to know, and the panel
// is view.ts.
import { forgetClipboardSecret, writeClipboardSecret } from "../../../../sdk/platform/clipboard.ts";
import { secretsHost } from "../../../../sdk/platform/secrets.ts";
import type { AppFactoryContext } from "../../../../sdk/system/apps.ts";
import { toolkitApp } from "../../../../sdk/system/windows/toolkit-app.ts";
import { createSecretsStore } from "./store.ts";
import { buildSecretsView } from "./view.ts";

export const create = (context: AppFactoryContext) =>
  toolkitApp(
    context,
    {
      app: "settings-secrets",
      title: "Secrets",
      label: "Secrets",
      singleton: true,
      minimized: true,
      width: 640,
      height: 420,
      minWidth: 320,
      minHeight: 280,
    },
    (window) => {
      const store = createSecretsStore({
        host: secretsHost(),
        copy: writeClipboardSecret,
        forget: forgetClipboardSecret,
      });
      const view = buildSecretsView(window, store);
      return {
        dispose() {
          view.dispose();
          store.dispose();
        },
      };
    },
    {
      onQuit: (view) => {
        view.dispose();
      },
    },
  );
