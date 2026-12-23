// The passwords programs keep (`org.freedesktop.secrets`), to look through
// and change: https://specifications.freedesktop.org/secret-service/latest/
//
// They are in collections, each locked or not as a whole. What an item is
// called and what a program finds it by can be read of an unlocked one; its
// secret only comes when it is asked for, sealed for this connection.
import { DBusError, type DBusConnection } from "./dbus/connection.ts";
import {
  list,
  number,
  properties,
  readProperties,
  text,
  writeProperty,
  type Properties,
} from "./dbus/objects.ts";
import { Variant, type DBusValue } from "./dbus/wire.ts";
import { beginAgreement, seal, unseal } from "./secret-exchange.ts";

export const SECRETS = "org.freedesktop.secrets";
export const SECRETS_PATH = "/org/freedesktop/secrets";
const API = "org.freedesktop.Secret";
/** Where oo7 and GNOME Keyring change a keyring's password; it is in no
 *  specification. */
const INTERNAL = "org.gnome.keyring.InternalUnsupportedGuiltRiddenInterface";
const BUS = "org.freedesktop.DBus";
const ALGORITHM = "dh-ietf1024-sha256-aes128-cbc-pkcs7";
/** Whether that is a wrong password: GNOME Keyring has a name for it, and oo7
 *  only words, the name being that of all it cannot do. */
const isWrong = (error: unknown): boolean =>
  error instanceof DBusError &&
  (error.code === "org.gnome.keyring.Error.Denied" || /incorrect secret/i.test(error.message));
/** No object: nothing was made, or nobody has to be asked. */
const NONE = "/";

export interface SecretCollection {
  readonly path: string;
  readonly label: string;
  readonly locked: boolean;
  /** Where a program's passwords go when it names no collection. */
  readonly isDefault: boolean;
  /** How many items it holds: known of a locked one too. */
  readonly size: number;
}

export interface SecretItem {
  readonly path: string;
  readonly collection: string;
  /** "" while it is locked: nothing of it can be read. */
  readonly label: string;
  readonly locked: boolean;
  /** What a program finds it by. */
  readonly attributes: Readonly<Record<string, string>>;
  /** In seconds since 1970; 0 when it is not known. */
  readonly created: number;
  readonly modified: number;
}

export interface Secret {
  readonly value: Uint8Array;
  readonly contentType: string;
}

export interface SecretService {
  /** Rejects when nothing keeps passwords here. */
  collections(): Promise<SecretCollection[]>;
  items(collection: string): Promise<SecretItem[]>;
  /** The items that have all of `attributes`. */
  search(attributes: Readonly<Record<string, string>>): Promise<SecretItem[]>;
  /** An unlocked item's secret. Whoever asks for it wipes it. */
  read(item: string): Promise<Secret>;
  /** Null when the user was asked to unlock the collection and said no. */
  create(
    collection: string,
    item: {
      readonly label: string;
      readonly attributes: Readonly<Record<string, string>>;
      readonly secret: Secret;
    },
  ): Promise<string | null>;
  write(item: string, secret: Secret): Promise<void>;
  rename(path: string, label: string): Promise<void>;
  setAttributes(item: string, attributes: Readonly<Record<string, string>>): Promise<void>;
  /** The rest are false when the user was asked and said no. */
  remove(path: string): Promise<boolean>;
  unlock(paths: readonly string[]): Promise<boolean>;
  lock(paths: readonly string[]): Promise<boolean>;
  /** Unlocks one with its password, and asks nobody; false when that is not
   *  its password. */
  unlockWith(keyring: PasswordTaker, collection: string, password: Uint8Array): Promise<boolean>;
  /** Has the user choose another password for a collection. */
  changePassword(collection: string): Promise<boolean>;
  /** Gives one another password, and asks nobody. `from` is the one that has
   *  just opened it: oo7 does not compare it when the collection is open. */
  changeWith(
    keyring: PasswordTaker,
    collection: string,
    from: Uint8Array,
    to: Uint8Array,
  ): Promise<void>;
  dispose(): void;
}

/** The keyring a password is typed for (`knownKeyring`): no other gets it. */
export interface PasswordTaker {
  /** Its own name on the bus, which never passes to another program. */
  readonly name: string;
  /** Whether it is still the one it was before the password was typed. */
  readonly still: () => Promise<boolean>;
}

/** `changed` runs after anything there changed, or the keeper itself. */
export function openSecretService(bus: DBusConnection, changed?: () => void): SecretService {
  let session: Promise<{ path: string; key: Uint8Array }> | null = null;
  /** Prompts waited for: rejected when who asks is gone. */
  const waiting = new Set<(error: Error) => void>();

  const call = (
    path: string,
    member: string,
    signature: string,
    body: readonly DBusValue[],
    iface: string,
    destination = SECRETS,
  ) => bus.call({ destination, path, interface: iface, member, signature, body });

  const openSession = async () => {
    const agreement = beginAgreement("modp1024");
    const [theirs, path] = await call(
      SECRETS_PATH,
      "OpenSession",
      "sv",
      [ALGORITHM, new Variant("ay", agreement.publicKey)],
      `${API}.Service`,
    );
    if (!(theirs instanceof Variant) || !(theirs.value instanceof Uint8Array))
      throw new Error("The keyring told no key");
    return { path: text(path), key: agreement.agree(theirs.value) };
  };
  /** The session is the keeper's: another one, or it started again, knows
   *  none of ours. */
  const inSession = async <T>(work: (path: string, key: Uint8Array) => Promise<T>): Promise<T> => {
    for (let tries = 0; ; tries++) {
      const mine = (session ??= openSession());
      try {
        const { path, key } = await mine;
        return await work(path, key);
      } catch (error) {
        const over = error instanceof DBusError && error.code === `${API}.Error.NoSession`;
        const failed = await mine.then(
          () => false,
          () => true,
        );
        if ((over || failed) && session === mine) session = null;
        if (!over || tries) throw error;
      }
    }
  };
  const sealedFor = (path: string, key: Uint8Array, { value, contentType }: Secret): DBusValue => {
    const { iv, data } = seal(key, value);
    return [path, iv, data, contentType];
  };

  const sealedPassword = (path: string, key: Uint8Array, value: Uint8Array): DBusValue =>
    sealedFor(path, key, { value, contentType: "text/plain" });

  /** As inSession, with a keyring's password in `work`. */
  const withPassword = <T>(
    { still }: PasswordTaker,
    work: (path: string, key: Uint8Array) => Promise<T>,
  ) =>
    inSession(async (path, key) => {
      if (!(await still())) throw new Error("The password keyring is not the one it was.");
      return await work(path, key);
    });

  /** Waits for the user where a call wants that; whether it went on. */
  const prompted = async (prompt: DBusValue | undefined): Promise<DBusValue | null> => {
    const path = text(prompt);
    if (!path || path === NONE) return NONE;
    let answer!: (value: DBusValue | null) => void;
    let refuse!: (error: Error) => void;
    const answered = new Promise<DBusValue | null>((resolve, reject) => {
      answer = resolve;
      refuse = reject;
    });
    waiting.add(refuse);
    const stop = bus.subscribe(
      { sender: SECRETS, path, interface: `${API}.Prompt`, member: "Completed" },
      ({ body: [dismissed, result] = [] }) => {
        answer(dismissed === true ? null : result instanceof Variant ? result.value : NONE);
      },
    );
    try {
      // Heard before it can be answered.
      await call(path, "Prompt", "s", [""], `${API}.Prompt`);
      return await answered;
    } finally {
      waiting.delete(refuse);
      answered.catch(() => {});
      stop();
    }
  };

  const describe = async (path: string, listed: { locked?: boolean } = {}): Promise<SecretItem> => {
    const all: Properties = await readProperties(bus, SECRETS, path, `${API}.Item`);
    const attributes = properties(all["Attributes"]);
    return {
      path,
      collection: path.slice(0, path.lastIndexOf("/")),
      label: text(all["Label"]),
      locked: listed.locked ?? all["Locked"] === true,
      attributes: Object.fromEntries(
        Object.entries(attributes).map(([name, value]) => [name, text(value)]),
      ),
      created: number(all["Created"]),
      modified: number(all["Modified"]),
    };
  };
  /** One that goes away while the others are read is not one any more. */
  const describeAll = async (paths: readonly DBusValue[]): Promise<SecretItem[]> => {
    const all = await Promise.allSettled(paths.map((path) => describe(text(path))));
    return all.flatMap((each) => (each.status === "fulfilled" ? [each.value] : []));
  };
  const setLocked = async (paths: readonly string[], member: "Lock" | "Unlock") => {
    const [, prompt] = await call(SECRETS_PATH, member, "ao", [paths], `${API}.Service`);
    return (await prompted(prompt)) !== null;
  };

  let told: ReturnType<typeof setTimeout> | undefined;
  const tell = () => {
    if (!changed) return;
    clearTimeout(told);
    told = setTimeout(changed, 100);
  };
  const stops = [
    ...(changed
      ? ["Service", "Collection"].map((name) =>
          bus.subscribe(
            { sender: SECRETS, pathNamespace: SECRETS_PATH, interface: `${API}.${name}` },
            tell,
          ),
        )
      : []),
    bus.subscribe(
      { sender: BUS, interface: BUS, member: "NameOwnerChanged" },
      ({ body: [name] = [] }) => {
        if (name !== SECRETS) return;
        session = null;
        for (const reject of waiting) reject(new Error("The keyring was closed"));
        tell();
      },
    ),
  ];

  return {
    async collections() {
      const [[standard], service] = await Promise.all([
        call(SECRETS_PATH, "ReadAlias", "s", ["default"], `${API}.Service`),
        readProperties(bus, SECRETS, SECRETS_PATH, `${API}.Service`),
      ]);
      const all = await Promise.allSettled(
        list(service["Collections"]).map(async (each): Promise<SecretCollection> => {
          const path = text(each);
          const held = await readProperties(bus, SECRETS, path, `${API}.Collection`);
          return {
            path,
            label: text(held["Label"]),
            locked: held["Locked"] === true,
            isDefault: path === text(standard),
            size: list(held["Items"]).length,
          };
        }),
      );
      return all.flatMap((each) => (each.status === "fulfilled" ? [each.value] : []));
    },
    async items(collection) {
      const held = await readProperties(bus, SECRETS, collection, `${API}.Collection`);
      return await describeAll(list(held["Items"]));
    },
    async search(attributes) {
      const [open, locked] = await call(
        SECRETS_PATH,
        "SearchItems",
        "a{ss}",
        [new Map(Object.entries(attributes))],
        `${API}.Service`,
      );
      return await describeAll([...list(open), ...list(locked)]);
    },
    read: (item) =>
      inSession(async (path, key) => {
        const [secret] = await call(item, "GetSecret", "o", [path], `${API}.Item`);
        const [, iv, data, contentType] = list(secret);
        if (!(iv instanceof Uint8Array) || !(data instanceof Uint8Array))
          throw new Error("The keyring gave no secret");
        return { value: unseal(key, { iv, data }), contentType: text(contentType) };
      }),
    create: (collection, { label, attributes, secret }) =>
      inSession(async (path, key) => {
        const [item, prompt] = await call(
          collection,
          "CreateItem",
          "a{sv}(oayays)b",
          [
            new Map([
              [`${API}.Item.Label`, new Variant("s", label)],
              [`${API}.Item.Attributes`, new Variant("a{ss}", new Map(Object.entries(attributes)))],
            ]),
            sealedFor(path, key, secret),
            false,
          ],
          `${API}.Collection`,
        );
        const made = await prompted(prompt);
        if (made === null) return null;
        return made === NONE ? text(item) : text(made);
      }),
    write: (item, secret) =>
      inSession(async (path, key) => {
        await call(item, "SetSecret", "(oayays)", [sealedFor(path, key, secret)], `${API}.Item`);
      }),
    rename: (path, label) =>
      writeProperty(
        bus,
        SECRETS,
        path,
        `${API}.${path.split("/").length > 6 ? "Item" : "Collection"}`,
        "Label",
        new Variant("s", label),
      ),
    setAttributes: (item, attributes) =>
      writeProperty(
        bus,
        SECRETS,
        item,
        `${API}.Item`,
        "Attributes",
        new Variant("a{ss}", new Map(Object.entries(attributes))),
      ),
    async remove(path) {
      const iface = path.split("/").length > 6 ? "Item" : "Collection";
      const [prompt] = await call(path, "Delete", "", [], `${API}.${iface}`);
      return (await prompted(prompt)) !== null;
    },
    unlock: (paths) => setLocked(paths, "Unlock"),
    lock: (paths) => setLocked(paths, "Lock"),
    unlockWith: (keyring, collection, password) =>
      withPassword(keyring, async (path, key) => {
        const sealed = sealedPassword(path, key, password);
        try {
          await call(
            SECRETS_PATH,
            "UnlockWithMasterPassword",
            "o(oayays)",
            [collection, sealed],
            INTERNAL,
            keyring.name,
          );
          return true;
        } catch (error) {
          if (isWrong(error)) return false;
          throw error;
        }
      }),
    changeWith: (keyring, collection, from, to) =>
      withPassword(keyring, async (path, key) => {
        const sealed = [from, to].map((password) => sealedPassword(path, key, password));
        await call(
          SECRETS_PATH,
          "ChangeWithMasterPassword",
          "o(oayays)(oayays)",
          [collection, ...sealed],
          INTERNAL,
          keyring.name,
        );
      }),
    async changePassword(collection) {
      const [prompt] = await call(SECRETS_PATH, "ChangeWithPrompt", "o", [collection], INTERNAL);
      return (await prompted(prompt)) !== null;
    },
    dispose() {
      clearTimeout(told);
      for (const stop of stops) stop();
      for (const reject of waiting) reject(new Error("The keyring is not asked any more"));
      const mine = session;
      session = null;
      mine
        ?.then(async ({ path, key }) => {
          key.fill(0);
          await call(path, "Close", "", [], `${API}.Session`);
        })
        .catch(() => {});
    },
  };
}
