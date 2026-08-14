// deansi.mjs — recover guest stdout from BoxedWine's console stream.
//
// The guest's terminal writes ONE CHARACTER AT A TIME, each wrapped in
// hide/show-cursor escapes, so a line that reads
//   PROBE|PUMP hwnd=000100aa wm_null_ok=1 ms=17
// arrives as
//   \x1b[?25lP\x1b[?25h\x1b[?25lR\x1b[?25h…
// and a naive `text.includes("PROBE|")` matches NOTHING. That cost a whole
// 17-minute run reporting "0 probe lines" while the probe was working
// perfectly — the harness was blind, not the guest.
//
// A space is emitted as erase-to-EOL + cursor-forward (\x1b[K\x1b[1C) rather
// than a literal " ", so that pair has to be translated before the general
// escape strip, or every field runs together.

// no-control-regex is disabled for the next two lines on purpose: matching the
// ESC (\x1b) control character IS the job here — stripping it is the whole
// point of this module. Rewriting these to dodge the lint would break them.
// oxlint-disable-next-line no-control-regex
const CSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
// oxlint-disable-next-line no-control-regex
const SPACE_PAIR = /\x1b\[K\x1b\[1C/g;

/** Strip terminal escapes from one console line, restoring spaces. */
export function deansi(text) {
  return String(text).replace(SPACE_PAIR, " ").replace(CSI, "");
}

/**
 * Pull `PROBE|`-prefixed lines out of a console transcript.
 * Returns the payloads with the prefix removed, in order.
 */
export function extractProbeLines(lines, prefix = "PROBE|") {
  const out = [];
  for (const raw of lines) {
    const clean = deansi(raw);
    let i = clean.indexOf(prefix);
    while (i >= 0) {
      // A single console line can carry several probe lines back to back.
      const rest = clean.slice(i + prefix.length);
      const next = rest.indexOf(prefix);
      out.push((next >= 0 ? rest.slice(0, next) : rest).trim());
      if (next < 0) break;
      i = i + prefix.length + next;
    }
  }
  return out;
}
