// Persistent AFP Desktop database (FPOpenDT / dt* volume calls 0x50–0x57).
//
// Each shared volume's Finder icons, APPL mappings and Get Info comments live
// in one JSON record under /Home/Library/appletalk/desktop-db.json (never as a
// "Desktop" file inside the shared folder). Everything is keyed by VFS record
// ids — volume root id for the volume, file/folder record id for comments and
// APPLs — so icons, app bindings and comments survive server restarts and
// in-place renames, and vanish cleanly when a file is deleted or hidden.
//
// Pure and headless: storage is injected so unit tests run in memory and
// wiring.ts binds it to the VFS app data folder.

import { AFP } from "./records.ts";

/** AFP 2.x Desktop database limits (matching ClassicShare AFPDesktopLimits). */
export const MAX_ICON_BYTES = 4096;
export const MAX_COMMENT_BYTES = 199;
export const MAX_ICONS_PER_VOLUME = 256;
export const MAX_APPLS_PER_CREATOR = 32;
export const MAX_APPLS_PER_VOLUME = 256;
export const MAX_COMMENTS_PER_VOLUME = 2048;

const SAVE_DEBOUNCE_MS = 250;
const SCHEMA_VERSION = 1;

export interface DesktopDbStorage {
  load(): Promise<string | null>;
  save(json: string): Promise<void>;
}

export interface DesktopDbOptions {
  storage: DesktopDbStorage;
  /** Debounce window before writing dirty state to storage (0 = immediate). */
  debounceMs?: number;
  warn?: (line: string) => void;
}

export interface DesktopIconEntry {
  readonly creator: number;
  readonly fileType: number;
  readonly iconType: number;
  readonly tag: number;
  readonly bitmap: Uint8Array;
}

export interface DesktopIconInfo {
  readonly tag: number;
  readonly fileType: number;
  readonly iconType: number;
  readonly size: number;
}

export interface DesktopApplEntry {
  readonly tag: number;
  readonly recordId: string;
}

interface VolumeDb {
  readonly icons: Map<string, DesktopIconEntry>;
  readonly appls: Map<number, DesktopApplEntry[]>;
  readonly comments: Map<string, Uint8Array>;
}

interface SerializedIcon {
  c: number;
  t: number;
  i: number;
  g: number;
  b: string;
}

interface SerializedAppl {
  g: number;
  r: string;
}

interface SerializedVolume {
  icons?: SerializedIcon[];
  appls?: Record<string, SerializedAppl[]>;
  comments?: Record<string, string>;
}

interface SerializedDb {
  v: number;
  volumes: Record<string, SerializedVolume>;
}

export class DesktopDbError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

function iconKey(creator: number, fileType: number, iconType: number): string {
  return `${String(creator >>> 0)}:${String(fileType >>> 0)}:${String(iconType & 0xff)}`;
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

function decodeBase64(text: string): Uint8Array | null {
  try {
    const binary = atob(text);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function emptyVolume(): VolumeDb {
  return { icons: new Map(), appls: new Map(), comments: new Map() };
}

function isUint32(n: unknown): n is number {
  return typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 0xffff_ffff;
}

function isUint8(n: unknown): n is number {
  return typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 0xff;
}

/** Persistent Desktop database shared across server runs. */
export class DesktopDb {
  readonly #storage: DesktopDbStorage;
  readonly #debounceMs: number;
  readonly #warn: (line: string) => void;
  readonly #volumes = new Map<string, VolumeDb>();
  #loadPromise: Promise<void> | null = null;
  #dirty = false;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #saving: Promise<void> = Promise.resolve();

  constructor(options: DesktopDbOptions) {
    this.#storage = options.storage;
    this.#debounceMs = options.debounceMs ?? SAVE_DEBOUNCE_MS;
    this.#warn =
      options.warn ??
      ((line) => {
        console.warn("[appletalk]", line);
      });
  }

  /** Loads the persisted store once. Safe to call repeatedly. */
  ensureLoaded(): Promise<void> {
    if (!this.#loadPromise) {
      this.#loadPromise = this.#load();
    }
    return this.#loadPromise;
  }

  async #load(): Promise<void> {
    let raw: string | null;
    try {
      raw = await this.#storage.load();
    } catch (error) {
      this.#warn(
        `desktop-db load failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return;
    }
    if (!raw) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.#warn("desktop-db: ignoring corrupt JSON");
      return;
    }
    if (!parsed || typeof parsed !== "object") return;
    const doc = parsed as { v?: unknown; volumes?: unknown };
    if (doc.v !== SCHEMA_VERSION || !doc.volumes || typeof doc.volumes !== "object") return;
    for (const [volKey, rawVol] of Object.entries(doc.volumes as Record<string, unknown>)) {
      if (!rawVol || typeof rawVol !== "object") continue;
      const sv = rawVol as { icons?: unknown; appls?: unknown; comments?: unknown };
      const vol = emptyVolume();
      if (Array.isArray(sv.icons)) {
        for (const rawItem of sv.icons) {
          if (vol.icons.size >= MAX_ICONS_PER_VOLUME) break;
          if (!rawItem || typeof rawItem !== "object") continue;
          const item = rawItem as Partial<SerializedIcon>;
          if (
            !isUint32(item.c) ||
            !isUint32(item.t) ||
            !isUint8(item.i) ||
            !isUint32(item.g) ||
            typeof item.b !== "string"
          )
            continue;
          const bitmap = decodeBase64(item.b);
          if (!bitmap || bitmap.length > MAX_ICON_BYTES) continue;
          vol.icons.set(iconKey(item.c, item.t, item.i), {
            creator: item.c,
            fileType: item.t,
            iconType: item.i,
            tag: item.g,
            bitmap,
          });
        }
      }
      if (sv.appls && typeof sv.appls === "object") {
        let totalAppls = 0;
        for (const [creatorKey, list] of Object.entries(sv.appls as Record<string, unknown>)) {
          const creator = Number(creatorKey);
          if (!isUint32(creator) || !Array.isArray(list)) continue;
          const entries: DesktopApplEntry[] = [];
          const seen = new Set<string>();
          for (const rawItem of list) {
            if (entries.length >= MAX_APPLS_PER_CREATOR || totalAppls >= MAX_APPLS_PER_VOLUME)
              break;
            if (!rawItem || typeof rawItem !== "object") continue;
            const item = rawItem as Partial<SerializedAppl>;
            if (!isUint32(item.g) || typeof item.r !== "string" || !item.r) continue;
            if (seen.has(item.r)) continue;
            seen.add(item.r);
            entries.push({ tag: item.g, recordId: item.r });
            totalAppls++;
          }
          if (entries.length) vol.appls.set(creator, entries);
        }
      }
      if (sv.comments && typeof sv.comments === "object") {
        for (const [recordId, encoded] of Object.entries(sv.comments as Record<string, unknown>)) {
          if (vol.comments.size >= MAX_COMMENTS_PER_VOLUME) break;
          if (!recordId || typeof encoded !== "string") continue;
          const bytes = decodeBase64(encoded);
          if (!bytes || bytes.length === 0 || bytes.length > MAX_COMMENT_BYTES) continue;
          vol.comments.set(recordId, bytes);
        }
      }
      if (vol.icons.size || vol.appls.size || vol.comments.size) this.#volumes.set(volKey, vol);
    }
  }

  #volume(volKey: string): VolumeDb | null {
    return this.#volumes.get(volKey) ?? null;
  }

  #ensureVolume(volKey: string): VolumeDb {
    let vol = this.#volumes.get(volKey);
    if (!vol) {
      vol = emptyVolume();
      this.#volumes.set(volKey, vol);
    }
    return vol;
  }

  #touch(): void {
    this.#dirty = true;
    if (this.#timer !== null) return;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      void this.#writeNow();
    }, this.#debounceMs);
  }

  #serialize(): string {
    const volumes: Record<string, SerializedVolume> = {};
    for (const [volKey, vol] of this.#volumes) {
      if (!vol.icons.size && !vol.appls.size && !vol.comments.size) continue;
      const sv: SerializedVolume = {};
      if (vol.icons.size) {
        sv.icons = [...vol.icons.values()].map((icon) => ({
          c: icon.creator,
          t: icon.fileType,
          i: icon.iconType,
          g: icon.tag,
          b: encodeBase64(icon.bitmap),
        }));
      }
      if (vol.appls.size) {
        sv.appls = {};
        for (const [creator, list] of vol.appls) {
          if (list.length)
            sv.appls[String(creator)] = list.map((a) => ({ g: a.tag, r: a.recordId }));
        }
      }
      if (vol.comments.size) {
        sv.comments = {};
        for (const [recordId, bytes] of vol.comments) sv.comments[recordId] = encodeBase64(bytes);
      }
      volumes[volKey] = sv;
    }
    const doc: SerializedDb = { v: SCHEMA_VERSION, volumes };
    return JSON.stringify(doc);
  }

  #writeNow(): Promise<void> {
    if (!this.#dirty) return this.#saving;
    this.#dirty = false;
    const json = this.#serialize();
    this.#saving = this.#saving
      .then(() => this.#storage.save(json))
      .catch((error: unknown) => {
        this.#dirty = true;
        this.#warn(
          `desktop-db save failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    return this.#saving;
  }

  /** Flushes any pending dirty state to storage. */
  async flush(): Promise<void> {
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    await this.#writeNow();
    await this.#saving;
  }

  // ── Icons ──────────────────────────────────────────────────────────

  async getIcon(
    volKey: string,
    creator: number,
    fileType: number,
    iconType: number,
  ): Promise<{ tag: number; bitmap: Uint8Array } | null> {
    await this.ensureLoaded();
    const hit = this.#volume(volKey)?.icons.get(iconKey(creator, fileType, iconType));
    return hit ? { tag: hit.tag, bitmap: hit.bitmap.slice() } : null;
  }

  async getIconInfo(
    volKey: string,
    creator: number,
    index1Based: number,
  ): Promise<DesktopIconInfo | null> {
    await this.ensureLoaded();
    if (index1Based < 1) return null;
    const vol = this.#volume(volKey);
    if (!vol) return null;
    const c = creator >>> 0;
    const matches = [...vol.icons.values()]
      .filter((icon) => icon.creator === c)
      .sort((a, b) => a.fileType - b.fileType || a.iconType - b.iconType);
    const hit = matches[index1Based - 1];
    return hit
      ? {
          tag: hit.tag,
          fileType: hit.fileType,
          iconType: hit.iconType,
          size: hit.bitmap.length,
        }
      : null;
  }

  async addIcon(
    volKey: string,
    creator: number,
    fileType: number,
    iconType: number,
    tag: number,
    bitmap: Uint8Array,
  ): Promise<void> {
    await this.ensureLoaded();
    if (bitmap.length > MAX_ICON_BYTES)
      throw new DesktopDbError(AFP.paramErr, `icon bitmap ${String(bitmap.length)} B too large`);
    const vol = this.#ensureVolume(volKey);
    const key = iconKey(creator, fileType, iconType);
    const existing = vol.icons.get(key);
    if (existing && existing.bitmap.length !== bitmap.length)
      throw new DesktopDbError(
        AFP.iconTypeError,
        `icon size ${String(bitmap.length)} differs from stored ${String(existing.bitmap.length)}`,
      );
    if (!existing && vol.icons.size >= MAX_ICONS_PER_VOLUME)
      throw new DesktopDbError(AFP.diskFull, "desktop icon database is full");
    vol.icons.set(key, {
      creator: creator >>> 0,
      fileType: fileType >>> 0,
      iconType: iconType & 0xff,
      tag: tag >>> 0,
      bitmap: bitmap.slice(),
    });
    this.#touch();
  }

  // ── APPL mappings ──────────────────────────────────────────────────

  async addAppl(volKey: string, creator: number, tag: number, recordId: string): Promise<void> {
    await this.ensureLoaded();
    const vol = this.#ensureVolume(volKey);
    const c = creator >>> 0;
    const existing = vol.appls.get(c) ?? [];
    const filtered = existing.filter((a) => a.recordId !== recordId);
    if (filtered.length === existing.length) {
      let total = 0;
      for (const list of vol.appls.values()) total += list.length;
      if (total >= MAX_APPLS_PER_VOLUME || filtered.length >= MAX_APPLS_PER_CREATOR)
        throw new DesktopDbError(AFP.diskFull, "desktop APPL database is full");
    }
    vol.appls.set(c, [{ tag: tag >>> 0, recordId }, ...filtered]);
    this.#touch();
  }

  async removeAppl(volKey: string, creator: number, recordId: string): Promise<boolean> {
    await this.ensureLoaded();
    const vol = this.#volume(volKey);
    if (!vol) return false;
    const c = creator >>> 0;
    const list = vol.appls.get(c);
    if (!list) return false;
    const next = list.filter((a) => a.recordId !== recordId);
    if (next.length === list.length) return false;
    if (next.length) vol.appls.set(c, next);
    else vol.appls.delete(c);
    this.#touch();
    return true;
  }

  async getAppls(volKey: string, creator: number): Promise<readonly DesktopApplEntry[]> {
    await this.ensureLoaded();
    return [...(this.#volume(volKey)?.appls.get(creator >>> 0) ?? [])];
  }

  // ── Comments ───────────────────────────────────────────────────────

  async getComment(volKey: string, recordId: string): Promise<Uint8Array | null> {
    await this.ensureLoaded();
    const hit = this.#volume(volKey)?.comments.get(recordId);
    return hit ? hit.slice() : null;
  }

  async setComment(volKey: string, recordId: string, bytes: Uint8Array): Promise<boolean> {
    await this.ensureLoaded();
    if (bytes.length === 0) {
      const vol = this.#volume(volKey);
      if (!vol?.comments.has(recordId)) return false;
      vol.comments.delete(recordId);
      this.#touch();
      return true;
    }
    if (bytes.length > MAX_COMMENT_BYTES)
      throw new DesktopDbError(AFP.paramErr, `comment ${String(bytes.length)} B exceeds 199 bytes`);
    const vol = this.#ensureVolume(volKey);
    if (!vol.comments.has(recordId) && vol.comments.size >= MAX_COMMENTS_PER_VOLUME)
      throw new DesktopDbError(AFP.diskFull, "desktop comment database is full");
    vol.comments.set(recordId, bytes.slice());
    this.#touch();
    return true;
  }

  /** Drops any comment or APPL entries referencing a deleted record. */
  async removeRecord(volKey: string, recordId: string): Promise<void> {
    await this.ensureLoaded();
    const vol = this.#volume(volKey);
    if (!vol) return;
    let changed = false;
    if (vol.comments.delete(recordId)) changed = true;
    for (const [creator, list] of vol.appls) {
      const next = list.filter((a) => a.recordId !== recordId);
      if (next.length !== list.length) {
        if (next.length) vol.appls.set(creator, next);
        else vol.appls.delete(creator);
        changed = true;
      }
    }
    if (changed) this.#touch();
  }
}
