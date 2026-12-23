// What a program of Berrrywine's catalog finds on its drive C: when it first
// starts, as Wine is told it.
import type { WindowsSetup } from "../../../../sdk/platform/native/linux/wine/drive.ts";
import type { WineDemo } from "../../../../apps/berrrywine/catalog.ts";
import { planFiles } from "../../../../apps/berrrywine/demos-store.ts";

/** The catalog's number for Windows NT 4, as programs ask for it. */
const NT4 = 90505220;

type RegistryValues = NonNullable<WindowsSetup["registry"]>;

/** The values of a registry that Berrrywine's engine wrote down: a key's
 *  values by the key's name. */
function storedValues(store: Readonly<Record<string, string>>): RegistryValues {
  return Object.entries(store).flatMap(([name, text]) => {
    const key = /^reg:(.+)$/.exec(name)?.[1];
    if (!key) return [];
    const { values = {} } = JSON.parse(text) as {
      values?: Record<string, { type: number; data: string | number | number[] }>;
    };
    return [
      { key },
      ...Object.entries(values).map(([value, { type, data }]) => ({ key, name: value, type, data })),
    ];
  });
}

export function catalogSetup(demo: WineDemo): WindowsSetup {
  return {
    files: planFiles(demo).flatMap(({ rel, guestPaths }) =>
      guestPaths.map((to) => ({ from: rel, to })),
    ),
    registry: [
      ...(demo.registry ?? []).map(({ keyPath, valueName, type, data }) => ({
        key: keyPath,
        name: valueName,
        type,
        data,
      })),
      ...storedValues(demo.registryStore ?? {}),
    ],
    ini: (demo.ini ?? []).map(({ fileName, ...rest }) => ({ file: fileName, ...rest })),
    ...(demo.winver === NT4 ? { version: "nt40" } : {}),
  };
}
