// The people who use this computer, where a host lets them be managed (Linux).

export interface ComputerUser {
  /** What they log in with. */
  readonly name: string;
  /** What they are called. */
  readonly label: string;
  readonly isYou: boolean;
  readonly isLoggedIn: boolean;
  readonly isAdministrator: boolean;
  /** Their picture's address; null for none. */
  readonly picture: string | null;
}

export interface NewComputerUser {
  readonly name: string;
  readonly label: string;
  readonly password: string;
  readonly isAdministrator: boolean;
}

/** What somebody has in their home folder. */
export interface UserFiles {
  readonly files: number;
  readonly bytes: number;
  readonly folder: string;
}

export interface ComputerUsersHost {
  /** Hears them now and at each change; null while they cannot be read. */
  follow(changed: (users: readonly ComputerUser[] | null) => void): () => void;
  // Each resolves with false (null) where the user did not allow it, and rejects
  // with a sentence that says why it could not be done.
  add(user: NewComputerUser): Promise<boolean>;
  setAdministrator(name: string, on: boolean): Promise<boolean>;
  setPassword(name: string, password: string): Promise<boolean>;
  /** The password of whoever asks; rejects where `current` is not it. */
  setOwnPassword(current: string, password: string): Promise<void>;
  /** A PNG; null takes it away. */
  setPicture(user: ComputerUser, png: Uint8Array | null): Promise<boolean>;
  filesOf(name: string): Promise<UserFiles | null>;
  /** Resolves with where the files are that were kept, if any were. */
  remove(name: string, deleteFiles: boolean): Promise<{ readonly keptIn: string | null } | null>;
}

const hasAnother = (user: ComputerUser, all: readonly ComputerUser[]) =>
  all.some((each) => each.isAdministrator && each.name !== user.name);

/** Why `user` cannot be removed; null where they can. */
export function whyNotRemoved(user: ComputerUser, all: readonly ComputerUser[]): string | null {
  if (user.isYou) return "This is you.";
  if (user.isLoggedIn) return `${user.label} is logged in.`;
  return whyNotDemoted(user, all);
}

/** Why `user` stays an administrator; null where they need not. */
export const whyNotDemoted = (user: ComputerUser, all: readonly ComputerUser[]): string | null =>
  user.isAdministrator && !hasAnother(user, all)
    ? `${user.label} is the only administrator. Make another user an administrator first.`
    : null;

/** A name to log in with, made of what somebody is called: `Ada Löwe` is `ada`. */
export function loginName(label: string, taken: readonly string[]): string {
  const [first = ""] = label
    .normalize("NFKD")
    .toLowerCase()
    .split(/\s+/)
    .map((word) => word.replace(/[^a-z0-9_-]/g, "").replace(/^[^a-z_]+/, ""))
    .filter(Boolean);
  if (!first) return "";
  const name = first.slice(0, 28);
  for (let count = 1; ; count++) {
    const each = count === 1 ? name : `${name}${String(count)}`;
    if (!taken.includes(each)) return each;
  }
}

export const isLoginName = (name: string): boolean => /^[a-z_][a-z0-9_-]{0,31}$/.test(name);

let current: ComputerUsersHost | null = null;

export function bindComputerUsersHost(host: ComputerUsersHost): () => void {
  if (current) throw new Error("The computer users host is already bound");
  current = host;
  return () => {
    if (current === host) current = null;
  };
}

export const computerUsersHost = (): ComputerUsersHost | null => current;
