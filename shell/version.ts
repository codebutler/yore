// Which Yore this is: the commit it was built from. A release carries
// `version.json` (infra/production/prepare.py) and a PR preview
// `preview-stamp.json`; a checkout served as it is has neither.

let known: Promise<string> | null = null;

async function commitIn(file: string): Promise<string | null> {
  try {
    const response = await fetch(new URL(`../${file}`, import.meta.url), { cache: "no-store" });
    if (!response.ok) return null;
    const stamp: unknown = await response.json();
    if (stamp === null || typeof stamp !== "object" || !("commit" in stamp)) return null;
    return typeof stamp.commit === "string" && stamp.commit ? stamp.commit : null;
  } catch {
    return null;
  }
}

/** The commit, or "development" where nothing says. */
export function yoreVersion(): Promise<string> {
  return (known ??= (async () =>
    (await commitIn("version.json")) ?? (await commitIn("preview-stamp.json")) ?? "development")());
}
