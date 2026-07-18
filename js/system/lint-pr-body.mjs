// Detect broken screenshot references in a GitHub PR description.
//
// Screenshots live on the public pc-screenshots R2 bucket (pub-*.r2.dev). They
// are referenced in PR bodies as **labelled Markdown links** — `[screenshot](url)`
// — NOT inline images. An agent write to GitHub cannot embed an image: the
// write path strips the `!` from `![](url)` (leaving an empty, invisible link)
// and neutralises `<img>`/`<table>` into backtick-escaped literal text. That's a
// deliberate anti-exfiltration guardrail (auto-loading image embeds are a
// data-exfil vector), so we link instead of embed. This flags the shapes that
// come out broken so the author fixes them into a plain labelled link. Pure +
// dependency-free so it runs under `bun test` and, as a plain node-importable
// `.mjs`, from the pr-body-check workflow's github-script step alike. See the
// screenshot rule in CLAUDE.md.

const SCREENSHOT_HOST = /r2\.dev/;

/**
 * @param {string} body  The PR description (Markdown), as stored on GitHub.
 * @returns {string[]}   Human-readable problem descriptions; empty = clean.
 */
export function findBodyImageProblems(body) {
  const text = body || "";
  const problems = [];

  // 1) An empty-label link to a screenshot — `[](url)`. This is what a stripped
  //    `![](url)` (or a hand-written label-less link) becomes: an invisible
  //    link. Give it a label: `[screenshot](url)`.
  for (const m of text.matchAll(/(^|[^!])\[\s*\]\((https?:\/\/[^)\s]*r2\.dev[^)\s]*)\)/gm)) {
    problems.push(
      `Empty link label — renders invisibly. Use a labelled link \`[screenshot](${m[2]})\`.`,
    );
  }

  // 2) An attempted inline image — `![](url)`. It won't survive the write path
  //    (the `!` is stripped); don't embed, link instead.
  for (const m of text.matchAll(/!\[[^\]]*\]\((https?:\/\/[^)\s]*r2\.dev[^)\s]*)\)/g)) {
    problems.push(
      `Image embed \`![](…)\` won't render (the write path strips the \`!\`). Use a labelled link \`[screenshot](${m[1]})\`.`,
    );
  }

  // 3) A screenshot URL inside an inline code span (single-line backticks) or a
  //    fenced code block renders as literal text, not a clickable link.
  for (const m of text.matchAll(/`[^`\n]*r2\.dev[^`\n]*`/g)) {
    problems.push(`Wrapped in backticks (code span) — renders as literal text: ${m[0]}`);
  }
  let inFence = false;
  text.split("\n").forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      return;
    }
    if (inFence && SCREENSHOT_HOST.test(line)) {
      problems.push(
        `Inside a fenced code block (line ${i + 1}) — renders as literal text, not a link`,
      );
    }
  });

  // 4) HTML image/table tags (raw or entity-escaped) — neutralised by the write
  //    path into literal text. Use a labelled Markdown link instead.
  if (/<img\b/i.test(text) || /&lt;img\b/i.test(text)) {
    problems.push(
      "Uses an `<img>` tag — it's neutralised into literal text. Use a labelled Markdown link `[screenshot](url)`.",
    );
  }
  if (/<table\b/i.test(text) || /&lt;table\b/i.test(text)) {
    problems.push(
      "Uses a `<table>` tag — HTML doesn't survive the write path. Use plain Markdown.",
    );
  }

  return [...new Set(problems)];
}
