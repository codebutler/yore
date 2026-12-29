// The servers' passwords, in the computer's keyring, where GNOME's and KDE's
// programs keep and find theirs (libsecret's network passwords).
import type { ServerAddress } from "../../../sdk/platform/file-servers.ts";
import type { SecretStore } from "../../../sdk/platform/secrets.ts";
import type { PasswordKeeper } from "./servers.ts";

/** What the keyring calls the way a server is spoken to. */
const attributes = ({ kind, host, port }: ServerAddress, user: string) => ({
  "xdg:schema": "org.gnome.keyring.NetworkPassword",
  protocol: kind,
  server: host,
  port: String(port),
  user,
});

export function keyringPasswords(store: () => Promise<SecretStore>): PasswordKeeper {
  const found = async (address: ServerAddress, user: string) =>
    (await store()).search(attributes(address, user));
  return {
    async find(address, user) {
      const [item] = await found(address, user);
      if (!item) return null;
      const secrets = await store();
      if (item.locked && !(await secrets.unlock([item.path]))) return null;
      const { value } = await secrets.read(item.path);
      const password = new TextDecoder().decode(value);
      value.fill(0);
      return password;
    },
    async keep(address, user, password) {
      const secrets = await store();
      const secret = {
        value: new TextEncoder().encode(password),
        contentType: "text/plain; charset=utf8",
      };
      const [item] = await found(address, user);
      if (item) {
        if (item.locked && !(await secrets.unlock([item.path]))) return;
        await secrets.write(item.path, secret);
        return;
      }
      const collections = await secrets.collections();
      const collection = collections.find((each) => each.isDefault) ?? collections[0];
      if (!collection) throw new Error("This computer has nowhere to save passwords");
      await secrets.create(collection.path, {
        label: `${user} on ${address.host}`,
        attributes: attributes(address, user),
        secret,
      });
    },
    async forget(address, user) {
      const secrets = await store();
      for (const { path } of await found(address, user)) await secrets.remove(path);
    },
  };
}
