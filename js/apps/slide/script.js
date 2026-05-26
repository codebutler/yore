// Tiny HyperTalk-flavored interpreter for button scripts. One command per
// line; `--` or `#` begins a comment. The host supplies navigation (`go`)
// and the current card index so the same script behaves correctly from the
// author window, windowed Play, and fullscreen Present without re-rendering
// the wrong view.
//
// Commands (case-insensitive):
//   go next | previous | first | last
//   go [to] [card] <n>   /   card <n>      (1-based)
//   answer <message>                       (alert dialog)
//   open url <url>
//   open file <path>
//   beep
//   wait <n> [seconds|ms]

export async function runScript(src, api) {
  const lines = String(src || '').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('--') || line.startsWith('#')) continue;
    try { await runCommand(line, api); }
    catch (err) { console.warn('[slide] script error:', line, err); }
  }
}

async function runCommand(line, api) {
  const lower = line.toLowerCase();
  const count = Math.max(1, api.count | 0);
  const cur = () => api.current();
  const clamp = (i) => Math.max(0, Math.min(i, count - 1));

  // Normalize a leading "go [to]" so "go next" and "next" are equivalent.
  const nav = lower.replace(/^go\s+(?:to\s+)?/, '');
  if (nav === 'next')                       return api.go(clamp(cur() + 1));
  if (nav === 'previous' || nav === 'prev') return api.go(clamp(cur() - 1));
  if (nav === 'first')                      return api.go(0);
  if (nav === 'last')                       return api.go(count - 1);

  // "go <n>" / "go card <n>" / "card <n>" — explicit prefix required so a
  // bare number isn't treated as navigation.
  let m = nav.match(/^(?:card\s+)?(\d+)$/);
  if (m && (lower.startsWith('go') || lower.startsWith('card'))) {
    return api.go(clamp(parseInt(m[1], 10) - 1));
  }

  if (lower === 'beep') return beep();

  m = lower.match(/^wait\s+(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|sec|secs?|seconds?)?$/);
  if (m) {
    const n = parseFloat(m[1]);
    const ms = /^m/.test(m[2] || '') ? n : n * 1000;
    return sleep(ms);
  }

  // Arg-bearing commands keep the original-case argument.
  m = line.match(/^answer\s+([\s\S]+)$/i);
  if (m) {
    const { alertDialog } = await import('../../dialog.js');
    await alertDialog(stripQuotes(m[1]));
    return;
  }
  m = line.match(/^open\s+url\s+(.+)$/i);
  if (m) {
    const { dispatchUrl } = await import('../../url-schemes.js');
    dispatchUrl(stripQuotes(m[1]).trim());
    return;
  }
  m = line.match(/^open\s+file\s+(.+)$/i);
  if (m) {
    const path = stripQuotes(m[1]).trim();
    const { stat } = await import('../../vfs/index.js');
    const { openEntry } = await import('../../file-opener.js');
    const entry = await stat(path).catch(() => null);
    if (entry) openEntry(entry);
    return;
  }
  // Unknown command — ignore quietly (HyperTalk-style leniency).
}

function stripQuotes(s) {
  s = s.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return s;
}

function sleep(ms) { return new Promise(r => setTimeout(r, Math.max(0, ms))); }

function beep() {
  try {
    const Ctx = window.AudioContext || /** @type {any} */ (window).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.value = 880;
    gain.gain.value = 0.05;
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.12);
    osc.onended = () => ctx.close();
  } catch { /* no audio — ignore */ }
}
