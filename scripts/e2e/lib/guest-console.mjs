/** @import * as PlaywrightTypes from "playwright" */
// Driving a console guest (v86's Buildroot) by keyboard, with real readiness.
//
// A screen that has stopped changing is not a shell that is reading: keys
// typed into the rest of boot are dropped, and a dropped `\` or quote leaves
// the shell inside an open string. The e2e scripts used to type after a
// "settled" canvas and retry on a timer; on a slow host the retries piled up
// and ran late (#1132: v86-clipboard's "GOT:GOT:GOT:GOT:…"). The rules here:
//
//   • waitForShell() retries ONE idempotent command until its result reaches
//     the host over the 9p automount (/mnt/Home is pc's /Home). That is the
//     only thing typed more than once.
//   • Everything else is typed once, and its completion is a file the guest
//     writes back (waitForHostFile), not a fixed sleep.
//
// Needs window.__vmWin / window.__vmCanvas set by the script (the VM window
// and its canvas), and the page's /js/vfs module.

// US-layout chords for characters the guest must receive shifted: Playwright's
// press(">") sends the character without Shift, which the guest's scancode
// path types as "." — so shifted characters go as explicit chords.
/** @type {Partial<Record<string,string>>} */
const SHIFTED = {
  "|": "Backslash",
  "!": "Digit1",
  "@": "Digit2",
  "#": "Digit3",
  $: "Digit4",
  "%": "Digit5",
  "^": "Digit6",
  "&": "Digit7",
  "*": "Digit8",
  "(": "Digit9",
  ")": "Digit0",
  _: "Minus",
  "+": "Equal",
  "{": "BracketLeft",
  "}": "BracketRight",
  ":": "Semicolon",
  '"': "Quote",
  "<": "Comma",
  ">": "Period",
  "?": "Slash",
  "~": "Backquote",
};
/** @type {Partial<Record<string,string>>} */
const PLAIN = {
  " ": "Space",
  "/": "Slash",
  ".": "Period",
  ",": "Comma",
  "-": "Minus",
  "=": "Equal",
  ";": "Semicolon",
  "'": "Quote",
  "\\": "Backslash",
  "[": "BracketLeft",
  "]": "BracketRight",
  "`": "Backquote",
};

/** @param {PlaywrightTypes.Page} page */
export function guestConsole(page) {
  async function focus() {
    await page.evaluate(() => {
      window.__vmWin.classList.add("active");
      window.__vmCanvas.focus();
    });
  }
  /** @param {string} text */
  async function type(text) {
    for (const ch of text) {
      if (/[A-Z]/.test(ch)) await page.keyboard.press(`Shift+Key${ch}`);
      else if (SHIFTED[ch]) await page.keyboard.press(`Shift+${SHIFTED[ch]}`);
      else await page.keyboard.press(PLAIN[ch] ?? ch);
      await page.waitForTimeout(30);
    }
  }
  /** Focus the guest, type one line and press Enter. No waiting. */
  /** @param {string} text */
  async function line(text) {
    await focus();
    await type(text);
    await page.keyboard.press("Enter");
  }
  /** The trimmed text of a pc VFS file, or null while it does not exist. */
  /** @param {string} path */
  function hostFile(path) {
    return page.evaluate(async (p) => {
      const vfs = await import("/sdk/system/files.ts");
      if (!(await vfs.stat(p))) return null;
      return (await (await vfs.readBlob(p)).text()).trim();
    }, path);
  }
  /** The file's text once it has some. `echo $? > file` makes the file before
   * it writes it, so an empty one is a command still finishing. */
  /** @param {string} path
   * @param {number} ms */
  async function waitForHostFile(path, ms) {
    for (const end = Date.now() + ms; Date.now() < end; ) {
      const text = await hostFile(path);
      if (text) return text;
      await page.waitForTimeout(500);
    }
    return null;
  }
  /**
   * Resolves once the guest shell runs a command and 9p carries its result to
   * the host: `echo ready > /mnt/Home/<name>` retried until /Home/<name>
   * exists. Returns false when it never does.
   */
  /** @param {string} name */
  async function waitForShell(name, { attempts = 12, eachMs = 10_000 } = {}) {
    for (let i = 0; i < attempts; i++) {
      await line(`echo ready > /mnt/Home/${name}`);
      if ((await waitForHostFile(`/Home/${name}`, eachMs)) !== null) return true;
    }
    return false;
  }
  return { focus, type, line, hostFile, waitForHostFile, waitForShell };
}
