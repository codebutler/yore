// Rich text for slide text fields. A text object's optional `rich` field
// is an array of runs — { text, b?, i?, u? } — where a '\n' in `text`
// renders as a <br>. Editing happens in a contenteditable (native
// Cmd/Ctrl+B/I/U plus the floating format bar); serializeRich() then walks
// the resulting DOM back into runs, so we never store or inject raw HTML.
//
// DOM-typed driver (a companion module of slide-window.ts's `.hostEl()`
// stage — renderRich/serializeRich build and walk contenteditable DOM):
// checked with the real `dom` lib by tsconfig.drivers.json (whose `files`
// list also exempts it from the no-DOM gate), zero `any`.

export interface RichRun {
  text: string;
  b?: boolean;
  i?: boolean;
  u?: boolean;
}

export function hasFormatting(rich: unknown): rich is RichRun[] {
  return Array.isArray(rich) && rich.some((r: RichRun) => r && (r.b || r.i || r.u));
}

export function richToPlain(rich: unknown): string {
  if (!Array.isArray(rich)) return "";
  return (rich as RichRun[]).map((r) => (r && typeof r.text === "string" ? r.text : "")).join("");
}

export function renderRich(el: HTMLElement, rich: RichRun[]): void {
  el.replaceChildren();
  for (const run of rich) {
    if (!run || typeof run.text !== "string") continue;
    const segments = run.text.split("\n");
    segments.forEach((seg, idx) => {
      if (idx > 0) el.appendChild(document.createElement("br"));
      if (!seg) return;
      const span = document.createElement("span");
      if (run.b) span.style.fontWeight = "bold";
      if (run.i) span.style.fontStyle = "italic";
      if (run.u) span.style.textDecoration = "underline";
      span.textContent = seg;
      el.appendChild(span);
    });
  }
}

export function serializeRich(rootEl: Element): RichRun[] {
  const runs: RichRun[] = [];

  const walk = (node: Node, fmt: { b: boolean; i: boolean; u: boolean }): void => {
    node.childNodes.forEach((child) => {
      if (child.nodeType === Node.TEXT_NODE) {
        const text = child.nodeValue || "";
        if (text) runs.push({ text, ...fmt });
        return;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) return;
      const elc = child as HTMLElement;
      const tag = elc.tagName;
      if (tag === "BR") {
        runs.push({ text: "\n", ...fmt });
        return;
      }
      const st = elc.style;
      const weight = st.fontWeight || "";
      const next = {
        b:
          fmt.b ||
          tag === "B" ||
          tag === "STRONG" ||
          weight === "bold" ||
          parseInt(weight, 10) >= 600,
        i: fmt.i || tag === "I" || tag === "EM" || st.fontStyle === "italic",
        u:
          fmt.u ||
          tag === "U" ||
          (st.textDecoration || "").includes("underline") ||
          (st.textDecorationLine || "").includes("underline"),
      };
      // contenteditable wraps wrapped lines in <div>/<p>; treat the start
      // of such a block as a line break from the preceding content.
      if ((tag === "DIV" || tag === "P") && runs.length && runs[runs.length - 1].text !== "\n") {
        runs.push({ text: "\n", ...fmt });
      }
      walk(elc, next);
    });
  };
  walk(rootEl, { b: false, i: false, u: false });

  // Merge adjacent runs that share the same formatting.
  const merged: RichRun[] = [];
  for (const r of runs) {
    const last = merged[merged.length - 1];
    if (last && last.b === r.b && last.i === r.i && last.u === r.u) last.text += r.text;
    else merged.push({ ...r });
  }
  // Drop a trailing hard newline left by a block wrapper.
  if (merged.length && merged[merged.length - 1].text === "\n") merged.pop();
  return merged;
}
