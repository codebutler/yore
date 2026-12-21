// Help view (sdk/gui toolkit, DOM-free) — the documentation/help center,
// styled after the classic MSDN Library: a Back/Forward/Home toolbar with a
// Location field (the page's sections as crumbs; type a page's title to go there), dockable panels (the Contents tree, a keyword Index
// with a filter field, and full-text Search), tabbed together left of the
// article pane by default.
//
// Three kinds of content, one window:
//   Applications — one page per app that declares a `help` manifest field.
//   Developer    — the project's reference docs (README + docs/*.md), plus
//                  the Application Index and Scripting Reference generated
//                  from the registry (content.js).
//   Wren         — the Wren language guide, the core library and the App
//                  Classes, built by wren-store.ts from source + authored
//                  docs/wren/ pages.
//   Reference    — every public module of the SDK, in TypeScript and in Wren
//                  (a toolbar switch, shown on these pages only, picks
//                  which, remembered in Prefs), from
//                  the generated catalog sdk-index.json (reference.ts).
//
// The data model — the SDK index loader, the Contents outline build, markdown
// page resolution, and the back/forward navigation history — lives in
// store.ts (pure, headless-importable); this file is UI only: widget
// construction, signal wiring, and the render calls that consume store
// results — see .claude/rules/gui-apps.md "Views are UI-only" (issue #438 W4).
//
// The article pane is a MarkdownView inside an ordinary scrollY() Box: the
// page's markdown becomes a StyledDocument of styled runs rendered as toolkit
// widgets — no HTML, no stylesheet. Links return as href values. Wren and
// TypeScript examples are embeds the view fills with read-only CodeEditors.

import {
  AddressField,
  Box,
  Button,
  CodeEditor,
  Menu,
  Icon,
  DockLayout,
  closePanel,
  dockCenter,
  dockLayout,
  dockSplit,
  dockTabs,
  StatusBar,
  MarkdownView,
  markdownDocument,
  Command,
  ToolbarItem,
  Tree,
  SearchField,
  accentColor as accent,
  foregroundColor as fg,
  windowColor as bgWindow,
  Text,
  ListView,
} from "../../sdk/gui/toolkit.ts";
import { signal, computed, effect, onCleanup, untrack } from "../../sdk/std/signal.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { environmentOf, mountedEnvironmentOf } from "../../sdk/gui/environment.ts";
import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import { isMobile } from "../../sdk/system/environment.ts";
import { APPS as APPS_RAW } from "../../sdk/system/apps.ts";
import { Surf } from "../../sdk/system/scripting/clients.ts";
import { getAppValue, setAppValue } from "../../sdk/system/prefs.ts";
import {
  TITLE,
  ICON_PAGE,
  codeExamples,
  createHelpReference,
  linkifyInlineCode,
  loadMarkdown,
  loadSearchText,
  buildOutline,
  outlineToTreeNodes,
  locationCrumbs,
  locationSuggestions,
  resolveLocation,
  createHelpHistory,
  createHelpSearch,
  buildIndexEntries,
  filterIndexEntries,
  type AppsMap,
  type Outline,
} from "./store.ts";
import { createWrenCatalog, type IndexEntry } from "./wren-store.ts";
import { goToDefinition } from "../../sdk/wren/language/declaration-window.ts";
import { wrenLibrary } from "../../sdk/wren/language/desktop.ts";
import { wireCodeLanguage } from "../../sdk/wren/language/editor.ts";
import { createWrenLanguageService } from "../../sdk/wren/language/service.ts";
import type { HelpRef } from "../../sdk/wren/language/types.ts";

/** A Wren example's one unit: each example is a program of its own. */
const EXAMPLE_UNIT = "example";
import type { ReferenceLanguage } from "./reference-catalog.ts";
import {
  REFERENCE_OVERVIEW,
  referenceClassTopic,
  referenceIndexEntries,
  referenceLinkMap,
} from "./reference.ts";

/** The path bar's height, which the language picker beside it shares. */
const TOOLBAR_FIELD_HEIGHT = 24;

/** Contents, Index and Search tabbed together in the old sidebar's column
 *  (224px fits the three tabs), left of the article. */
const HELP_DEFAULT_LAYOUT = dockLayout(
  dockSplit("x", [dockTabs(["contents", "index", "search"]), dockCenter()], [224, 1]),
);

// The registry's inferred literal type has no string index — the help pages
// look apps up dynamically by id.
const APPS = APPS_RAW as AppsMap;

export interface HelpView {
  /** Deep-link into a topic (null → welcome, or keep the current page). */
  navigate(value: string | null): Promise<void>;
  /** Open the page for Wren class `name` (the Wren overview when none covers
   *  it); see WrenCatalog.classTopic. */
  navigateToClass(name: string): Promise<void>;
  dispose(): void;
}

function helpView(
  cx: ViewCx,
  content: AppFactoryContext["content"],
): Omit<HelpView, "dispose"> & { root: Window } {
  const readText = content.readText;
  // The generated catalog exceeds the process content reader's text limit.
  // The mounted UI asset service resolves it in both the browser and native
  // checkout, and validates the native checkout boundary.
  const reference = createHelpReference(async (path) => {
    const bytes = await environmentOf(cx.window).services.assets.read(path);
    const json: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return json;
  });
  const helpHistory = createHelpHistory();
  let disposed = false;
  onCleanup(() => (disposed = true));
  function ownCompletion(
    completion: Promise<unknown>,
    environment: ReturnType<typeof mountedEnvironmentOf>,
  ): void {
    if (environment) environment.retirement.own(completion);
    else
      completion.catch((error: unknown) => {
        try {
          console.error("[help] navigation failed:", error);
        } catch {
          /* A detached view's diagnostic must not create another rejection. */
        }
      });
  }
  function ownNavigation(run: () => unknown): void {
    const environment = mountedEnvironmentOf(cx.window);
    const completion = run();
    if (completion instanceof Promise) ownCompletion(completion, environment);
  }
  const wren = createWrenCatalog(APPS_RAW, readText);

  let outline: Outline = { nodes: [], labelOf: new Map(), parentOf: new Map(), leaves: [] };

  const expanded = new Set<string>(["grp:apps", "grp:wren", "grp:ref", "grp:dev"]);

  // The Reference's language, remembered across sessions. A deep link from a
  // Wren editor shows Wren without changing what the reader chose.
  const storedLanguage = getAppValue("help", "referenceLanguage");
  const language = signal<ReferenceLanguage>(storedLanguage === "wren" ? "wren" : "ts");
  const isReferencePage = (value: string | null) =>
    value === REFERENCE_OVERVIEW || !!value?.startsWith("ref:");
  let refLinks = new Map<string, string>();

  const currentSig = signal<string | null>(null); // mirrors helpHistory.current() for bindings
  const canBack = signal(false);
  const canForward = signal(false);
  // The Location field: the page's sections as crumbs, and a page's title
  // typed (with suggestions) to go there.
  const location = new AddressField({
    label: "Location",
    typeLabel: "Type a page title",
    browseLabel: "Show the location",
  })
    .placeholder("Type a page title")
    .h(TOOLBAR_FIELD_HEIGHT)
    .onNavigate((page) => {
      select(page);
    })
    .onInput((text) => location.completions(locationSuggestions(outline, text)))
    .onSubmit((text) => {
      const page = resolveLocation(outline, text);
      if (page) select(page);
      else location.edit(text);
    });
  function showLocation(value: string | null): void {
    location
      .value(value ?? "")
      .crumbs(value ? locationCrumbs(outline, value) : [])
      .editText(value ? (outline.labelOf.get(value) ?? "") : "");
  }
  // The language switch changes only the Reference's pages.
  const onReferencePage = computed(() => isReferencePage(currentSig.get()));
  const indexEntries = signal<readonly IndexEntry[]>([]);
  const indexQuery = signal("");
  const searchQuery = signal("");
  const searchResults = signal<readonly { value: string; label: string }[]>([]);
  const searchStatus = signal("Type a word or two to search every page.");
  const search = createHelpSearch(
    () => outline,
    (value) => loadSearchText(value, APPS, reference.catalog(), wren, readText),
  );

  const mobile = isMobile();
  const closeMobileDrawer = () => {
    if (!mobile) return;
    dock.close("contents");
    dock.close("index");
    dock.close("search");
  };

  const tree = new Tree()
    .padY(4)
    .foreground(fg(0.9))
    .onSelect((id, kind) => {
      if (kind === "leaf") {
        select(id);
        closeMobileDrawer();
      }
    })
    .onToggle((id, isExpanded) => {
      if (isExpanded) expanded.add(id);
      else expanded.delete(id);
      // A toggle keeps the tree's own selection: from the keyboard it is the
      // branch just opened or closed, and snapping it back to the open
      // article would lose the user's place mid-walk.
      renderTree(false);
    });

  function renderTree(showCurrent = true): void {
    tree.nodes(outlineToTreeNodes(outline.nodes, expanded)).expanded([...expanded]);
    const cur = helpHistory.current();
    if (showCurrent && cur != null) tree.value(cur);
  }

  // help:// links inside the rendered page route back into the tree; http(s)
  // links open in Surf. onLink consumes every link, so a page's links never
  // reach the desktop's default opener.
  const article = new MarkdownView().onLink((href) => {
    if (href.startsWith("help://")) {
      select(href.slice("help://".length));
    } else if (/^https?:\/\//.test(href)) {
      ownNavigation(() => Surf.openTab({ url: href }));
    }
  });
  const articlePane = new Box()
    .grow()
    .minW(0)
    .minH(0)
    .scrollY()
    .background(bgWindow())
    .child(article);

  /** Hover and Go to Definition in one Wren example: its own program. */
  function wireExample(editor: CodeEditor, source: string): void {
    const service = createWrenLanguageService({
      library: () => wrenLibrary().get(),
      provider: { units: () => [{ id: EXAMPLE_UNIT, source }] },
    });
    const navigation = {
      app: "help",
      service,
      goTo: (place: { line: number; col: number }) => {
        editor.setSelection({ line: place.line, col: place.col });
        editor.focus();
      },
      openHelp: (help: HelpRef) => {
        ownNavigation(() => navigateToClass(help.wrenClass));
      },
    };
    const code = wireCodeLanguage(editor, {
      service,
      unit: EXAMPLE_UNIT,
      window: cx.window,
      readOnly: true,
      goTo: (definition) => {
        ownNavigation(() => goToDefinition(definition, navigation));
      },
      openHelp: navigation.openHelp,
    });
    editor.onKeyStroke((key) => {
      if (key.kind !== "down" || key.key !== "F12" || key.shift || key.ctrl || key.alt || key.meta)
        return;
      return code.goToDefinition() ? { type: "consume" } : undefined;
    });
  }

  async function renderContent(value: string): Promise<void> {
    let md: string;
    const lang = language.get();
    try {
      md = await loadMarkdown(value, APPS, reference.catalog(), lang, wren, readText);
    } catch (err) {
      md = `# Couldn't load this page\n\n\`\`\`\n${String(err)}\n\`\`\``;
    }
    // Stale-guard: a faster click (or a language switch) may have moved on
    // while we awaited, or the window closed.
    if (disposed || helpHistory.current() !== value || language.get() !== lang) return;
    // Wren pages cross-link the core classes first; every page links the
    // reference's modules and classes.
    const all = value.startsWith("wren") ? new Map([...refLinks, ...wren.linkMap()]) : refLinks;
    // A page does not link to itself.
    const links = new Map([...all].filter(([, target]) => target !== value));
    const built = codeExamples(markdownDocument(linkifyInlineCode(md, links)));
    // The page's examples are read-only editors in its embed blocks. A Wren
    // one reads like code in an editor: hover says what a name is, F12 and
    // the right-click menu go to its definition or its Help page.
    article.clearEmbeds();
    for (const [key, example] of built.examples) {
      const editor = new CodeEditor()
        .language(example.language)
        .doc(example.text)
        .readOnly(true)
        .fitContent()
        .mT(4)
        .mB(14);
      if (example.language === "wren") wireExample(editor, example.text);
      article.embed(key, editor);
    }
    article.document(built.document);
    articlePane.scrollTo(0, 0);
  }

  // Reflect the active topic in the tree, the Index list, the window title,
  // and the locator.
  function syncSelection(value: string): void {
    // The tree reveals a page it did not select itself: it opens the page's
    // folders (onToggle above mirrors them into `expanded`) and scrolls the
    // row in, once the Contents tab is showing.
    renderTree();
    currentSig.set(value);
    // An Overview page is named by its section (a module's is the module).
    const own = outline.labelOf.get(value);
    const label =
      own === "Overview" ? (outline.labelOf.get(outline.parentOf.get(value) ?? "") ?? own) : own;
    cx.window.title(label && value !== "welcome" ? `Help — ${label}` : TITLE);
    showLocation(value);
  }

  // Central navigation. `push` records history (off for back/forward replay).
  function select(value: string, push = true): void {
    const environment = mountedEnvironmentOf(cx.window);
    if (!helpHistory.push(value, push)) return;
    syncSelection(value);
    updateNav();
    ownCompletion(renderContent(value), environment);
  }

  function updateNav(): void {
    canBack.set(helpHistory.canBack());
    canForward.set(helpHistory.canForward());
  }

  function goBack(): void {
    const environment = mountedEnvironmentOf(cx.window);
    const next = helpHistory.goBack();
    if (next == null) return;
    syncSelection(next);
    updateNav();
    ownCompletion(renderContent(next), environment);
  }
  function goForward(): void {
    const environment = mountedEnvironmentOf(cx.window);
    const next = helpHistory.goForward();
    if (next == null) return;
    syncSelection(next);
    updateNav();
    ownCompletion(renderContent(next), environment);
  }

  // ── Commands and the toolbar slot ───────────────────────────────────
  // Back, Forward and Home are toolbar commands. Alt+arrow is not used: Alt
  // chords pass through text fields, and the Index and Search fields are
  // SearchFields, where Alt+Left/Right move by word on macOS. Same choice as
  // Surf and Filer.
  const win = cx.window;
  win.addCommand(
    new Command("help.back", "Back")
      .icon("arrow-left")
      .group("Navigate")
      .shortcut("mod+[")
      .bindEnabled(canBack)
      .onRun(goBack),
  );
  win.addCommand(
    new Command("help.forward", "Forward")
      .icon("arrow-right")
      .group("Navigate")
      .shortcut("mod+]")
      .bindEnabled(canForward)
      .onRun(goForward),
  );
  win.addCommand(
    new Command("help.home", "Home")
      .icon("home")
      .group("Navigate")
      .shortcut("mod+shift+h")
      .onRun(() => {
        select("welcome");
      }),
  );
  /** The reader's own choice (a deep link changes it without storing it). */
  const chooseLanguage = (lang: ReferenceLanguage) => {
    language.set(lang);
    setAppValue("help", "referenceLanguage", lang);
  };
  const languages: Array<[ReferenceLanguage, string, string]> = [
    ["ts", "help.language-typescript", "TypeScript"],
    ["wren", "help.language-wren", "Wren"],
  ];
  for (const [lang, id, label] of languages)
    win.addCommand(
      new Command(id, label)
        .group("Reference")
        .tooltip("Show the API Reference in " + label)
        .indicator("radio")
        .bindEnabled(onReferencePage)
        .bindChecked(computed(() => language.get() === lang))
        .onRun(() => {
          chooseLanguage(lang);
        }),
    );
  win.titleCommands([]);

  // A labeled picker (Wrench's `Run: Form1▾`) over the two language
  // commands, framed like the path bar beside it and as tall, so their
  // borders line up.
  const languageSwitch = () =>
    new Button()
      .look("tool")
      .dropdown()
      .bindText(computed(() => (language.get() === "wren" ? "Wren" : "TypeScript")))
      .tooltip("The language the API Reference is shown in")
      .menu(
        new Menu().replaceItems([
          new Menu("Reference Language").header(),
          ...languages.map(([, id]) => {
            const command = win.command(id);
            if (!command) throw new Error(`Missing Help language command ${id}`);
            return command.menuItem();
          }),
        ]),
      )
      .flexNone()
      .h(TOOLBAR_FIELD_HEIGHT)
      .boxBorder()
      .border(accent(0.35))
      .background(accent(0.06));
  win.addToolbarItem(
    new ToolbarItem("help.locator", "Location")
      .icon("book-open")
      // The same address field as Filer's path and Surf's address.
      .content(new Box().grow().minW(0).flexRow().items("center").child(location)),
  );
  // The switch shows only on the Reference's pages. An item without content
  // takes no room on the toolbar, and a content it gives up is disposed, so
  // each return to the Reference makes the switch again.
  const languageItem = new ToolbarItem("help.language", "Reference language").icon("script");
  win.addToolbarItem(languageItem);
  effect(() => {
    const show = onReferencePage.get();
    untrack(() => languageItem.content(show ? languageSwitch() : null));
  });
  win.toolbar(["help.back", "help.forward", "help.home", "help.locator", "help.language"], {
    id: "main",
  });

  // A switch re-labels the Reference's classes (`LocalDate` is Wren's
  // `Date`) and shows the open page in the new language.
  let seenLanguage = language.get();
  effect(() => {
    const lang = language.get();
    if (lang === seenLanguage) return;
    seenLanguage = lang;
    outline = buildOutline(APPS, reference.catalog(), lang, wren);
    showLocation(untrack(() => currentSig.get()));
    renderTree();
    const cur = helpHistory.current();
    if (cur != null) {
      syncSelection(cur);
      if (isReferencePage(cur)) ownNavigation(() => renderContent(cur));
    }
  });

  // ── Panels: Contents tree + Index + Search ─────────────────────────
  const indexRows = computed(() => filterIndexEntries(indexEntries.get(), indexQuery.get()));
  const indexKey = (entry: { label: string; value: string }) =>
    `${entry.label}\u0000${entry.value}`;
  const indexList = new ListView<string>()
    .noBorder()
    .virtual({ estimateSize: 26 })
    .bindValue(
      computed(() => {
        const current = currentSig.get();
        const entry = indexRows.get().find((candidate) => candidate.value === current);
        return entry ? indexKey(entry) : null;
      }),
    )
    .onChange((key) => {
      const entry = indexRows.get().find((candidate) => indexKey(candidate) === key);
      if (entry) {
        select(entry.value);
        closeMobileDrawer();
      }
    })
    .onRowNeeded(({ index, row }) => {
      row.h(26).boxBorder().padY(0).nowrap();
      row.child(new Text(indexRows.get()[index]?.label ?? "").style("inline").ellipsis());
    })
    .bindRows(
      computed(() => indexRows.get().map((entry) => ({ id: indexKey(entry), label: entry.label }))),
    )
    .grow()
    .minH(0);
  const indexPane = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .child(
      new SearchField({ placeholder: "Type a keyword" })
        .bindValue(indexQuery)
        .onInput((value) => {
          indexQuery.set(value);
        })
        .flexNone()
        .borderBottom(accent(0.15)),
    )
    .child(indexList);

  // Full text: debounced, and stale-guarded so a slow first build (it loads
  // every page once) never overwrites a newer query's results.
  let searchSeq = 0;
  let searchTimer: ReturnType<typeof setTimeout> | null = null;
  effect(() => {
    const q = searchQuery.get().trim();
    if (searchTimer) clearTimeout(searchTimer);
    if (!q) {
      // A search already in flight — the slow first index build — must not
      // publish results after the field is cleared. Bumping the sequence
      // makes its stale check fail.
      searchSeq++;
      searchResults.set([]);
      searchStatus.set("Type a word or two to search every page.");
      return;
    }
    const seq = ++searchSeq;
    const environment = mountedEnvironmentOf(cx.window);
    searchTimer = setTimeout(() => {
      if (disposed) return;
      searchStatus.set("Searching…");
      ownCompletion(
        search.search(q).then((hits) => {
          if (disposed || seq !== searchSeq) return;
          searchResults.set(hits);
          searchStatus.set(
            hits.length
              ? `${String(hits.length)} page${hits.length === 1 ? "" : "s"}`
              : "No pages match.",
          );
        }),
        environment,
      );
    }, 250);
  });
  onCleanup(() => {
    searchSeq++;
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = null;
  });
  const searchPane = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .child(
      new SearchField({ placeholder: "Search all pages" })
        .bindValue(searchQuery)
        .onInput((value) => {
          searchQuery.set(value);
        })
        .flexNone()
        .borderBottom(accent(0.15)),
    )
    .child(new Text().padX(10).padY(4).size(13).foreground(fg(0.6)).bindText(searchStatus))
    .child(
      new ListView<string>()
        .noBorder()
        .bindValue(computed(() => currentSig.get()))
        .onChange((value) => {
          if (typeof value !== "string") return;
          select(value);
          closeMobileDrawer();
        })
        .onRowNeeded(({ index, row }) => {
          row.leading(new Icon(ICON_PAGE.replace(/^px-/, "")).w(14).h(14).opacity(0.7)).nowrap();
          row.child(
            new Text()
              .style("inline")
              .text(searchResults.get()[index]?.label ?? "")
              .ellipsis(),
          );
        })
        .bindRows(
          computed(() => searchResults.get().map((hit) => ({ id: hit.value, label: hit.label }))),
        )
        .grow()
        .minH(0),
    );

  // ── Assembly ────────────────────────────────────────────────────────
  // The panels dock, tab, float and auto-hide like Viewer's; Panels▾ at the
  // end of the status bar opens a closed one. On mobile, default all side
  // panels closed so the reading pane gets the full 390px viewport.
  const defaultLayout = mobile
    ? closePanel(closePanel(closePanel(HELP_DEFAULT_LAYOUT, "contents"), "index"), "search")
    : HELP_DEFAULT_LAYOUT;
  const dock = new DockLayout({
    persistKey: mobile ? "help.dock.mobile" : "help.dock",
    defaultLayout,
  })
    .panel({
      id: "contents",
      title: "Contents",
      minWidth: 150,
      // The tree scrolls itself, so its focus ring stays at the panel's edge.
      content: tree.grow().minH(0),
    })
    .panel({ id: "index", title: "Index", minWidth: 150, content: indexPane })
    .panel({ id: "search", title: "Search", minWidth: 150, content: searchPane })
    .floating()
    .center(articlePane)
    .grow()
    .minW(0)
    .minH(0);

  const status = new StatusBar().child(new Box().grow()).child(dock.panelsButton());

  cx.window.fill().minH(0);
  const root = cx.window.child(dock).child(status);

  let loaded = false;
  async function load(): Promise<void> {
    if (loaded) return;
    await Promise.all([reference.ensureLoaded(), wren.ensureLoaded()]);
    if (disposed) return;
    loaded = true;
    const catalog = reference.catalog();
    refLinks = catalog ? referenceLinkMap(catalog) : new Map<string, string>();
    outline = buildOutline(APPS, catalog, language.get(), wren);
    showLocation(untrack(() => currentSig.get()));
    indexEntries.set(
      buildIndexEntries(outline, [
        ...wren.indexEntries(),
        ...(catalog ? referenceIndexEntries(catalog) : []),
      ]),
    );
    renderTree();
  }

  async function navigate(value: string | null): Promise<void> {
    await load();
    if (disposed) return;
    select(value || helpHistory.current() || "welcome");
  }

  async function navigateToClass(name: string): Promise<void> {
    await load();
    if (disposed) return;
    const catalog = reference.catalog();
    const topic = wren.classTopic(name, (n) => (catalog ? referenceClassTopic(catalog, n) : null));
    // A Wren editor asked: show the Wren side, without storing it as the
    // reader's choice.
    if (topic && isReferencePage(topic)) language.set("wren");
    await navigate(topic ?? "wren");
  }

  return { root, navigate, navigateToClass };
}

export function buildHelpView(window: Window, content: AppFactoryContext["content"]): HelpView {
  const {
    handle: { navigate, navigateToClass },
    dispose,
  } = mountView(window, (cx) => helpView(cx, content));
  return { navigate, navigateToClass, dispose };
}
