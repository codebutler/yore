// The computer's keyring for the panel that shows what is in it.
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { keepOutOfDumps } from "../../../../sdk/platform/native/linux/core-dumps.ts";
import {
  connectDBus,
  sessionBusAddress,
} from "../../../../sdk/platform/native/linux/dbus/connection.ts";
import { askDesktop } from "../../../../sdk/platform/native/linux/desktop-bus.ts";
import {
  changeKeyringPassword,
  hasKeyring,
  knownKeyring,
  renewedKeyring,
  settleKeyring,
  UncheckedPassword,
  unlockKeyring,
} from "../../../../sdk/platform/native/linux/keyring.ts";
import {
  guardKeyrings,
  keyringFolder,
} from "../../../../sdk/platform/native/linux/keyring-files.ts";
import { checkPassword, uncounted } from "../../../../sdk/platform/native/linux/pam.ts";
import { openSecretService } from "../../../../sdk/platform/native/linux/secret-service.ts";
import { xdgFolders } from "../../../../sdk/platform/native/linux/xdg.ts";
import { bindSecretsHost } from "../../../../sdk/platform/secrets.ts";
import { errorText } from "../../../../sdk/std/errors.ts";
import type { SingleAppBinding } from "../../macos-app/runtime.ts";
import { bindSeam } from "../../seams.ts";

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const bindSecrets: SingleAppBinding = () =>
  bindSeam("bindSecretsHost", () =>
    bindSecretsHost({
      async open(changed) {
        const bus = await connectDBus(sessionBusAddress());
        const files = guardKeyrings(keyringFolder(xdgFolders(process.env, homedir()).data));
        const service = openSecretService(bus, changed, files.saving);
        // Passwords are typed and shown as long as this is open.
        const release = keepOutOfDumps();
        const keyring = async () => {
          const known = await knownKeyring(bus);
          if (!known)
            throw new Error(
              (await hasKeyring(bus))
                ? "This keyring asks for its password itself."
                : "No password keyring is running. Log in again.",
            );
          return known;
        };
        return {
          ...service,
          takesPasswords: async () => (await knownKeyring(bus)) !== null,
          async unlockWith(collection, password) {
            try {
              return await unlockKeyring(service, files, await keyring(), collection, password);
            } catch (error) {
              if (!(error instanceof UncheckedPassword)) throw error;
              // It asks the user once more, and tries that one first.
              if (await service.unlock([collection])) return true;
              throw error;
            }
          },
          async changePassword(collection, from, to) {
            const taker = await keyring();
            try {
              // Before it is locked. One that is locked now is settled once it
              // is open.
              await settleKeyring(service, files, taker, collection);
            } catch (error) {
              return errorText(error);
            }
            // An open one would take any for the old one. A wrong one leaves
            // it locked: nothing else opens it.
            await service.lock([collection]);
            let isRight: boolean;
            try {
              isRight = await unlockKeyring(service, files, taker, collection, from);
            } catch (error) {
              if (error instanceof UncheckedPassword) return error.message;
              throw error;
            }
            if (!isRight)
              return "Wrong current password. Your saved passwords stay locked until you enter the right one.";
            const { problem } = await changeKeyringPassword(
              service,
              files,
              taker,
              () => renewedKeyring(bus, wait),
              collection,
              from,
              to,
            );
            return problem;
          },
          checkLogin: (password, signal) =>
            checkPassword(uncounted(join(dirname(process.execPath), "yore-pam-helper")), password, {
              signal,
            }),
          forgetCopied: (seconds) =>
            askDesktop(bus, "ForgetCopied", "u", [seconds]).catch(() => false),
          // Another desktop does not know of it, and lets nobody look.
          async keepPrivate(on) {
            await askDesktop(bus, "KeepPrivate", "bb", [on, false]).catch(() => false);
          },
          dispose() {
            service.dispose();
            release();
            bus.close();
          },
        };
      },
    }),
  );
export default bindSecrets;
