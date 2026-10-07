// Semantic mark comparison against the current browser command engine.
// This is rendered-style evidence, not native input or IME acceptance.
import { parseRichHtml, serializeRichHtml } from "../../sdk/platform/renderer/rich-text-html.ts";
import { setRichInlineMark } from "../../sdk/gui/internal/rich-text/marks.ts";
import { buildOffsetMap } from "../../sdk/platform/text-offsets.ts";

export function probeRichTextMarks() {
  const policy = { dropTags: [], dropAttrPrefixes: [], urlAttrs: [], allowUrl: () => true };
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:-10000px;top:0;font:14px Arial;color:black";
  const reference = document.createElement("div"),
    shared = document.createElement("div");
  reference.contentEditable = "true";
  host.append(reference, shared);
  const previousFocus = document.activeElement;
  const selection = document.getSelection();
  const previousRanges = Array.from({ length: selection.rangeCount }, (_, i) =>
    selection.getRangeAt(i).cloneRange(),
  );
  document.body.append(host);
  const samples = (root) => {
    const map = buildOffsetMap(root);
    const rows = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      const parent = text.parentElement,
        style = getComputedStyle(parent);
      let underline = false,
        strike = false,
        vertical = "baseline";
      for (let node = parent; node !== root; node = node.parentElement) {
        const css = getComputedStyle(node);
        underline ||= css.textDecorationLine.includes("underline");
        strike ||= css.textDecorationLine.includes("line-through");
        if (vertical === "baseline" && css.verticalAlign !== "baseline")
          vertical = css.verticalAlign;
      }
      for (let i = 0; i < text.data.length; i++)
        rows.push([
          map.offsetOf(text, i),
          text.data[i],
          Number(style.fontWeight) >= 600,
          style.fontStyle === "italic",
          underline,
          strike,
          vertical,
        ]);
    }
    return rows;
  };
  let checks = 0;
  const failures = [];
  try {
    for (const [command, tag] of [
      ["bold", "b"],
      ["italic", "i"],
      ["underline", "u"],
      ["strikeThrough", "s"],
      ["subscript", "sub"],
      ["superscript", "sup"],
    ]) {
      for (const enabled of [true, false]) {
        for (const body of ["abcd", "a<em>bc</em>d", '<a href="https://example.test/">abcd</a>']) {
          const source = `<p>${enabled ? body : `<${tag}>${body}</${tag}>`}</p>`;
          for (const [from, to] of [
            [0, 4],
            [1, 3],
            [0, 1],
            [3, 4],
          ]) {
            reference.innerHTML = source;
            const map = buildOffsetMap(reference),
              a = map.pointAt(from, "start"),
              b = map.pointAt(to, "end");
            const range = document.createRange();
            range.setStart(a.node, a.offset);
            range.setEnd(b.node, b.offset);
            reference.focus();
            selection.removeAllRanges();
            selection.addRange(range);
            if (document.queryCommandState(command) !== enabled) document.execCommand(command);
            const parsed = parseRichHtml(source, policy);
            shared.innerHTML = serializeRichHtml(
              setRichInlineMark(parsed.root, { from, to }, command, enabled),
              policy,
            ).html;
            const browser = samples(reference),
              actual = samples(shared);
            checks++;
            if (JSON.stringify(browser) !== JSON.stringify(actual))
              failures.push({
                command,
                enabled,
                source,
                from,
                to,
                browser,
                actual,
                referenceHtml: reference.innerHTML,
                sharedHtml: shared.innerHTML,
              });
          }
        }
      }
    }
  } finally {
    host.remove();
    previousFocus?.focus();
    selection.removeAllRanges();
    for (const range of previousRanges) selection.addRange(range);
  }
  return { checks, failureCount: failures.length, failures: failures.slice(0, 10) };
}
