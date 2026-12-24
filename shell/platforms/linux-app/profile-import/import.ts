// Brings what a browser's profile archive holds to a computer whose files are
// real: documents with their versions, what apps keep and the settings, and who
// the user is, each if they want it. The archive is read twice: to see that it
// is whole and what is in it, and to bring it. Nothing that is here is written
// over or deleted, and what the archive may bring is settled by the rule at the
// top of places.ts and settings.ts. If it is cut off, what was brought stays, and doing it again
// brings the rest.
import type { ProfileBundleHeader } from "../../../../sdk/platform/profile-bundle.ts";
import { validateProfileStorage } from "../../../../sdk/platform/profile-transfer.ts";
import type { RealFileOperations } from "../../../../sdk/platform/real-files.ts";
import type { ServiceStorageHost } from "../../../../sdk/platform/service-storage-host.ts";
import type { KeyValueStorage } from "../../../../sdk/platform/storage-host.ts";
import type { BroughtVersion } from "../../../../sdk/system/files/internal/real-file-versions.ts";
import { contentBlob } from "../../../../sdk/system/files/internal/record-content.ts";
import type { IdentityPersistence } from "../../../../sdk/system/identity/internal/identity-persistence.ts";
import { openIdentityTransfer } from "../../../../sdk/system/identity/internal/identity-transfer.ts";
import type {
  ProfileArchive,
  ProfileArchiveContents,
  ProfileExportProgress,
  ProfileImportChoices,
} from "../../../../sdk/system/profile-migration.ts";
import { profileBundleSigner } from "../../../../sdk/system/profile-migration/internal/bundle-signature.ts";
import { readArchive, type ArchiveEnd } from "./archive.ts";
import {
  appOf,
  placeOf,
  realName,
  type ArchivedItem,
  type RealPlaces,
  type Whose,
} from "./places.ts";
import { moveBeside, putFile } from "./put.ts";
import { sealedFor } from "./sealed.ts";
import {
  appsWithRows,
  bringBuddies,
  bringRows,
  bringSettings,
  buddiesIn,
  type ArchivedBuddy,
} from "./settings.ts";
import { realPlaces, settling } from "./settled.ts";
import { Tally } from "./tally.ts";

type SettingsStore = Pick<KeyValueStorage, "get" | "set">;

export interface ProfileImportTo {
  readonly files: RealFileOperations;
  readonly identity: IdentityPersistence;
  readonly services: ServiceStorageHost;
  /** The preferences all apps share. */
  readonly settings: SettingsStore;
  /** The savers there are here. */
  readonly savers: () => readonly string[];
  /** Opens the apps' own settings. */
  readonly appSettings: () => SettingsStore & { close(): void };
  readonly places: RealPlaces;
  /** Keeps an older version of the file at `path`; false when it could not. */
  readonly keepVersion: (path: string, version: BroughtVersion) => Promise<boolean>;
  /** The names of those of `apps` that run now. */
  readonly running: (apps: readonly string[]) => Promise<readonly string[]>;
}

type Tell = (progress: ProfileExportProgress) => void;

const CHUNK = 1024 * 1024;
/** What must stay free beside what is brought. */
const SPARE_BYTES = 512 * 1024 * 1024;

/** More than any profile has: an archive may be anybody's. */
const MOST = {
  items: 500_000,
  versions: 2_000_000,
  /** One file, which is in memory while it is written. */
  fileBytes: 1024 ** 3,
  /** Preferences and services' rows, which are one text. */
  storageBytes: 512 * 1024 * 1024,
};

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function* bytesOf(blob: Blob): AsyncGenerator<Uint8Array> {
  for (let at = 0; at < blob.size; at += CHUNK)
    yield new Uint8Array(await blob.slice(at, at + CHUNK).arrayBuffer());
}

type Row = Readonly<Record<string, unknown>>;
const isRow = (value: unknown): value is Row => typeof value === "object" && value !== null;
const text = (value: unknown) => (typeof value === "string" ? value : "");
const amount = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;

/** Home itself has no parent, and is no item. */
const isInHome = (item: ArchivedItem) => item.parentId !== null;

function itemOf(value: unknown): ArchivedItem {
  const id = isRow(value) ? text(value["id"]) : "";
  if (!isRow(value) || !id) throw new TypeError("a file in it has no id");
  const { parentId } = value;
  return {
    id,
    parentId: typeof parentId === "string" ? parentId : null,
    name: text(value["name"]),
    type: text(value["type"]),
    mime: text(value["mime"]),
  };
}

/** The content of a stored file, whichever way its record has it. */
function contentIn(value: Row): Blob {
  const { blob, blobs, body } = value;
  if (Array.isArray(blobs)) {
    const parts = blobs.filter((part): part is Blob => part instanceof Blob);
    if (parts.length === blobs.length) return new Blob(parts);
  }
  return contentBlob({
    ...(blob instanceof Blob ? { blob } : {}),
    ...(typeof body === "string" ? { body } : {}),
    mime: text(value["mime"]),
    type: text(value["type"]),
    name: text(value["name"]),
  });
}
const bytesIn = async (value: Row) => new Uint8Array(await contentIn(value).arrayBuffer());

interface Seen {
  readonly header: ProfileBundleHeader;
  readonly items: ReadonlyMap<string, ArchivedItem>;
  readonly storage: Awaited<ReturnType<typeof validateProfileStorage>>;
  /** The keys, encrypted. */
  readonly envelope: string;
  /** Its last line: the hash of all of it, and who signed that. */
  readonly end: ArchiveEnd;
  /** The bytes of what is not taken from it. */
  readonly parts: ReadonlyMap<string, number>;
  readonly contents: Omit<ProfileArchiveContents, "signed">;
  /** The apps that kept something. */
  readonly apps: readonly string[];
  readonly buddies: readonly ArchivedBuddy[];
}

/** Reads the archive through and brings nothing. */
async function look(
  blob: Blob,
  places: RealPlaces,
  progress: (bytes: number) => void,
): Promise<Seen> {
  const items = new Map<string, ArchivedItem>();
  const sizes = new Map<string, number>();
  const versions = new Map<string, number>();
  const parts = new Map<string, number>();
  let older = 0;
  const got: { header?: ProfileBundleHeader; storage?: Seen["storage"]; envelope?: string } = {};
  const end = await readArchive(bytesOf(blob), {
    progress,
    most: MOST,
    header(header) {
      got.header = header;
    },
    async storage(json) {
      got.storage = await validateProfileStorage(JSON.parse(json));
    },
    identity(envelope) {
      got.envelope = envelope;
    },
    file(entry) {
      if (entry.kind === "record") {
        const item = itemOf(entry.value);
        if (items.size >= MOST.items) throw new TypeError("it has more files than a profile has");
        if (items.has(item.id)) throw new TypeError("two files in it are one");
        items.set(item.id, item);
        if (item.type !== "folder" && isRow(entry.value))
          sizes.set(item.id, contentIn(entry.value).size);
      } else if (entry.kind === "version" && isRow(entry.value)) {
        const id = text(entry.value["recordId"]);
        if (++older > MOST.versions) throw new TypeError("it has more versions than a profile has");
        versions.set(id, (versions.get(id) ?? 0) + 1);
      }
    },
    rest(section, bytes) {
      parts.set(section, bytes);
    },
  });
  const { header, storage, envelope } = got;
  if (!header || !storage || envelope === undefined) throw new TypeError("it has parts missing");
  const documents = { files: 0, bytes: 0, versions: 0 };
  const apps = { files: 0, bytes: 0 };
  const ids = new Set<string>();
  for (const item of items.values()) {
    if (item.type === "folder" || !isInHome(item)) continue;
    const place = placeOf(item, items, places, "own");
    const bytes = sizes.get(item.id) ?? 0;
    if (place.kind === "document" || (place.kind === "aside" && !place.apps)) {
      documents.files++;
      documents.bytes += bytes;
      documents.versions += versions.get(item.id) ?? 0;
    } else if (place.kind !== "left") {
      apps.files++;
      apps.bytes += bytes;
      if (place.kind === "app") ids.add(place.app);
    }
  }
  for (const app of appsWithRows(storage.databases)) ids.add(app);
  const buddies = buddiesIn(storage.databases);
  const contents = {
    exportedAt: header.exportedAt,
    origin: header.origin,
    documents,
    apps,
    settings: storage.settings.length,
    buddies: buddies.map(({ name }) => name),
  };
  return { header, items, storage, envelope, end, parts, contents, apps: [...ids], buddies };
}

export async function openProfileArchive(
  path: string,
  to: ProfileImportTo,
  onProgress?: Tell,
): Promise<ProfileArchive> {
  const { files } = to;
  const places = await realPlaces(files, to.places);
  const known = await files.stat(path);
  if (known?.kind !== "file") throw new Error(`There is no file ${path}.`);
  const blob = files.openBlob
    ? await files.openBlob(path, "")
    : new Blob([(await files.read(path)).slice()]);
  const telling = (step: string, tell?: Tell) => (bytes: number) => {
    // (What is in it takes three quarters of the file's size.)
    tell?.({ step, fraction: Math.min(0.99, bytes / (blob.size * 0.75)) });
  };
  const seen = await look(blob, places, telling("Reading the profile…", onProgress)).catch(
    (error: unknown) => {
      throw new Error(`This profile is damaged or incomplete: ${message(error)}`, { cause: error });
    },
  );
  /** Whose word it is that all of it is as it was exported; null where it is
   *  nobody's, since an older Yore signed none. */
  const signer = await profileBundleSigner(seen.end);
  const here = (await to.identity.getIdentity())?.nostrPubkey;
  const keysOf = async (passphrase: string) => {
    const { identity } = await openIdentityTransfer(seen.envelope, passphrase).catch(
      (error: unknown) => {
        throw new Error("Wrong passphrase.", { cause: error });
      },
    );
    if (signer !== null && signer !== identity.nostrPubkey)
      throw new Error("The keys in this profile don’t match its signature. Don’t use it.");
    return identity;
  };
  /** A path as the user reads it: from their home folder on. */
  const shown = (real: string) =>
    real.startsWith(`${places.home}/`) ? real.slice(places.home.length + 1) : real;

  /** The folder of the user's that a document went to. */
  const folderShown = (real: string) => {
    const at = shown(real);
    if (at.startsWith("/")) return at.slice(0, at.lastIndexOf("/"));
    return at.includes("/") ? at.slice(0, at.indexOf("/")) : "your home folder";
  };

  /** For what would not end up where it seems to. */
  const elsewhere = (real: string) =>
    `${places.beside}/Set Aside/${shown(real).replace(/^\/+/, "")}`;

  /** Puts a file of an app where the app looks for it. Another one there stays
   *  the app's, or goes beside, as was chosen. */
  async function putData(
    place: { readonly app: string; readonly rest: string; readonly path: string },
    bytes: Uint8Array,
    modifiedAt: number,
    { prefer }: ProfileImportChoices,
    tally: Tally,
  ): Promise<string> {
    const there = await files.stat(place.path);
    const differs =
      there !== null &&
      (there.kind !== "file" ||
        there.link?.broken !== undefined ||
        there.size !== bytes.length ||
        Buffer.compare(await files.read(place.path), bytes) !== 0);
    let target = place.path;
    /** Where this computer's went. */
    let ours: string | null = null;
    if (differs) {
      tally.aside++;
      const inApp = `${place.app}/${place.rest}`;
      if (prefer === "archive")
        ours = await moveBeside(files, place.path, `${places.beside}/From This Computer/${inApp}`);
      else target = `${places.beside}/From the Profile/${inApp}`;
    }
    const put = await putFile(files, target, bytes, modifiedAt).catch(async (error: unknown) => {
      // The app is not left with neither.
      if (ours) await files.move(ours, place.path, { acrossVolumes: true }).catch(() => {});
      throw error;
    });
    if (put.how === "same") tally.same++;
    else if (target === place.path) tally.app(place.app);
    return put.path;
  }

  async function bringFiles(
    choices: ProfileImportChoices,
    whose: Whose,
    keys: {
      /** Of who the user is once it is brought. */
      readonly to: Uint8Array | null;
      /** Of the profile, where its passphrase was given. */
      readonly by: Uint8Array | null;
    },
    tally: Tally,
    progress: (bytes: number) => void,
  ): Promise<void> {
    /** Where each file of the archive is now, for its versions. */
    const where = new Map<string, string>();
    const settles = await settling(files, places, whose === "own");

    const bringItem = async (item: ArchivedItem, value: Row) => {
      const place = placeOf(item, seen.items, places, whose);
      if (place.kind === "left") {
        if (item.type !== "folder") tally.left(place.why);
        return;
      }
      const isApps = place.kind === "app" || (place.kind === "aside" && place.apps);
      if (isApps ? !choices.apps : !choices.documents) return;
      try {
        if (item.type === "folder") {
          if (
            place.kind === "document" &&
            (await settles(place)) &&
            !(await files.stat(place.path))
          )
            await files.mkdir(place.path, true);
          return;
        }
        const { bytes, closed } = await sealedFor(
          appOf(item, seen.items),
          await bytesIn(value),
          keys.to,
          keys.by,
        );
        if (closed) tally.closed++;
        const modifiedAt = amount(value["modifiedAt"]);
        if (place.kind === "aside" || !(await settles(place))) {
          const at = place.kind === "aside" ? place.path : elsewhere(place.path);
          const put = await putFile(files, at, bytes, modifiedAt);
          where.set(item.id, put.path);
          if (put.how === "same") tally.same++;
          else
            tally.setAside(
              place.kind === "aside" ? place.from : folderShown(place.path),
              place.kind === "aside" ? place.why : "program",
            );
          return;
        }
        if (place.kind === "app") {
          where.set(item.id, await putData(place, bytes, modifiedAt, choices, tally));
          return;
        }
        const put = await putFile(files, place.path, bytes, modifiedAt);
        // What there is of a file's history here is not crowded out by a stranger's.
        if (whose === "own" || put.how !== "same") where.set(item.id, put.path);
        if (put.how === "same") tally.same++;
        else tally.document(folderShown(place.path));
        if (put.how === "beside") tally.numbered++;
      } catch (error) {
        const code = (error as { code?: unknown } | null)?.code;
        // With no space nothing more can come.
        if (code === "ENOSPC" || code === "EDQUOT") throw error;
        tally.failed(shown(place.path), message(error));
      }
    };

    const bringVersion = async (value: Row) => {
      const file = where.get(text(value["recordId"]));
      const { snapshot } = value;
      if (file === undefined || !isRow(snapshot)) return;
      const item = seen.items.get(text(value["recordId"]));
      const { bytes } = await sealedFor(
        item ? appOf(item, seen.items) : null,
        await bytesIn(snapshot),
        keys.to,
        keys.by,
      );
      const kept = await to
        .keepVersion(file, {
          ts: amount(value["ts"]),
          name: realName(text(snapshot["name"]), text(snapshot["mime"])),
          reason: text(value["reason"]) || "burst",
          label: text(value["label"]) || null,
          bytes,
        })
        .catch(() => false);
      if (kept) tally.versions++;
      else tally.versionsLost++;
    };

    const end = await readArchive(bytesOf(blob), {
      progress,
      most: MOST,
      async file(entry) {
        if ((entry.kind !== "record" && entry.kind !== "version") || !isRow(entry.value)) return;
        if (entry.kind === "version") return bringVersion(entry.value);
        const item = seen.items.get(text(entry.value["id"]));
        if (item && isInHome(item)) await bringItem(item, entry.value);
      },
    });
    // What speaks for the user comes after this, and as it was read first.
    if (end.sha256 !== seen.end.sha256)
      throw new Error(
        "The profile changed during the import. Check the files that came, then open it again.",
      );
  }

  async function bring(choices: ProfileImportChoices, tell?: Tell) {
    const now = await files.stat(path);
    if (now?.size !== known?.size || now?.modifiedAt !== known?.modifiedAt)
      throw new Error("The profile changed. Open it again.");
    // The keys first: whoever gave a wrong passphrase has brought nothing yet.
    const theirs = choices.passphrase === null ? null : await keysOf(choices.passphrase);
    const ours = await to.identity.getIdentity();
    const isOurs = theirs !== null && ours?.nostrPubkey === theirs.nostrPubkey;
    const becomes = theirs !== null && !isOurs && choices.become;
    if (becomes && !to.identity.replaceIdentity)
      throw new Error("This computer keeps nobody else’s identity.");
    if (choices.apps) {
      const running = await to.running(seen.apps);
      if (running.length) throw new Error(`Quit ${running.join(", ")} first.`);
    }
    const { documents, apps } = seen.contents;
    const needed =
      (choices.documents ? documents.bytes : 0) + (choices.apps ? apps.bytes : 0) + SPARE_BYTES;
    const free = (await files.space?.(places.home))?.free;
    if (free !== undefined && free < needed)
      throw new Error(
        `Not enough disk space. Free up ${String(Math.ceil((needed - free) / 1e6))} MB.`,
      );

    /** The key that signed it, if that is who the user is or is to be. The
     *  passphrase shows only whose keys are in it: they may have been put
     *  beside anything. */
    const own =
      signer !== null &&
      (signer === ours?.nostrPubkey || (becomes && signer === theirs.nostrPubkey))
        ? signer
        : null;
    /** Whose letters, chats and posts they are. One of an older Yore nobody
     *  signed: there the user's word is all there is, and it is asked for. */
    const letters =
      own ??
      (signer === null && choices.letters && theirs !== null && (isOurs || becomes)
        ? theirs.nostrPubkey
        : null);
    const whose: Whose = own !== null ? "own" : letters !== null ? "said" : "unproven";
    const tally = new Tally();
    if (choices.documents || choices.apps)
      await bringFiles(
        choices,
        whose,
        {
          to: (becomes ? theirs : ours)?.nostrPrivKey ?? null,
          by: theirs?.nostrPrivKey ?? null,
        },
        tally,
        telling("Importing the files…", tell),
      );
    if (choices.apps) {
      const apart = to.appSettings();
      try {
        const settings = await bringSettings(seen.storage.settings, {
          system: to.settings,
          apps: apart,
          places,
          replace: choices.prefer === "archive",
          savers: to.savers(),
          own: letters !== null,
          exists: async (each) => (await files.stat(each)) !== null,
        });
        tally.settings = settings.brought;
        tally.settingsLeft = settings.left;
      } finally {
        apart.close();
      }
      if (letters !== null)
        tally.rows = await bringRows(seen.storage.databases, to.services, letters);
      if (own !== null || choices.buddies)
        tally.buddies = await bringBuddies(seen.buddies, to.services);
      else tally.buddiesLeft = seen.contents.buddies;
    }
    if (becomes) {
      // Not the other's name for the computer, nor what it shares: this is
      // another computer.
      await to.identity.replaceIdentity?.(theirs);
      tally.became = theirs.screenName ?? "the archive’s user";
    }
    return tally.report(choices, {
      proof: whose !== "unproven" ? whose : signer === null ? "unsigned" : "others",
      hadKeys: theirs !== null,
      beside: shown(places.beside),
      folders: seen.header.hostMounts.grants.map(({ key, name }) => name ?? key),
      parts: seen.parts,
    });
  }

  return {
    contents: {
      ...seen.contents,
      signed: signer === null ? "nobody" : signer === here ? "user" : "other",
    },
    async identity(passphrase) {
      const theirs = await keysOf(passphrase);
      const ours = await to.identity.getIdentity();
      return {
        screenName: theirs.screenName,
        pubkey: theirs.nostrPubkey,
        isOurs: ours?.nostrPubkey === theirs.nostrPubkey,
      };
    },
    bring,
  };
}
