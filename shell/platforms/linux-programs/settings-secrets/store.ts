// What the keyring holds, and what may be seen of it. A password is read only
// when it is asked for, after the user's login password, and is let go again
// after a while.
import type {
  Secret,
  SecretCollection,
  SecretItem,
  Secrets,
  SecretsHost,
} from "../../../../sdk/platform/secrets.ts";
import { errorText } from "../../../../sdk/std/errors.ts";
import { batch, computed, signal } from "../../../../sdk/std/signal.ts";

/** How long the login password is good for. */
const TRUSTED_MS = 5 * 60_000;
const SHOWN_MS = 60_000;
const COPIED_SECONDS = 45;

/** A password on the screen; `text` is null for one that is not text. */
export interface Shown {
  readonly text: string | null;
  readonly bytes: number;
}

/** A secret as text; null when it is none that could be shown or pasted. */
export function secretText({ value }: Secret): string | null {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(value);
    // oxlint-disable-next-line no-control-regex -- what is looked for
    return /[\u0000-\u0008\u000e-\u001f]/.test(text) ? null : text;
  } catch {
    return null;
  }
}

export const nameOf = (item: SecretItem): string => item.label.trim() || "No name";

/** What a program finds an item by, for the user: without what is only for
 *  programs (`xdg:schema`, `xdg:content-type`). */
export const detailsOf = ({ attributes }: SecretItem): [string, string][] =>
  Object.entries(attributes)
    .filter(([name, value]) => !name.startsWith("xdg:") && value !== "")
    .sort(([a], [b]) => a.localeCompare(b));

/** Why a password was not changed: "" when it was. `notLogin` when only the
 *  login's password was asked, and the keyring may have another. */
export interface PasswordChange {
  readonly wrong: string;
  readonly notLogin?: true;
}

export type SecretsStore = ReturnType<typeof createSecretsStore>;

export function createSecretsStore(options: {
  readonly host: SecretsHost | null;
  /** Copies a password, said to be one. */
  readonly copy: (text: string) => Promise<boolean>;
  /** Takes it off the clipboard, unless something else was copied since. */
  readonly forget: () => Promise<void>;
  /** How long it stays there. */
  readonly seconds?: number;
}) {
  const over = new AbortController();
  const { seconds = COPIED_SECONDS } = options;
  const takeBack = () => {
    void options.forget().catch((error: unknown) => {
      console.warn("[secrets] the copied password was not taken back:", String(error));
    });
  };
  const keyrings = signal<readonly SecretCollection[]>([]);
  const items = signal<readonly SecretItem[]>([]);
  /** "" while there is a keyring; else why there is none to show. */
  const missing = signal("Looking for the password keyring…");
  const takesPasswords = signal(false);
  const query = signal("");
  const picked = signal<string | null>(null);
  const shown = signal<Shown | null>(null);
  const status = signal("");
  /** When the login password was given: by the clock, which counts the
   *  computer's sleep, and by the time that nobody can set back. */
  let trustedAt: { readonly clock: number; readonly run: number } | null = null;
  const trusted = () => {
    if (!trustedAt) return false;
    const passed = [Date.now() - trustedAt.clock, performance.now() - trustedAt.run];
    return passed.every((ms) => ms >= 0 && ms < TRUSTED_MS);
  };
  let hiding: ReturnType<typeof setTimeout> | undefined;
  let forgetting: ReturnType<typeof setTimeout> | undefined;
  let quiet: ReturnType<typeof setTimeout> | undefined;
  let secrets: Secrets | null = null;
  let turn = 0;

  const found = computed(() => {
    const words = query.get().toLowerCase().split(/\s+/).filter(Boolean);
    return items.get().filter((item) => {
      const all = [nameOf(item), ...Object.values(item.attributes)].join("\n").toLowerCase();
      return words.every((word) => all.includes(word));
    });
  });
  const current = computed(() => found.get().find(({ path }) => path === picked.get()) ?? null);

  let holds = 0;
  let told = Promise.resolve();
  const tell = (on: boolean) => {
    const to = secrets;
    told = told.then(() => to?.keepPrivate(on));
    return told;
  };
  /** Nobody sees this from another computer until it is let go. */
  const keepPrivate = async () => {
    const kept = holds++ ? told : tell(true);
    let held = true;
    await kept;
    return () => {
      if (!held) return;
      held = false;
      if (--holds === 0) void tell(false);
    };
  };
  let showNoMore = () => {};

  const hide = () => {
    clearTimeout(hiding);
    shown.set(null);
    showNoMore();
  };
  /** Says what was done, for as long as it takes effect. */
  const say = (text: string) => {
    clearTimeout(quiet);
    status.set(text);
    quiet = setTimeout(() => {
      status.set("");
    }, COPIED_SECONDS * 1000);
  };
  const open = () => {
    if (!secrets) throw new Error("There is no password keyring.");
    return secrets;
  };
  const chosen = () => {
    const item = current.get();
    if (!item) throw new Error("No password is chosen.");
    return item;
  };

  /** Reads all of it again. The last one asked for is the one that counts. */
  async function refresh(): Promise<void> {
    const mine = ++turn;
    try {
      const from = open();
      const all = await from.collections();
      const held = await Promise.all(
        all.filter(({ locked }) => !locked).map(({ path }) => from.items(path)),
      );
      const takes = await from.takesPasswords();
      if (mine !== turn) return;
      batch(() => {
        missing.set(all.length ? "" : "No program has saved a password yet.");
        takesPasswords.set(takes);
        // The session's own is always there, and most often empty.
        keyrings.set(all.filter(({ temporary, size }) => !temporary || size > 0));
        items.set(held.flat().sort((a, b) => nameOf(a).localeCompare(nameOf(b))));
      });
      if (!current.get()) hide();
    } catch (error) {
      if (mine !== turn || over.signal.aborted) return;
      console.warn("[secrets] the keyring cannot be read:", String(error));
      batch(() => {
        missing.set("No password keyring is running. Programs cannot save passwords.");
        keyrings.set([]);
        items.set([]);
      });
      hide();
    }
  }

  const { host } = options;
  if (!host) missing.set("There is no password keyring on this computer.");
  else
    host
      .open(() => void refresh())
      .then(
        (opened) => {
          if (over.signal.aborted) {
            opened.dispose();
            return;
          }
          secrets = opened;
          return refresh();
        },
        (error: unknown) => {
          missing.set(`The password keyring cannot be reached. ${errorText(error)}`);
        },
      );

  /** Reads the chosen one's secret, and wipes it after `use`. */
  async function withSecret<T>(use: (secret: Secret) => T | Promise<T>): Promise<T> {
    if (!trusted()) throw new Error("The login password was not given.");
    const secret = await open().read(chosen().path);
    try {
      return await use(secret);
    } finally {
      secret.value.fill(0);
    }
  }

  /** Gives the login password: "" when it is right, or what is wrong. */
  async function trust(password: string): Promise<string> {
    // PAM takes its time over a wrong one.
    say("Checking the password…");
    const { right, message } = await open()
      .checkLogin(password, over.signal)
      .finally(() => {
        say("");
      });
    if (!right) return message || "That is not your login password.";
    trustedAt = { clock: Date.now(), run: performance.now() };
    return "";
  }

  return {
    keyrings,
    missing,
    takesPasswords,
    query,
    found,
    current,
    shown,
    status,
    pick(path: string | null) {
      if (path === picked.get()) return;
      hide();
      picked.set(path);
    },
    /** Whether a password may be shown without asking for the login's. */
    trusted,
    trust,
    keepPrivate,
    async show() {
      const { path } = chosen();
      const next = await withSecret((secret) => ({
        text: secretText(secret),
        bytes: secret.value.length,
      }));
      const letGo = await keepPrivate();
      // Another was chosen while it was read.
      if (current.get()?.path !== path || over.signal.aborted) {
        letGo();
        return;
      }
      hide();
      showNoMore = letGo;
      shown.set(next);
      hiding = setTimeout(hide, SHOWN_MS);
    },
    hide,
    async copy() {
      const name = nameOf(chosen());
      const text = await withSecret(secretText);
      if (text === null) throw new Error("This one is not text, so it cannot be copied.");
      if (!(await options.copy(text))) throw new Error("The clipboard did not take it.");
      // It is the panel's own to take back, and goes with the panel. Yore's
      // desktop clears it too, should the panel not answer. Another desktop may
      // keep a copy of its own (GNOME's does), and nobody can take that back.
      clearTimeout(forgetting);
      forgetting = setTimeout(takeBack, seconds * 1000);
      const cleared = await open().forgetCopied(seconds);
      say(
        cleared
          ? `Copied “${name}”. The clipboard forgets it in ${String(seconds)} seconds.`
          : `Copied “${name}”. It goes in ${String(seconds)} seconds, unless this desktop keeps a copy.`,
      );
    },
    async rename(label: string) {
      await open().rename(chosen().path, label);
      await refresh();
    },
    async remove() {
      const item = chosen();
      if (await open().remove(item.path)) say(`Removed “${nameOf(item)}”.`);
      await refresh();
    },
    async lock(paths?: readonly string[]) {
      trustedAt = null;
      hide();
      const locked = keyrings.get().filter(({ temporary }) => !temporary);
      await open().lock(paths ?? locked.map(({ path }) => path));
      say("");
      await refresh();
    },
    /** Has the keyring ask for its password itself. */
    async unlock(path: string) {
      await open().unlock([path]);
      await refresh();
    },
    /** "" when that was its password, or what is wrong. */
    async unlockWith(path: string, password: string): Promise<string> {
      const bytes = new TextEncoder().encode(password);
      const right = await open()
        .unlockWith(path, bytes)
        .finally(() => bytes.fill(0));
      await refresh();
      return right ? "" : "That is not the keyring’s password.";
    },
    /** A keyring has to be locked to find out whether `from` is right, so a
     *  typing error would lock it. The one that logging in unlocks most often
     *  has the login's password: that is asked first, unless they differ. */
    async changePassword(
      path: string,
      from: string,
      to: string,
      differs = false,
    ): Promise<PasswordChange> {
      const ring = keyrings.get().find((each) => each.path === path);
      if (ring?.isDefault && !ring.locked && !differs) {
        const wrong = await trust(from);
        if (wrong) return { wrong, notLogin: true };
      }
      const bytes = [from, to].map((each) => new TextEncoder().encode(each));
      const [old = new Uint8Array(), next = new Uint8Array()] = bytes;
      const problem = await open()
        .changePassword(path, old, next)
        .finally(() => {
          for (const each of bytes) each.fill(0);
        });
      if (!problem) say("The keyring has its new password.");
      await refresh();
      return { wrong: problem };
    },
    dispose() {
      over.abort();
      turn++;
      hide();
      clearTimeout(quiet);
      if (forgetting !== undefined) takeBack();
      clearTimeout(forgetting);
      secrets?.dispose();
      secrets = null;
    },
  };
}
