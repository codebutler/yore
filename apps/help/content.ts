// Pure markdown builders for the Help app's auto-generated pages.
//
// Browser-free, storage-free, DOM-free — string in, string out — so it
// imports cleanly under `bun test`. The Help app feeds these functions a
// plain `{ id: manifest }` map (the live registry's APPS, or a fixture in
// tests) and renders the returned markdown with sdk/lib/markdown.js, the same as
// any authored help page.
//
// "Developer content auto-gen'd from types" lives here: the application
// index and the scripting reference are derived entirely from the manifest
// data every app already ships (label/description/keywords + the `verbs`
// scriptable surface), so they can never drift from the registry.

// Loose shapes matching what the app registry's manifest objects (and the
// Help store's own AppsMap) actually carry — every field is optional since
// callers pass real registry data or minimal test fixtures interchangeably.
export interface VerbArgSpec {
  type?: string;
}
export interface VerbSpec {
  args?: Record<string, VerbArgSpec>;
  returns?: { type?: string };
  description?: string;
}
export interface AppManifestLike {
  label?: string;
  kind?: string;
  category?: string;
  description?: string;
  help?: string;
  verbs?: Record<string, VerbSpec>;
  _dynamic?: boolean;
}
export type AppsMapLike = Record<string, AppManifestLike | undefined> | null | undefined;
export interface AppRow extends AppManifestLike {
  id: string;
}

// Apps that take over the whole screen / desktop chrome aren't documented as
// windowed apps in the index.
const DOC_KINDS = new Set(["app", "game"]);

function byLabel(a: AppRow, b: AppRow): number {
  return String(a.label || a.id).localeCompare(String(b.label || b.id));
}

// Visible, user-facing apps from the registry as a sorted array of
// `{ id, ...manifest }`. Dynamic (Wren droplet) apps and shell-only
// categories are skipped — they aren't part of the documented surface.
export function listedApps(apps: AppsMapLike): AppRow[] {
  return Object.entries(apps || {})
    .filter(
      (entry): entry is [string, AppManifestLike] =>
        !!entry[1] &&
        DOC_KINDS.has(entry[1].kind ?? "") &&
        entry[1].category !== "shell" &&
        !entry[1]._dynamic,
    )
    .map(([id, m]) => ({ id, ...m }))
    .sort(byLabel);
}

// Apps that declare a `help` page (string path or inline markdown), sorted
// by label. The Help app's "Applications" section is built from this.
export function appsWithHelp(apps: AppsMapLike): AppRow[] {
  return listedApps(apps).filter((a) => typeof a.help === "string" && a.help.length > 0);
}

function escapeCell(s: unknown): string {
  return String(s ?? "")
    .replace(/\|/g, "\\|")
    .replace(/\n/g, " ");
}

// A reference table of every windowed app + game: name, id, what it's for.
export function appIndexMarkdown(apps: AppsMapLike): string {
  const rows = listedApps(apps);
  const lines = [
    "# Application Index",
    "",
    `This system ships **${rows.length}** applications. The list below is generated`,
    "live from the app registry, so it always matches what's installed.",
    "",
    "| Application | Opens as | What it's for |",
    "| --- | --- | --- |",
  ];
  for (const a of rows) {
    const kind = a.kind === "game" ? "Game" : "App";
    lines.push(
      `| ${escapeCell(a.label || a.id)} | ${kind} | ${escapeCell(a.description || "—")} |`,
    );
  }
  return lines.join("\n") + "\n";
}

// Reference for the cross-app scripting surface: every app that declares
// `verbs` in its manifest, with each verb's args + return type. Derived from
// the manifest, so adding a verb documents it automatically.
export function scriptingRefMarkdown(apps: AppsMapLike): string {
  const rows = listedApps(apps).filter((a) => a.verbs && Object.keys(a.verbs).length > 0);
  const lines = [
    "# Scripting Reference",
    "",
    "Apps expose a scriptable surface through manifest **verbs**. The reference",
    "below is generated from those declarations. See the Cross-App Scripting",
    "guide in the Developer section for how to call them.",
    "",
  ];
  if (rows.length === 0) {
    lines.push("_No apps declare scriptable verbs._", "");
    return lines.join("\n");
  }
  for (const a of rows) {
    lines.push(`## ${a.label || a.id} \`${a.id}\``, "");
    for (const [name, spec] of Object.entries(a.verbs ?? {})) {
      const args = spec && spec.args ? Object.keys(spec.args) : [];
      const sig = `${name}(${args.join(", ")})`;
      lines.push(`### \`${sig}\``, "");
      if (spec && spec.description) lines.push(spec.description, "");
      if (args.length) {
        lines.push("| Argument | Type |", "| --- | --- |");
        for (const [arg, def] of Object.entries(spec.args ?? {})) {
          lines.push(`| \`${arg}\` | ${escapeCell((def && def.type) || "any")} |`);
        }
        lines.push("");
      }
      if (spec && spec.returns) {
        lines.push(`Returns: \`${escapeCell(spec.returns.type || "value")}\``, "");
      }
    }
  }
  return lines.join("\n");
}

// The landing page. `appCount` is shown so the intro stays honest as apps
// come and go.
export function welcomeMarkdown(appCount: number): string {
  return [
    "# Help",
    "",
    "Welcome to the help center. Pick a topic from the list on the left.",
    "",
    "## Applications",
    "",
    "The **Applications** section has a help page for each app that ships one.",
    `Browse the full [Application Index](help://app-index) — all ${appCount} apps`,
    "at a glance.",
    "",
    "## Wren",
    "",
    "The **Wren** section teaches the scripting language behind Scribe, Wrench",
    "and droplets: a [language guide](help://wren), the core library, and the",
    "classes every scriptable app gets.",
    "",
    "## API Reference",
    "",
    "The **[API Reference](help://ref)** documents every public module of the Yore",
    "SDK — files, windows, dialogs, the toolkit's widgets, the event bus and",
    "more — in TypeScript and in Wren, side by side. Switch languages with",
    "**TypeScript | Wren** in the toolbar. It is generated from the source, so",
    "it always matches what ships.",
    "",
    "## For developers",
    "",
    "The **Developer** section collects the project's reference docs, plus two",
    "pages generated live from the registry:",
    "",
    "- [Application Index](help://app-index) — every installed app.",
    "- [Scripting Reference](help://scripting-ref) — the cross-app verb surface.",
    "",
  ].join("\n");
}
