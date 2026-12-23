// The computer's keyring for the panel that shows what is in it.
import { dirname, join } from "node:path";
import { keepOutOfDumps } from "../../../../sdk/platform/native/linux/core-dumps.ts";
import {
  connectDBus,
  sessionBusAddress,
} from "../../../../sdk/platform/native/linux/dbus/connection.ts";
import { askDesktop } from "../../../../sdk/platform/native/linux/desktop-bus.ts";
import {
  changeKeyringPassword,
  knownKeyring,
  renewedKeyring,
} from "../../../../sdk/platform/native/linux/keyring.ts";
import { checkPassword, uncounted } from "../../../../sdk/platform/native/linux/pam.ts";
import { openSecretService } from "../../../../sdk/platform/native/linux/secret-service.ts";
import { bindSecretsHost } from "../../../../sdk/platform/secrets.ts";
import type { SingleAppBinding } from "../../macos-app/runtime.ts";
import { bindSeam } from "../../seams.ts";

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const bindSecrets: SingleAppBinding = () =>
  bindSeam("bindSecretsHost", () =>
    bindSecretsHost({
      async open(changed) {
        const bus = await connectDBus(sessionBusAddress());
        const service = openSecretService(bus, changed);
        // Passwords are typed and shown as long as this is open.
        const release = keepOutOfDumps();
        const keyring = async () => {
          const known = await knownKeyring(bus);
          if (!known) throw new Error("This keyring takes a password only by its own question.");
          return known;
        };
        return {
          ...service,
          takesPasswords: async () => (await knownKeyring(bus)) !== null,
          unlockWith: async (collection, password) =>
            service.unlockWith(await keyring(), collection, password),
          async changePassword(collection, from, to) {
            const taker = await keyring();
            // An open one would take any for the old one. A wrong one leaves
            // it locked: nothing else opens it.
            await service.lock([collection]);
            if (!(await service.unlockWith(taker, collection, from)))
              return "The current password is not right. The keyring stays locked until you type the right one.";
            const { problem } = await changeKeyringPassword(
              service,
              taker,
              () => renewedKeyring(bus, wait),
              collection,
              from,
              to,
            );
            return problem;
          },
          checkLogin: (password, signal) =>
            checkPassword(
              uncounted(join(dirname(process.execPath), "yore-pam-helper")),
              password,
              signal,
            ),
          forgetCopied: (seconds) =>
            askDesktop(bus, "ForgetCopied", "u", [seconds]).catch(() => false),
          // Another desktop does not know of it, and lets nobody look.
          async keepPrivate(on) {
            await askDesktop(bus, "KeepPrivate", "b", [on]).catch(() => false);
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
