# Terminal opens quietly (no bell flash)

**Shows:** Terminal freshly opened on the Ghostty renderer — prompt rendered, no `term-bell-flash` overlay and no beep. Before the fix, the shell's BEL-terminated OSC 0/7 title+cwd reports rang ghostty-web's bell (which fires on any `0x07` in a write chunk) the moment the first prompt printed: 2 phantom flashes on open, 3 per real `\a`, 2 per `cd`. After the fix (bell detection moved into the byte OSC scanner, which knows OSC state): 0 on open, exactly 1 per real BEL, 0 on `cd`.
**Area:** js/apps/terminal/ (renderer-ghostty.js, term-protocol.js)
**Used in:** commit on branch claude/youthful-bardeen-rwiotl
**Captured:** 2026-06-11

![Terminal open with prompt, no bell flash](./terminal-open-quiet.png)
