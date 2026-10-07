// import "lib/markdown" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record PageDocOptions {
  html as Bool or Null
}

// Markdown to HTML for exported documents, served pages and HTML readers.
class Markdown {
  // The stylesheet of a Markdown page: the `.md-doc` document look `page`
  // applies.
  static MARKDOWN_CSS = "\n  .md-doc {\n    font-family: 'Cairo', sans-serif;\n    font-size: 16px;\n    /* Pinned so the look never picks up an inherited chrome tracking. */\n    letter-spacing: normal;\n    line-height: 1.55;\n    padding: 32px 40px;\n    max-width: 680px;\n    color: rgb(var(--c-fg));\n    background: var(--bg-window, #f2f6fa);\n  }\n  h1, h2, h3 {\n    font-family: 'Workbench', monospace;\n    color: rgb(var(--c-accent));\n    margin: 0 0 16px;\n    letter-spacing: 0.04em;\n  }\n  h1 { font-size: 28px; }\n  h2 { font-size: 22px; }\n  h3 { font-size: 18px; }\n  p { margin: 0 0 14px; }\n  ul, ol { margin: 0 0 14px; padding-left: 28px; }\n  li { margin: 0 0 4px; }\n  a { color: rgb(var(--c-accent)); }\n  strong { color: rgb(var(--c-fg)); font-weight: 600; }\n  img { vertical-align: -3px; height: 1.1em; width: auto; margin: 0 2px; }\n  img[src$=\".png\"], img[src$=\".webp\"] { border-radius: 2px; }\n  code {\n    font-family: var(--font-mono);\n    letter-spacing: 0;\n    background: rgb(var(--c-accent) / 0.08);\n    padding: 1px 6px;\n    border-radius: 2px;\n    font-size: 0.92em;\n  }\n  h4, h5, h6 {\n    font-family: 'Workbench', monospace;\n    color: rgb(var(--c-accent));\n    margin: 0 0 12px;\n    letter-spacing: 0.04em;\n  }\n  h4 { font-size: 16px; }\n  h5 { font-size: 14px; }\n  h6 { font-size: 13px; opacity: 0.8; }\n  li > ul, li > ol { margin: 4px 0 0; }\n  blockquote {\n    margin: 0 0 14px;\n    padding: 2px 16px;\n    border-left: 3px solid rgb(var(--c-accent) / 0.5);\n    color: rgb(var(--c-fg) / 0.8);\n  }\n  hr { border: 0; border-top: 1px solid rgb(var(--c-fg) / 0.2); margin: 20px 0; }\n  pre {\n    margin: 0 0 14px;\n    padding: 12px 14px;\n    background: rgb(var(--c-accent) / 0.08);\n    border-radius: 4px;\n    overflow-x: auto;\n  }\n  /* Fenced code blocks: the <pre> owns the block backdrop, so the inner\n     <code> drops the inline pill styling. */\n  pre code { background: none; padding: 0; font-size: 0.88em; line-height: 1.45; }\n  table { border-collapse: collapse; margin: 0 0 14px; font-size: 0.95em; }\n  th, td { border: 1px solid rgb(var(--c-fg) / 0.2); padding: 5px 10px; text-align: left; }\n  th { background: rgb(var(--c-accent) / 0.1); font-weight: 600; }\n  del { opacity: 0.6; }\n  li > input[type=\"checkbox\"] { margin-right: 6px; vertical-align: middle; }\n"

  // Extra styles for a whole article (Beacon's posts): real figures, a meta
  // line, tag pills. Pass it to `page`.
  static ARTICLE_CSS = "\n  .md-doc img {\n    height: auto;\n    max-width: 100%;\n    width: auto;\n    display: block;\n    margin: 14px 0;\n    vertical-align: middle;\n    border: 1px solid rgb(var(--c-fg) / 0.2);\n    border-radius: 2px;\n    background: rgb(var(--c-fg) / 0.04);\n  }\n  .md-doc audio,\n  .md-doc video {\n    display: block;\n    max-width: 100%;\n    margin: 14px 0;\n  }\n  .md-doc .blog-meta {\n    font-family: 'VT323', monospace;\n    font-size: 14px;\n    letter-spacing: normal;\n    color: rgb(var(--c-fg) / 0.7);\n    margin: -8px 0 18px;\n    padding-bottom: 10px;\n    border-bottom: 1px solid rgb(var(--c-fg) / 0.15);\n  }\n  .md-doc .blog-meta a { color: rgb(var(--c-accent)); }\n  .md-doc .blog-tags { margin: 0 0 14px; }\n  .md-doc .blog-tag {\n    display: inline-block;\n    font-family: 'VT323', monospace;\n    font-size: 13px;\n    letter-spacing: normal;\n    padding: 1px 8px;\n    margin: 0 6px 4px 0;\n    border-radius: 2px;\n    background: rgb(var(--c-accent) / 0.12);\n    color: rgb(var(--c-accent));\n  }\n"

  // `s` with the characters HTML reads as markup (`& < > " '`) written as
  // entities.
  static escapeHtml(s as String) as String

  // Markdown text as HTML.
  static toHtml(md as String) as String

  // Whether Markdown contains authored HTML requiring a sandboxed HTML
  // reader. Includes inline tags; ignores comments, code and escaped markup.
  static markdownContainsHtml(md as String) as Bool

  // A whole HTML document around `bodyHtml`: the desktop's fonts, colours and
  // Markdown look, plus `extraCss`.
  static page(bodyHtml as String) as String

  // A whole HTML document around `bodyHtml`: the desktop's fonts, colours and
  // Markdown look, plus `extraCss`.
  static page(bodyHtml as String, extraCss as String) as String

  // Whether `path` names an HTML page (`.html`, `.htm`) rather than a
  // Markdown one.
  static isHtmlPath(path as String) as Bool

  // A web page's body in the page look: Markdown is converted first, HTML
  // (`html` true) goes in as it is.
  static pageDocument(body as String) as String

  // A web page's body in the page look: Markdown is converted first, HTML
  // (`html` true) goes in as it is.
  static pageDocument(body as String, options as PageDocOptions) as String
}
