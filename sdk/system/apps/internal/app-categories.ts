// The apps a catalog lists under one listing category. The /Apps mounts (and
// the Start menu over them) use it, so an entry can opt into a folder such as
// Games without changing its launch kind. One copy for the app runtime and
// the VFS's static catalog. Pure: loads headless.

export interface CategorizedEntry {
  readonly label: string;
  readonly kind: string;
  readonly category?: string;
  readonly icon?: string;
  readonly formerLabels?: string[];
}

export interface CategorizedApp {
  readonly id: string;
  readonly label: string;
  readonly kind: string;
  /** The entry's `category`, or its `kind` when it names none. */
  readonly category: string;
  readonly icon: string | undefined;
  readonly formerLabels: string[] | undefined;
}

export function appsInCategory(
  catalog: Readonly<Record<string, CategorizedEntry>>,
  category: string,
): CategorizedApp[] {
  const out: CategorizedApp[] = [];
  for (const [id, entry] of Object.entries(catalog)) {
    const appCategory = entry.category || entry.kind;
    if (appCategory !== category) continue;
    out.push({
      id,
      label: entry.label,
      kind: entry.kind,
      category: appCategory,
      icon: entry.icon,
      formerLabels: entry.formerLabels,
    });
  }
  return out;
}
