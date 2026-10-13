export async function resetBrowserDatabases(): Promise<void> {
  if (typeof indexedDB.databases !== "function")
    throw new Error("This browser cannot enumerate databases for factory reset");
  const databases = await indexedDB.databases();
  await Promise.all(
    databases.map((database) => {
      if (!database.name) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        const request = indexedDB.deleteDatabase(database.name!);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error ?? new Error(`Cannot erase ${database.name}`));
        request.onblocked = () =>
          reject(new Error(`Cannot erase ${database.name}: close other Yore tabs and try again`));
      });
    }),
  );
}
