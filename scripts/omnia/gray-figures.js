// Pure helper: recognize a Gray's Anatomy figure-caption block in the OCR text
// and turn it into <figure>/<img> markup keyed by figure number, recording the
// Commons file the optional "Omnia Images" disc must supply. The anatomy
// counterpart to wiki-images.js (which does the same for EB1911 plates). No
// imports — must stay importable headless, and is bun-tested in isolation.
//
// The 1918 (20th ed.) text labels each plate with a centered caption block,
// e.g. "Fig. 5. — Diagram showing the reduction in number of the chromosomes…"
// (the OCR varies the dash and occasionally reads "FIG"/"FiG"). Wikimedia
// Commons hosts that same edition's scans under the canonical name
// "Gray<N>.png" — figure N in the book is File:Gray<N>.png — so keying the
// caption to a Commons file is a direct number→filename map. The hard part
// #323 calls out is recognizing the caption + number reliably; that lives here.

// Em dash / en dash / hyphen — the OCR uses all three between number and text.
const DASH = "\\u2014\\u2013-";
// A caption block: "Fig"/"FIG"/"FiG", optional ".", the figure number, an
// optional ".", then a dash and the caption prose. Plural "Figs." captions
// (which span a figure range) are intentionally not matched — they can't be
// keyed to one scan, so they stay inline prose.
const CAPTION_RE = new RegExp(`^[Ff][Ii][Gg]\\.?\\s*(\\d{1,4})\\s*\\.?\\s*[${DASH}]\\s*(.*)$`);

// Gray's Anatomy (1918) has 1247 numbered figures; reject anything past that as
// an OCR misread rather than a real plate reference.
const MAX_FIGURE = 1247;

/**
 * Parse a (whitespace-collapsed) text block as a figure caption.
 * @param {string} block
 * @returns {{ num: number, caption: string } | null}
 */
export function parseFigureCaption(block) {
  const m = block.replace(/\s+/g, " ").trim().match(CAPTION_RE);
  if (!m) return null;
  const num = Number(m[1]);
  if (!num || num > MAX_FIGURE) return null;
  return { num, caption: m[2].replace(/\s+/g, " ").trim() };
}

/** Canonical Commons filename for figure `num`. */
export function commonsFile(num) {
  return `Gray${num}.png`;
}
/** On-disc filename (under the images disc's anatomy/ dir) for figure `num`. */
export function onDiscName(num) {
  return `Gray${num}.png`;
}

function escapeHtml(t) {
  return t
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * <figure> markup for figure `num` with the given caption. The reader resolves
 * data-omnia-img off the optional images disc (hydrateFigures in the Omnia app)
 * and shows the figcaption alone when the disc isn't installed.
 * @param {number} num
 * @param {string} caption
 */
export function figureMarkup(num, caption) {
  const name = onDiscName(num);
  const label = caption ? `Fig. ${num}.—${caption}` : `Fig. ${num}`;
  const alt = ` alt="${escapeHtml(label)}"`;
  const cap = `<figcaption>${escapeHtml(label)}</figcaption>`;
  return `<figure class="omnia-fig"><img data-omnia-img="${escapeHtml(name)}"${alt}>${cap}</figure>`;
}
