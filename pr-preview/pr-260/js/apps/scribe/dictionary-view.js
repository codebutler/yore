// Scribe's Dictionary panel — discoverable verb + event catalog for
// every app that declares a scriptable surface. Backed by
// js/scripting/dictionary.js#listDictionaries; clicking a verb or
// event row inserts a snippet at the editor's caret. The Standard
// Suite (launch/activate/quit/show/hide/windows…) renders once at the
// top because it applies to every app via App.tell().
//
// Render shape:
//
//   [Standard Suite]         App.launch(id)
//                            App.activate(id)
//                            ...
//
//   ▾ Mail                   Compose a mail, list drafts, etc.
//      Verbs
//        compose(args)
//      Events
//        mail.received
//
//   ▾ Pager
//      Verbs
//        openIm(args)
//
// Snippet insertion uses CodeMirror's view.dispatch — same path Scribe
// already uses for edits.

import { listDictionaries, verbSnippet, eventSnippet } from "../../scripting/dictionary.js";
import { tooltip } from "../../tooltip.js";

const STANDARD_VERBS_DOC = [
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

/**
 * Mount the Dictionary panel into `container`.
 *
 * @param {{
 *   container: HTMLElement,
 *   apps: Record<string, any>,
 *   onInsert: (snippet: { text: string, cursorOffset: number|null }) => void,
 * }} opts
 * @returns {{ destroy(): void, refresh(): void }}
 */
export function mountDictionaryView({ container, apps, onInsert }) {
  const dictionaries = listDictionaries(apps);

  const root = document.createElement("div");
  root.className = "scribe-dict-root";

  const header = document.createElement("div");
  header.className = "scribe-dict-header";
  header.textContent = "Dictionary";
  root.appendChild(header);

  const list = document.createElement("div");
  list.className = "scribe-dict-list";
  root.appendChild(list);

  // ── Standard Suite (top, always present) ────────────────────────────
  const stdSection = document.createElement("details");
  stdSection.className = "scribe-dict-app scribe-dict-std";
  stdSection.open = true;
  const stdSummary = document.createElement("summary");
  stdSummary.className = "scribe-dict-app-head";
  stdSummary.innerHTML = `
    <span class="px-icon px-bookmark"></span>
    <span class="scribe-dict-app-label">Standard Suite</span>
  `;
  stdSection.appendChild(stdSummary);
  const stdBody = document.createElement("div");
  stdBody.className = "scribe-dict-app-body";
  const stdSubhead = document.createElement("div");
  stdSubhead.className = "scribe-dict-subhead";
  stdSubhead.textContent = "Available on every app via App.<verb>(id):";
  stdBody.appendChild(stdSubhead);
  for (const { verb, description } of STANDARD_VERBS_DOC) {
    const row = makeVerbRow({
      label: `App.${verb}(id)`,
      description,
      onClick: () =>
        onInsert({
          text: `App.${verb}("")`,
          cursorOffset: `App.${verb}("`.length,
        }),
    });
    stdBody.appendChild(row);
  }
  // Folder actions — FolderAction.watch sugar over Bus.on("vfs.*").
  const faHead = document.createElement("div");
  faHead.className = "scribe-dict-grouphead";
  faHead.textContent = "Folder Actions";
  stdBody.appendChild(faHead);
  stdBody.appendChild(
    makeVerbRow({
      label: "FolderAction.watch(path, handlers)",
      description:
        "Run handlers when items are added / removed / changed under a folder. Returns a handle; .stop() unsubscribes.",
      onClick: () => onInsert(folderActionSnippet()),
    }),
  );
  stdSection.appendChild(stdBody);
  list.appendChild(stdSection);

  // ── Per-app sections ────────────────────────────────────────────────
  if (dictionaries.length === 0) {
    const empty = document.createElement("div");
    empty.className = "scribe-dict-empty";
    empty.textContent = "No app has declared a scriptable surface yet.";
    list.appendChild(empty);
  }

  for (const app of dictionaries) {
    const section = document.createElement("details");
    section.className = "scribe-dict-app";

    const summary = document.createElement("summary");
    summary.className = "scribe-dict-app-head";
    const iconClass = app.icon || "px-app";
    summary.innerHTML = `
      <span class="px-icon ${iconClass}"></span>
      <span class="scribe-dict-app-label">${escapeHtml(app.className)}</span>
      <span class="scribe-dict-app-id">${escapeHtml(app.appId)}</span>
    `;
    section.appendChild(summary);

    const body = document.createElement("div");
    body.className = "scribe-dict-app-body";
    if (app.description) {
      const desc = document.createElement("div");
      desc.className = "scribe-dict-subhead";
      desc.textContent = app.description;
      body.appendChild(desc);
    }

    // Verbs
    const verbEntries = Object.entries(app.verbs);
    if (verbEntries.length > 0) {
      const verbHead = document.createElement("div");
      verbHead.className = "scribe-dict-grouphead";
      verbHead.textContent = "Verbs";
      body.appendChild(verbHead);
      for (const [verb, decl] of verbEntries) {
        const sig = renderVerbSignature(app.className, verb, decl);
        const row = makeVerbRow({
          label: sig,
          description: decl.description || "",
          onClick: () => onInsert(verbSnippet(app.className, verb, decl)),
        });
        body.appendChild(row);
      }
    }

    // Events
    const eventEntries = Object.entries(app.events);
    if (eventEntries.length > 0) {
      const evtHead = document.createElement("div");
      evtHead.className = "scribe-dict-grouphead";
      evtHead.textContent = "Events";
      body.appendChild(evtHead);
      for (const [_eventName, decl] of eventEntries) {
        const sig = `Bus.on("${decl.topic}")`;
        const row = makeVerbRow({
          label: sig,
          description: decl.description || "",
          onClick: () => onInsert(eventSnippet(decl.topic, decl)),
        });
        body.appendChild(row);
      }
    }

    section.appendChild(body);
    list.appendChild(section);
  }

  container.appendChild(root);

  return {
    destroy() {
      try {
        root.remove();
      } catch {}
    },
    refresh() {
      // No live registry mutation today; placeholder so callers don't
      // have to special-case its absence.
    },
  };
}

function folderActionSnippet() {
  const text = [
    `FolderAction.watch("/Home/Inbox", {`,
    `  "onAdd": Fn.new {|e|`,
    `    System.print("added: %(e["path"])")`,
    `  },`,
    `})`,
  ].join("\n");
  // Cursor inside the watched-path string literal.
  const pathStart = text.indexOf('"/Home/Inbox"');
  return { text, cursorOffset: pathStart >= 0 ? pathStart + 1 : null };
}

function renderVerbSignature(className, verb, decl) {
  const argList = Object.entries(decl.args || {})
    .map(([name, spec]) => (spec.optional ? `${name}?` : name))
    .join(", ");
  return `${className}.${verb}(${argList ? "{" + argList + "}" : ""})`;
}

function makeVerbRow({ label, description, onClick }) {
  const row = document.createElement("button");
  row.className = "scribe-dict-row";
  row.type = "button";
  const sig = document.createElement("span");
  sig.className = "scribe-dict-row-sig";
  sig.textContent = label;
  row.appendChild(sig);
  if (description) {
    const desc = document.createElement("span");
    desc.className = "scribe-dict-row-desc";
    desc.textContent = description;
    row.appendChild(desc);
    // Tooltip for the full text on hover when it overflows.
    tooltip(row, description);
  }
  row.addEventListener("click", (e) => {
    e.preventDefault();
    onClick();
  });
  return row;
}

function escapeHtml(s) {
  return String(s).replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[c],
  );
}
