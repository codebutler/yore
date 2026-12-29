// What the Bring a Profile panel does (Linux): the archive that was chosen,
// what of it the user wants, and what became of it.
import { computed, signal } from "../../sdk/std/signal.ts";
import {
  profileImporter,
  type EarlierIdentity,
  type ProfileArchive,
  type ProfileArchiveContents,
  type ProfileArchiveIdentity,
  type ProfileExportProgress,
  type ProfileImporter,
  type ProfileImportReport,
} from "../../sdk/system/profile-migration.ts";

/** Where the panel is: nothing chosen, an archive that is being read, one that
 *  is open, one that is being brought, or what became of it. */
export type ImportStage = "none" | "reading" | "open" | "bringing" | "done";

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
}

const many = (count: number, one: string) =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : `${one}s`}`;

/** What an archive holds, in lines. */
export function describeContents(contents: ProfileArchiveContents) {
  const { documents, apps, settings } = contents;
  return {
    from: `Exported from ${contents.origin} on ${new Date(contents.exportedAt).toLocaleDateString()}.`,
    documents: `Documents: ${many(documents.files, "file")}, ${formatBytes(documents.bytes)}, ${many(documents.versions, "older version")}`,
    apps: `What apps keep: ${many(apps.files, "file")}, ${formatBytes(apps.bytes)}, and ${many(settings, "setting")}`,
  };
}

export function createProfileImport(importer: ProfileImporter) {
  const stage = signal<ImportStage>("none");
  const progress = signal<ProfileExportProgress | null>(null);
  const error = signal<string | null>(null);
  const contents = signal<ProfileArchiveContents | null>(null);
  const report = signal<ProfileImportReport | null>(null);
  const earlier = signal<readonly EarlierIdentity[]>([]);
  const documents = signal(true);
  const apps = signal(true);
  const keepOurs = signal(true);
  const beThem = signal(false);
  const passphrase = signal("");
  /** Its letters and chats though nobody signed it. */
  const letters = signal(false);
  /** Whose the archive is, once the passphrase was right. */
  const owner = signal<ProfileArchiveIdentity | null>(null);
  const checking = signal(false);
  let archive: ProfileArchive | null = null;

  const tell = (now: ProfileExportProgress) => {
    progress.set(now);
  };

  /** What was chosen for one archive says nothing about another. */
  function forget(): void {
    passphrase.set("");
    owner.set(null);
    beThem.set(false);
    letters.set(false);
  }

  async function refresh(): Promise<void> {
    earlier.set(await importer.earlierIdentities());
  }

  async function open(path: string): Promise<void> {
    if (stage.get() === "reading" || stage.get() === "bringing") return;
    archive = null;
    contents.set(null);
    report.set(null);
    error.set(null);
    forget();
    stage.set("reading");
    try {
      archive = await importer.open(path, tell);
      contents.set(archive.contents);
      stage.set("open");
    } catch (reason) {
      error.set(reasonOf(reason));
      stage.set("none");
    } finally {
      progress.set(null);
    }
  }

  /** Opens the archive's keys, to show whose they are. */
  async function unlock(): Promise<void> {
    if (!archive || checking.get() || !passphrase.get()) return;
    const asked = archive;
    const said = passphrase.get();
    /** Another archive or passphrase may have come meanwhile. */
    const isStill = () => archive === asked && passphrase.get() === said;
    checking.set(true);
    error.set(null);
    try {
      const who = await asked.identity(said);
      if (isStill()) owner.set(who);
    } catch (reason) {
      if (!isStill()) return;
      owner.set(null);
      error.set(reasonOf(reason));
    } finally {
      checking.set(false);
    }
  }

  const canBring = computed(
    () =>
      stage.get() === "open" &&
      (documents.get() || apps.get() || beThem.get()) &&
      (!beThem.get() || owner.get() !== null),
  );

  /** Whether the archive is proven to be the user's, or theirs to be. */
  const isOwn = computed(() => {
    const signed = contents.get()?.signed;
    return signed === "user" || (signed === "other" && beThem.get());
  });

  /** Whether the user can say that its letters are theirs, though nobody signed
   *  it: they opened its keys, and are its user or choose to be. */
  const canTakeLetters = computed(() => {
    const who = owner.get();
    return (
      contents.get()?.signed === "nobody" &&
      apps.get() &&
      who !== null &&
      (who.isOurs || beThem.get())
    );
  });

  /** `buddies`: take its buddies though nothing shows that it is the user's. */
  async function bring(buddies: boolean): Promise<void> {
    if (!archive || !canBring.get()) return;
    error.set(null);
    stage.set("bringing");
    try {
      report.set(
        await archive.bring(
          {
            passphrase: owner.get() ? passphrase.get() : null,
            become: beThem.get(),
            letters: letters.get() && canTakeLetters.get(),
            buddies,
            documents: documents.get(),
            apps: apps.get(),
            prefer: keepOurs.get() ? "computer" : "archive",
          },
          tell,
        ),
      );
      forget();
      archive = null;
      stage.set("done");
      await refresh();
    } catch (reason) {
      error.set(reasonOf(reason));
      stage.set("open");
    } finally {
      progress.set(null);
    }
  }

  /** Makes the user one they were before. */
  async function useAgain(pubkey: string): Promise<boolean> {
    error.set(null);
    try {
      await importer.useIdentity(pubkey);
      await refresh();
      return true;
    } catch (reason) {
      error.set(reasonOf(reason));
      return false;
    }
  }

  async function restart(): Promise<void> {
    try {
      await importer.restart();
    } catch (reason) {
      error.set(`Yore could not be restarted: ${reasonOf(reason)}. Log off and on again.`);
    }
  }

  return {
    stage,
    progress,
    error,
    contents,
    report,
    earlier,
    documents,
    apps,
    keepOurs,
    beThem,
    letters,
    canTakeLetters,
    passphrase,
    checking,
    owner,
    canBring,
    isOwn,
    /** A passphrase that is typed anew has opened nothing yet. */
    setPassphrase(value: string) {
      passphrase.set(value);
      owner.set(null);
      beThem.set(false);
      letters.set(false);
    },
    /** What was said as its user is not said by who the user is here. */
    setBeThem(on: boolean) {
      beThem.set(on);
      letters.set(false);
    },
    refresh,
    open,
    unlock,
    bring,
    useAgain,
    restart,
  };
}

/** The panel's state where this computer brings profiles, else null. */
export function hostProfileImport(): ReturnType<typeof createProfileImport> | null {
  const importer = profileImporter();
  return importer && createProfileImport(importer);
}
