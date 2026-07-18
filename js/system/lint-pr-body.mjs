// Detect broken screenshot embeds in a GitHub PR description.
//
// Screenshots live on the public pc-screenshots R2 bucket (pub-*.r2.dev) and
// MUST appear as bare Markdown images — `![](url)` — with no HTML, no
// backticks, and never inside a fenced block or a plain link. Every recurrence
// so far was a different hand-retyped corruption of `scripts/screenshot-upload.sh`'s
// verbatim output:
//   - PR #679: the `<img>` cells of an HTML `<table>`, wrapped in backticks.
//   - PR #689: a GFM pipe table whose cells dropped the leading `!` → `[](url)`,
//              which renders as an empty-text link, not an image.
// Prose in CLAUDE.md hasn't stopped it, so this catches every variant
// mechanically (see the screenshot rule in CLAUDE.md). Pure + dependency-free
// so it runs under `bun test` and, as a plain node-importable `.mjs`, from the
// pr-body-check workflow's github-script step alike.

const SCREENSHOT_HOST = /r2\.dev/;

/**
 * @param {string} body  The PR description (Markdown).
 * @returns {string[]}   Human-readable problem descriptions; empty = clean.
 */
export function findBodyImageProblems(body) {
  const text = body || "";
  const problems = [];

  // 1) A screenshot URL in a plain link (no leading `!`) renders as a link,
  //    not an image — the PR #689 bug: `[](url)` / `[text](url)`.
  for (const m of text.matchAll(/(^|[^!])\[[^\]]*\]\((https?:\/\/[^)\s]*r2\.dev[^)\s]*)\)/gm)) {
    problems.push(`Missing the leading \`!\` — \`[](…)\` renders as a link, not an image: ${m[2]}`);
  }

  // 2) A screenshot URL inside an inline code span (single-line backticks)
  //    renders as literal text — the PR #679 bug (backticked cell content).
  for (const m of text.matchAll(/`[^`\n]*r2\.dev[^`\n]*`/g)) {
    problems.push(`Wrapped in backticks (code span) — renders as literal text: ${m[0]}`);
  }

  // 3) A screenshot URL on a line inside a fenced code block renders as literal
  //    text rather than an image.
  let inFence = false;
  text.split("\n").forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      return;
    }
    if (inFence && SCREENSHOT_HOST.test(line)) {
      problems.push(
        `Inside a fenced code block (line ${i + 1}) — renders as literal text, not an image`,
      );
    }
  });

  // 4) HTML image/table tags (raw or entity-escaped) are banned — use bare
  //    Markdown (`![](url)` / a GFM pipe table) instead.
  if (/<img\b/i.test(text) || /&lt;img\b/i.test(text)) {
    problems.push("Uses an `<img>` tag — use bare Markdown `![](url)` instead (no HTML).");
  }
  if (/<table\b/i.test(text) || /&lt;table\b/i.test(text)) {
    problems.push("Uses a `<table>` tag — use a GFM Markdown pipe table instead (no HTML).");
  }

  return [...new Set(problems)];
}
