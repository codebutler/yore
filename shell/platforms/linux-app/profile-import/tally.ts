// What bringing an archive came to, in sentences for whoever brought it.
import type {
  ProfileImportChoices,
  ProfileImportReport,
} from "../../../../sdk/system/profile-migration.ts";
import type { SetAside, Unbrought } from "./places.ts";

const some = (count: number, one: string, more = `${one}s`) =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : more}`;
const isOrAre = (count: number, one: string, more: string) => (count === 1 ? one : more);

/** What is said of what stays in the archive. */
const WHY: Readonly<Record<Unbrought, (files: number) => string>> = {
  trash: (files) => `What was in the Trash (${some(files, "file")}).`,
  packages: () => "Installed packages. Install them here in Settings ▸ Packages.",
  machines: () => "The disks of the systems that ran in the browser: Linux, and Mac OS X.",
  desktop: () => "What was pinned to the taskbar, and what opened at the start.",
  network: () => "What the other desktop shared with neighbors, and its virtual network.",
  sync: () =>
    "Which folders are synced. Join them here in Settings ▸ Sync; this computer is another of your devices.",
  browsing: () => "Surf’s browsing data.",
  links: (files) =>
    `${some(files, "alias", "aliases")}, which ${isOrAre(files, "leads", "lead")} to places on the other desktop.`,
};

/** Less than this in a part of the archive is its frame only. */
const EMPTY_PART_BYTES = 1000;

/** Why some of its files are not in their places, and how they would be. */
const WAITS = {
  // Not said: all of them are in their places.
  own: "",
  said: "Someone may have changed them. Check them before you move them: other people or programs could use them.",
  others:
    "They may not be yours. To bring them in, import the profile again as its user, with its passphrase.",
  unsigned:
    "They may not be yours. To bring them in, export the profile again with the newest Yore. If you can't, import it again as its user, with its passphrase and its letters.",
};

export class Tally {
  readonly #documents = new Map<string, number>();
  readonly #apps = new Map<string, number>();
  readonly #left = new Map<Unbrought, number>();
  readonly #failed: string[] = [];
  /** Files that were here already. */
  same = 0;
  /** Files that got a number after their name. */
  numbered = 0;
  /** Files of apps there were two of. */
  aside = 0;
  /** Files with something in them that only somebody else can open. */
  closed = 0;
  versions = 0;
  versionsLost = 0;
  settings = 0;
  settingsLeft = 0;
  rows = 0;
  /** How many files were set aside, by the folder they were in: what may be a
   *  program, and what is only for the user's own profile to say. */
  readonly #aside = new Map<string, number>();
  readonly #unproven = new Map<string, number>();
  readonly #synced = new Map<string, number>();
  buddies = 0;
  buddiesLeft: readonly string[] = [];
  /** Who the user became. */
  became: string | null = null;

  document(folder: string): void {
    this.#documents.set(folder, (this.#documents.get(folder) ?? 0) + 1);
  }
  app(name: string): void {
    this.#apps.set(name, (this.#apps.get(name) ?? 0) + 1);
  }
  setAside(from: string, why: SetAside): void {
    const to = { program: this.#aside, unproven: this.#unproven, synced: this.#synced }[why];
    to.set(from, (to.get(from) ?? 0) + 1);
  }
  left(why: Unbrought): void {
    this.#left.set(why, (this.#left.get(why) ?? 0) + 1);
  }
  failed(path: string, why: string): void {
    this.#failed.push(`${path}: ${why}`);
  }

  report(
    choices: ProfileImportChoices,
    about: {
      /** Whose the archive is: signed by the user, signed by somebody else, or
       *  signed by nobody (an older Yore), and then said by the user to be
       *  theirs or not. */
      readonly proof: "own" | "said" | "others" | "unsigned";
      /** Whether the passphrase of its keys was given. */
      readonly hadKeys: boolean;
      /** Where what there were two of is, as the user reads it. */
      readonly beside: string;
      /** The folders the browser had been let into. */
      readonly folders: readonly string[];
      /** The bytes of the archive's other parts. */
      readonly parts: ReadonlyMap<string, number>;
    },
  ): ProfileImportReport {
    const brought: string[] = [];
    const beside: string[] = [];
    const left: string[] = [];
    const isTheirs = about.proof === "own" || about.proof === "said";
    if (this.became !== null) brought.push(`You are ${this.became} on this computer now.`);
    else if (isTheirs) brought.push("You are still the same user.");
    for (const [folder, count] of this.#documents)
      brought.push(`${some(count, "file")} in ${folder}.`);
    if (this.versions) brought.push(`${some(this.versions, "older version")} of files.`);
    if (this.#apps.size) {
      const names = [...this.#apps].map(([app, count]) => `${app} (${some(count, "file")})`);
      brought.push(`What apps kept: ${names.join(", ")}.`);
    }
    if (this.settings) brought.push(`${some(this.settings, "setting")}.`);
    if (this.buddies) brought.push(`${some(this.buddies, "buddy", "buddies")} in Buzz.`);
    if (this.rows) brought.push(`${some(this.rows, "record")} of chats and posts.`);
    if (this.same)
      brought.push(`${some(this.same, "file")} ${isOrAre(this.same, "was", "were")} here already.`);

    const list = (folders: ReadonlyMap<string, number>) => ({
      files: [...folders.values()].reduce((all, one) => all + one, 0),
      named: [...folders.keys()].slice(0, 8).join(", ") + (folders.size > 8 ? " and others" : ""),
    });
    if (this.#unproven.size) {
      const { files, named } = list(this.#unproven);
      beside.push(
        `${some(files, "file")} from ${named} ${isOrAre(files, "is", "are")} in ${about.beside}/Set Aside. ${WAITS[about.proof]}`,
      );
    }
    if (this.#synced.size) {
      const { files, named } = list(this.#synced);
      beside.push(
        `${some(files, "file")} from ${named} ${isOrAre(files, "is", "are")} in ${about.beside}/Set Aside. Join their folders in Settings ▸ Sync to get them back.`,
      );
    }
    if (this.#aside.size) {
      const { files, named } = list(this.#aside);
      beside.push(
        `${some(files, "file")} from ${named} ${isOrAre(files, "is", "are")} in ${about.beside}/Set Aside, because ${isOrAre(files, "it", "they")} could be programs. Nothing there starts by itself. Open or move only what you know.`,
      );
    }
    if (this.closed) {
      const files = some(this.closed, "letter or event", "letters and events");
      beside.push(
        about.hadKeys
          ? `${files} can’t be opened: ${isOrAre(this.closed, "it belongs", "they belong")} to another user.`
          : `${files} can’t be opened without the profile’s passphrase. Import the profile again and enter it.`,
      );
    }
    if (this.numbered)
      beside.push(
        `${some(this.numbered, "file")} got a number after the name, because the name was taken.`,
      );
    if (this.aside)
      beside.push(
        `${some(this.aside, "file")} of apps ${isOrAre(this.aside, "was", "were")} on both. ${
          choices.prefer === "archive" ? "This computer’s are" : "The profile’s are"
        } in ${about.beside}.`,
      );

    if (this.versionsLost)
      left.push(
        `${some(this.versionsLost, "older version")}: too large, of a key or of a file you already had, or no room for them.`,
      );
    if (this.settingsLeft)
      left.push(
        `${some(this.settingsLeft, "setting")} that belong to the other computer, such as its lock, network and permissions. Set those you need here.`,
      );
    for (const [why, count] of this.#left) left.push(WHY[why](count));
    if (about.folders.length)
      left.push(
        `Folders the browser had been let into (${about.folders.join(", ")}). Here you can open them in Filer.`,
      );
    const has = (part: string) => (about.parts.get(part) ?? 0) > EMPTY_PART_BYTES;
    if (has("linux-disk") && !this.#left.has("machines")) left.push(WHY.machines(0));
    if (has("local-media"))
      left.push("Pictures for posts that were only ever kept in the browser.");
    if (has("ndk-cache")) left.push("Posts saved for reading offline. Chirp gets them again.");
    if (!choices.documents) left.push("Your documents, as you chose.");
    if (!choices.apps) left.push("What apps kept, and the settings, as you chose.");
    if (this.buddiesLeft.length)
      left.push(
        `Buddies: ${this.buddiesLeft.slice(0, 20).join(", ")}${this.buddiesLeft.length > 20 ? " and others" : ""}. Add those you know in Buzz.`,
      );
    if (!isTheirs && choices.apps) left.push("Chats and posts. They belong to the profile’s user.");
    if (!isTheirs && this.became === null) left.push("The profile’s user. You are who you were.");
    const [first, ...more] = this.#failed;
    if (first !== undefined) {
      console.warn("[profile-import] not written:", this.#failed);
      left.push(
        `${some(more.length + 1, "file")} could not be saved. ${first}${more.length ? ", and others" : ""}`,
      );
    }
    const needsRestart = this.became !== null || this.settings + this.rows + this.buddies > 0;
    return { brought, beside, left, needsRestart };
  }
}
