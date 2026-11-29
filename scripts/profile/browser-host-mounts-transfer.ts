/** A browser FileSystemDirectoryHandle is a permission grant, not portable
 * profile data. Record only its label so a nonempty store cannot be silently
 * dropped during browser-to-native composition. */
export interface BrowserHostMountInventory {
  readonly schema: 1;
  readonly owner: "yore-host-mounts";
  readonly grants: readonly { readonly key: string; readonly name: string | null }[];
}

const DB_NAME = "yore-host-mounts";
const STORE = "handles";

export function validateBrowserHostMountInventory(value: unknown): BrowserHostMountInventory {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("Invalid browser folder-grant inventory");
  const source = value as Record<string, unknown>;
  if (source.schema !== 1 || source.owner !== DB_NAME || !Array.isArray(source.grants))
    throw new TypeError("Invalid browser folder-grant inventory");
  if (source.grants.length > 4096)
    throw new TypeError("Too many browser folder grants to inventory");
  const grants = source.grants.map((value: unknown) => {
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new TypeError("Invalid browser folder grant");
    const grant = value as Record<string, unknown>;
    if (
      typeof grant.key !== "string" ||
      !grant.key ||
      (grant.name !== null && typeof grant.name !== "string")
    )
      throw new TypeError("Invalid browser folder grant");
    return { key: grant.key, name: grant.name };
  });
  if (new Set(grants.map((grant) => grant.key)).size !== grants.length)
    throw new TypeError("Duplicate browser folder grant");
  return { schema: 1, owner: DB_NAME, grants };
}

/** Exports labels only. Never exports a directory handle or asks for access. */
export async function inspectBrowserHostMounts(): Promise<BrowserHostMountInventory> {
  if (typeof indexedDB.databases !== "function")
    throw new Error("Browser folder grants cannot be inventoried");
  const names = await indexedDB.databases();
  if (!names.some((database) => database.name === DB_NAME))
    return { schema: 1, owner: DB_NAME, grants: [] };
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME);
    request.onupgradeneeded = () => {
      request.transaction?.abort();
      reject(new Error("Browser folder-grant store changed while inventorying"));
    };
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(request.error ?? new Error("Browser folder-grant database open failed"));
    };
  });
  try {
    if (!database.objectStoreNames.contains(STORE))
      throw new Error("Browser folder-grant store has an unknown schema");
    const rows = await new Promise<unknown[]>((resolve, reject) => {
      const transaction = database.transaction(STORE, "readonly");
      const request = transaction.objectStore(STORE).getAll();
      transaction.oncomplete = () => {
        resolve(request.result);
      };
      transaction.onerror = () => {
        reject(transaction.error ?? new Error("Browser folder-grant inventory transaction failed"));
      };
      transaction.onabort = () => {
        reject(transaction.error ?? new Error("Browser folder-grant inventory transaction failed"));
      };
    });
    return validateBrowserHostMountInventory({
      schema: 1,
      owner: DB_NAME,
      grants: rows.map((value) => {
        if (!value || typeof value !== "object")
          throw new TypeError("Invalid browser folder-grant row");
        const row = value as Record<string, unknown>;
        return { key: row.key, name: row.name ?? null };
      }),
    });
  } finally {
    database.close();
  }
}

/** Save the reviewed labels beside the owner inventory. */
export async function saveBrowserHostMountInventory(): Promise<void> {
  const picker: unknown = Reflect.get(globalThis, "showSaveFilePicker");
  if (typeof picker !== "function")
    throw new Error("This browser cannot save a folder-grant inventory");
  const handle: unknown = await Reflect.apply(picker, globalThis, [
    {
      suggestedName: "yore-browser-folder-grants.json",
      types: [
        {
          description: "Yore browser folder-grant inventory",
          accept: { "application/json": [".json"] },
        },
      ],
    },
  ]);
  if (handle === null || typeof handle !== "object")
    throw new TypeError("File picker returned no handle");
  const createWritable: unknown = Reflect.get(handle, "createWritable");
  if (typeof createWritable !== "function")
    throw new TypeError("File handle has no writable stream");
  const writer: unknown = await Reflect.apply(createWritable, handle, []);
  if (writer === null || typeof writer !== "object")
    throw new TypeError("File handle returned no writable stream");
  const callWriter = async (method: string, args: unknown[]): Promise<void> => {
    const fn: unknown = Reflect.get(writer, method);
    if (typeof fn !== "function") throw new TypeError(`File writer has no ${method} method`);
    await Reflect.apply(fn, writer, args);
  };
  try {
    await callWriter("write", [JSON.stringify(await inspectBrowserHostMounts()) + "\n"]);
    await callWriter("close", []);
  } catch (error) {
    try {
      await callWriter("abort", []);
    } catch {
      // Keep the inventory or write error.
    }
    throw error;
  }
}
