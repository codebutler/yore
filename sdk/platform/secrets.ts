// The passwords programs keep on this computer, for a panel that shows them.
// Unbound, or with nothing that keeps any, there are none to show.

export interface SecretCollection {
  readonly path: string;
  readonly label: string;
  readonly locked: boolean;
  /** Where a program's passwords go when it names no collection. */
  readonly isDefault: boolean;
  /** It goes when the session ends, and has no password. */
  readonly temporary: boolean;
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

/** What a keyring keeps, to look through and change. */
export interface SecretStore {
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
  dispose(): void;
}

/** The computer's keyring, as a panel uses it. */
export interface Secrets extends SecretStore {
  /** Whether it takes a password from here (`unlockWith`, `changePassword`).
   *  One that does not asks the user itself (`unlock`). */
  takesPasswords(): Promise<boolean>;
  /** False when that is not its password. */
  unlockWith(collection: string, password: Uint8Array): Promise<boolean>;
  /** Gives one another password. Says what went wrong, and "" when nothing
   *  did. A wrong `from` leaves it locked. */
  changePassword(collection: string, from: Uint8Array, to: Uint8Array): Promise<string>;
  /** Whether that is the user's login password, and what the system says. */
  checkLogin(
    password: string,
    signal: AbortSignal,
  ): Promise<{ readonly right: boolean; readonly message?: string }>;
  /** What was just copied is a secret: nobody keeps it, and it leaves the
   *  clipboard after `seconds`, unless something else is there by then. False
   *  when nobody sees to that. */
  forgetCopied(seconds: number): Promise<boolean>;
  /** Whether a secret shows, or is asked for: meanwhile nobody sees it from
   *  another computer. Answered once that is so. */
  keepPrivate(on: boolean): Promise<void>;
}

export interface SecretsHost {
  /** `changed` runs after anything there changed. */
  open(changed: () => void): Promise<Secrets>;
}

let current: SecretsHost | null = null;

export function bindSecretsHost(host: SecretsHost): () => void {
  if (current) throw new Error("The secrets host is already bound");
  current = host;
  return () => {
    if (current === host) current = null;
  };
}

export const secretsHost = (): SecretsHost | null => current;
