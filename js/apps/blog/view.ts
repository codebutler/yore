// Blog view (sdk/gui toolkit, DOM-free) — development narratives from
// blog/*.md. Left rail: searchable post list. Right: markdown article in a
// WebView (trusted in-repo content; same shape as Help / Omnia).

import {
  Window,
  Box,
  Label,
  Span,
  Input,
  Icon,
  Toolbar,
  NavGroup,
  ListRow,
  SplitView,
  StatusBar,
  WebView,
  EmptyState,
  signal,
  computed,
  bindWidget,
  accent,
  fg,
  bgWindow,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import { loadAppModule } from "../../app-registry.ts";
import {
  TITLE,
  BLOG_CSS,
  createBlogHistory,
  loadBlogIndex,
  buildPostFtsIndex,
  indexingStatus,
  renderPostHtml,
  postsMatching,
  statusFor,
  findPost,
  type BlogFtsIndex,
} from "./store.ts";
import { formatBlogDate, type BlogPostMeta } from "./posts.ts";

export interface BlogView {
  /** Deep-link to a post slug, or null/welcome for the home page. */
  navigate(slug: string | null): Promise<void>;
  dispose(): void;
}

function blogView(cx: ViewCx): { root: Window; navigate(slug: string | null): Promise<void> } {
  const history = createBlogHistory();
  const allPosts = signal<BlogPostMeta[]>([]);
  const ftsIndex = signal<BlogFtsIndex | null>(null);
  const query = signal("");
  const selected = signal<string | null>(null);
  const canBack = signal(false);
  const canForward = signal(false);
  const status = signal("Loading…");
  const listTick = signal(0);
  let loadToken = 0;
  let catalogReady: Promise<void> | null = null;

  const filtered = computed(() => postsMatching(allPosts.get(), query.get(), ftsIndex.get()));

  const searchInput = new Input({ bare: true })
    .grow()
    .attr("autocomplete", "off")
    .attr("spellcheck", "false")
    .placeholder("Search posts…");
  searchInput.onInput((v) => {
    query.set(v);
    listTick.set(listTick.get() + 1);
    status.set(statusFor(allPosts.get(), filtered.get(), v));
  });

  const article = new WebView().css(BLOG_CSS).onLink((href) => {
    if (href.startsWith("blog:")) {
      void select(href.slice("blog:".length) || "welcome");
    } else if (/^https?:\/\//.test(href)) {
      void loadAppModule("surf").then((m) => m?.openUrl?.(href) ?? m?.show?.());
    }
  });
  const articlePane = new Box().grow().minW(0).minH(0).scrollY().bg(bgWindow()).child(article);

  async function ensureCatalog(): Promise<void> {
    if (!catalogReady) {
      catalogReady = (async () => {
        try {
          // Metadata first so the list paints; then invert post bodies for FTS.
          const posts = await loadBlogIndex();
          allPosts.set(posts);
          status.set(indexingStatus(posts));
          listTick.set(listTick.get() + 1);
          const fts = await buildPostFtsIndex(posts);
          ftsIndex.set(fts);
          status.set(statusFor(posts, postsMatching(posts, query.get(), fts), query.get()));
          listTick.set(listTick.get() + 1);
        } catch (err) {
          status.set("Couldn’t load post index");
          console.error("[blog] index load failed", err);
        }
      })();
    }
    await catalogReady;
  }

  async function renderContent(value: string): Promise<void> {
    const token = ++loadToken;
    let html: string;
    let title: string;
    try {
      ({ html, title } = await renderPostHtml(value, allPosts.get()));
    } catch (err) {
      html = `<div class="md-doc"><h1>Couldn't load this post</h1><pre>${String(err)}</pre></div>`;
      title = TITLE;
    }
    if (token !== loadToken || history.current() !== value) return;
    article.loadHtml(html);
    articlePane.resetScroll(0);
    cx.chrome.setTitle(title);
  }

  function updateNav(): void {
    canBack.set(history.canBack());
    canForward.set(history.canForward());
  }

  async function select(value: string): Promise<void> {
    const next = value || "welcome";
    if (!history.push(next, true)) return;
    await showCurrent(next);
  }

  async function showCurrent(value: string): Promise<void> {
    selected.set(value === "welcome" ? null : value);
    updateNav();
    listTick.set(listTick.get() + 1);
    await renderContent(value);
  }

  cx.action("back", () => {
    const next = history.goBack();
    if (next == null) return;
    void showCurrent(next);
  });
  cx.action("forward", () => {
    const next = history.goForward();
    if (next == null) return;
    void showCurrent(next);
  });
  cx.action("home", () => void select("welcome"));
  cx.bindKeys({
    escape: "home",
  });

  const navGroup = new NavGroup({
    gap: 2,
    back: { tooltip: "Back", enabled: canBack, onClick: () => cx.dispatch("back") },
    forward: { tooltip: "Forward", enabled: canForward, onClick: () => cx.dispatch("forward") },
    home: { tooltip: "Home", onClick: () => cx.dispatch("home") },
  });
  const toolbar = new Toolbar()
    .gap(6)
    .child(navGroup)
    .child(
      new Box()
        .grow()
        .minW(0)
        .flexRow()
        .items("center")
        .gap(6)
        .padX(8)
        .child(new Icon("search").w(14).h(14).opacity(0.55).flexNone())
        .child(searchInput),
    );

  const listPane = bindWidget(() => {
    listTick.get();
    const rows = filtered.get();
    const col = new Box().flexCol().padY(4);
    if (!rows.length) {
      const msg = allPosts.get().length
        ? "No matching posts. Try a different search."
        : "No posts yet.";
      col.child(new EmptyState(msg).padX(16).padY(16));
      return col;
    }
    for (const post of rows) {
      col.child(postRow(post, selected, () => void select(post.slug)));
    }
    return col;
  });

  const leftPane = new Box()
    .flexNone()
    .w(280)
    .flexCol()
    .minH(0)
    .bg(accent(0.04))
    .child(new Box().grow().scrollY().cls("yore-scroll-thin").child(listPane));

  const split = new SplitView(leftPane, articlePane, {
    persistKey: "blog.sidebar.w",
    min: 200,
    max: 480,
  })
    .grow()
    .minH(0);

  const root = new Window(cx.chrome)
    .fill()
    .minH(0)
    .child(toolbar.flexNone())
    .child(split)
    .child(new StatusBar().child(new Label().size(13).color(fg(0.7)).bindText(status)));

  async function navigate(slug: string | null): Promise<void> {
    await ensureCatalog();
    if (slug && findPost(allPosts.get(), slug)) {
      await select(slug);
    } else {
      await select(history.current() || "welcome");
    }
  }

  return { root, navigate };
}

function postRow(
  post: BlogPostMeta,
  selected: ReturnType<typeof signal<string | null>>,
  onClick: () => void,
): ListRow {
  const summary = post.summary || post.tags.slice(0, 3).join(", ");
  return new ListRow({
    selected: computed(() => selected.get() === post.slug),
    onClick,
    borderBottom: true,
  })
    .padY(8)
    .items("start")
    .child(
      new Box()
        .flexCol()
        .gap(2)
        .minW(0)
        .grow()
        .child(new Span().text(post.title).weight(600).size(14).ellipsis())
        .child(
          new Span()
            .text(formatBlogDate(post.date, post.slug) + (summary ? ` — ${summary}` : ""))
            .size(12)
            .color(fg(0.6))
            .ellipsis(),
        ),
    );
}

export function buildBlogView(chrome: WindowChrome): BlogView {
  const { navigate, dispose } = mountView(chrome, blogView);
  return { navigate, dispose };
}
