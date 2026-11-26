// Shared, headless dictionary groups.
// Callers supply the registry and Wren source; no app or runtime is loaded here.

import { listDictionaries, verbSnippet, eventSnippet } from "../dictionary.ts";

// ── App registry shapes this module reads (the scripting-dictionary field of
// sdk/system/apps.js's APPS map — see sdk/system/scripting/dictionary.js's own header
// comment for the full contract) ────────────────────────────────────────

interface TypeSpec {
  readonly type?: string;
  readonly optional?: boolean;
}
/** Raw manifest fields, the same slice `listDictionaries` normalizes.
 *  `verbs`/`events` stay `unknown` and `scriptClass` is part of the contract
 *  so `APPS` (`Record<string, AppManifest>`) is assignable without a cast. */
export interface AppRegistryEntry {
  readonly label?: string;
  readonly icon?: string | null;
  readonly description?: string | null;
  readonly scriptClass?: string;
  readonly verbs?: Record<string, unknown>;
  readonly events?: Record<string, unknown>;
  /** The app's own Wren module's source (AppManifest.wrenModule). */
  readonly wrenModule?: () => Promise<string>;
}
export type AppsRegistry = Record<string, AppRegistryEntry>;

interface NormalizedVerb {
  readonly description: string;
  readonly args: Record<string, TypeSpec>;
}
interface NormalizedEvent {
  readonly description: string;
  readonly topic: string;
  readonly payload: Record<string, TypeSpec>;
}
interface DictionaryEntry {
  readonly appId: string;
  readonly label: string;
  readonly className: string;
  readonly icon: string | null;
  readonly description: string | null;
  readonly verbs: Record<string, NormalizedVerb>;
  readonly events: Record<string, NormalizedEvent>;
}

// ── Dictionary panel data model ─────────────────────────────────────────

export interface Snippet {
  readonly text: string;
  readonly cursorOffset: number | null;
}

export type DictItem =
  | { readonly kind: "subhead"; readonly text: string }
  | { readonly kind: "grouphead"; readonly text: string }
  | {
      readonly kind: "row";
      readonly sig: string;
      readonly desc: string;
      readonly snippet: Snippet;
    };

export interface DictGroup {
  readonly id: string;
  readonly label: string;
  readonly idLabel: string | null;
  readonly icon: string; // bare px- suffix, e.g. "bookmark" (Icon prepends "px-")
  readonly defaultOpen: boolean;
  readonly items: readonly DictItem[];
}

const STANDARD_VERBS_DOC: readonly { verb: string; description: string }[] = [
  { verb: "launch", description: "Launch the app (start a visual; show a windowed app)." },
  { verb: "activate", description: "Launch and bring a window to the front." },
  { verb: "quit", description: "Graceful quit — runs close prompts." },
  { verb: "kill", description: "Forceful quit — no prompts, no cancel." },
  { verb: "show", description: "Show the app's window (windowed apps only)." },
  { verb: "hide", description: "Hide the app's window (windowed apps only)." },
  { verb: "isVisible", description: "Bool — is the app visible right now?" },
  { verb: "isRunning", description: "Bool — does the app have a live process record?" },
  { verb: "windows", description: "List of window snapshots." },
  { verb: "windowCount", description: "Number of open windows." },
];

/** A snippet with the import its class needs in front (imports may repeat,
 *  so one already in the script does no harm). */
function withImport(line: string, snippet: Snippet): Snippet {
  return {
    text: `${line}\n${snippet.text}`,
    cursorOffset: snippet.cursorOffset === null ? null : snippet.cursorOffset + line.length + 1,
  };
}

function folderActionSnippet(): Snippet {
  const text = [
    `import "wren/stdlib/folder-action" for FolderAction`,
    `import "system/files" for Files`,
    `FolderAction.watch(Files.folder("documents") + "/Inbox", {`,
    `  "onAdd": Fn.new {|e|`,
    `    System.print("added: %(e["path"])")`,
    `  },`,
    `})`,
  ].join("\n");
  const pathStart = text.indexOf('"/Inbox"');
  return { text, cursorOffset: pathStart >= 0 ? pathStart + 1 : null };
}

function renderVerbSignature(className: string, verb: string, decl: NormalizedVerb): string {
  const argList = Object.entries(decl.args)
    .map(([name, spec]) => (spec.optional ? `${name}?` : name))
    .join(", ");
  return `${className}.${verb}(${argList ? "{" + argList + "}" : ""})`;
}

function standardSuiteGroup(): DictGroup {
  const items: DictItem[] = [
    { kind: "subhead", text: "Available on every app via Apps.<verb>(id):" },
    ...STANDARD_VERBS_DOC.map(
      ({ verb, description }): DictItem => ({
        kind: "row",
        sig: `Apps.${verb}(id)`,
        desc: description,
        snippet: withImport('import "system/scripting/apps" for Apps', {
          text: `Apps.${verb}("")`,
          cursorOffset: `Apps.${verb}("`.length,
        }),
      }),
    ),
    { kind: "grouphead", text: "Folder Actions" },
    {
      kind: "row",
      sig: "FolderAction.watch(path, handlers)",
      desc: "Run handlers when items are added / removed / changed under a folder. Returns a handle; .stop() unsubscribes.",
      snippet: folderActionSnippet(),
    },
  ];
  return {
    id: "__standard__",
    label: "Standard Suite",
    idLabel: null,
    icon: "bookmark",
    defaultOpen: true,
    items,
  };
}

/** Build the app-owned dictionary groups (Mail, Buddies, …) — every app that
 *  declares a scriptable surface via its registry `verbs`/`events`. */
export function buildDictionaryGroups<T extends AppRegistryEntry>(
  apps: Record<string, T>,
): DictGroup[] {
  const dictionaries = listDictionaries(apps) as DictionaryEntry[];

  return dictionaries.map((app): DictGroup => {
    const items: DictItem[] = [];
    if (app.description) items.push({ kind: "subhead", text: app.description });

    const verbEntries = Object.entries(app.verbs);
    if (verbEntries.length > 0) {
      items.push({ kind: "grouphead", text: "Verbs" });
      for (const [verb, decl] of verbEntries) {
        items.push({
          kind: "row",
          sig: renderVerbSignature(app.className, verb, decl),
          desc: decl.description,
          snippet: verbSnippet(app.className, verb, decl),
        });
      }
    }

    const eventEntries = Object.entries(app.events);
    if (eventEntries.length > 0) {
      items.push({ kind: "grouphead", text: "Events" });
      for (const [, decl] of eventEntries) {
        items.push({
          kind: "row",
          sig: `Bus.on("${decl.topic}")`,
          desc: decl.description,
          snippet: eventSnippet(decl.topic, decl),
        });
      }
    }

    return {
      id: app.appId,
      label: app.label,
      idLabel: app.appId,
      icon: (app.icon || "px-app").replace(/^px-/, ""),
      defaultOpen: false,
      items,
    };
  });
}

/** The full Dictionary panel model: Standard Suite (always first, always
 *  open) followed by every app's group, alphabetically (listDictionaries
 *  already sorts). */
export function buildDictionaryTree<T extends AppRegistryEntry>(
  apps: Record<string, T>,
): DictGroup[] {
  return [standardSuiteGroup(), ...buildDictionaryGroups(apps)];
}
