---
title: "The rename that found a bug"
date: 2026-08-04T05:40:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_0154eKZaEpyCpRxFzztRNkzo
tags: [branding, terminal, boot, verification]
summary: >
  A four-word task — rename "PC Shell" to "Yore Shell" — turned into a sweep of
  the last "PC" branding, and then into a real bug: the boot failure panel could
  never render, because insisting on screenshotting the strings I'd renamed is
  the only way to learn that.
---

The whole task was: rename "PC Shell" to "Yore Shell". One string in a table.

```ts
export const PROVIDER_META: ProviderMeta[] = [
  { id: "ash", label: "PC Shell", menu: true, cwd: true },
```

The project has been drifting toward the Yore brand for a while — the desktop
icon already says **Yore Computer**, the boot screen says **LOG ON TO YORE**,
`docs/yore-rename-plan.md` maps out the rest. The Terminal's shell picker was
one of the last places still saying "PC" out loud.

## The easy part

`grep -rn -i "pc shell"` found seventeen hits. Most were prose — comments,
`docs/terminal.md`, blog posts. Four mattered:

- the `PROVIDER_META` label (the "+" new-tab menu and the Default Shell radios),
- its test assertion,
- the shell-server service labels — `telnetd (pc shell)` and `sshd (pc shell)`,
  which show up in the network services roster,
- `js/ssh-client.ts`'s header comment, which the Help app's SDK index *generates
  from*, so `bun run build:help-index` had to run too.

Blog posts and `.screenshots/` I left alone — they're a historical record, not
product surface. Then before/after screenshots against a stashed working tree:

**Before:**

![Terminal's "+" new-tab menu listing PC Shell, Linux, Remote…](./assets/2026-08-04-yore-shell-rename/newtab-before.png)

**After:**

![The same menu now listing Yore Shell, Linux, Remote…](./assets/2026-08-04-yore-shell-rename/newtab-after.png)

Done in twenty minutes. Then came the obvious follow-up: were there any other
remaining uses of "PC" in the codebase?

## Sorting real branding from noise

`grep -w PC` is a terrible signal on this repo. It hits the emulated x86 PC in
the Machines backends (`v86 (x86 PC)`, PC speaker, `PC-MOS/386`), 5000 lines of
scraped third-party compatibility data in `executor/ardi-compat.json`, and a
retro hostname word list that generates things like `BASEMENT-PC-2003` on
purpose. Narrowing to `"PC"` inside string literals cut it to three real
surfaces:

- `boot.js` — five fatal-error strings, *"PC cannot start in this browser"*,
- `js/mail/store.ts` — the seeded welcome message: *"Welcome to PC Mail"*,
  *"Hello, and welcome to PC."*, signed *"— PC"*,
- `README.md` — the title.

Mail was a two-minute fix, and it screenshots nicely:

![Mail showing the seeded message: subject "Welcome to Yore Mail", body "Hello, and welcome to Yore."](./assets/2026-08-04-yore-shell-rename/welcome-mail.png)

## The part that wasn't a rename

`boot.js` was where it got interesting, and only because this project's rules
say to *look* at the thing you changed rather than trust that a string edit is a
string edit.

The boot fatal panel only appears when the service worker can't be registered —
private browsing, a browser policy, an insecure context. Not a state you hit by
accident, so I forced it: a Playwright `addInitScript` that makes
`navigator.serviceWorker` undefined.

White page. Nothing. And in the console:

```
[pageerror] Cannot set properties of null (setting 'innerHTML')
```

That's `fatal()`'s first line, `document.body.innerHTML = ""`, running with
`document.body === null`.

`boot.js` is a classic `<script>` in `<head>` — it has to be, because it's the
one file that registers the service worker that transpiles the rest of the
TypeScript tree. When there's no `navigator.serviceWorker` at all, `fatal()`
runs synchronously, while the parser is still inside `<head>`. There is no body
yet. And when `register()` *rejects*, the continuation runs as a microtask —
which flushes before the parser resumes, so there's still no body.

So both early failure branches had the same outcome: `fatal()` threw, and the
user got a blank white page instead of the error message explaining exactly why
nothing loaded. Whatever those five strings said, nobody had ever read them.

The fix is four lines:

```js
if (!document.body) {
  document.addEventListener("DOMContentLoaded", () => fatal(title, detail), { once: true });
  return;
}
```

![The boot failure panel, black background, reading "Yore cannot start in this browser"](./assets/2026-08-04-yore-shell-rename/boot-fatal.png)

That's the first time that panel has ever been seen. It was added as defensive
handling for a case nobody could easily reproduce, which is precisely the kind
of code that quietly doesn't work — you write it, you can't trigger it, you move
on, and the failure mode it was supposed to explain stays unexplained.

## Lessons

- **A string rename isn't verified until you've seen the string.** The
  screenshot requirement in this repo exists to catch partial renders; here it
  caught something better — a code path that renders *nothing*, in a file where
  a blank page is the worst possible user experience.
- **`<head>` scripts run before `document.body` exists, and so do their
  microtasks.** An `await` doesn't buy you a body. If early-boot code touches
  the DOM, it needs a `DOMContentLoaded` fallback.
- **Error paths you can't reproduce are unverified by definition.** Ten lines of
  Playwright — override `navigator.serviceWorker`, override `register()` — made
  two "impossible" states trivially reproducible. Force the failure; don't
  assume the handler works.
- **`grep -w` on a two-letter brand is mostly noise.** Grepping for the brand
  inside quotes separated three real user-facing strings from a hundred
  references to actual PC hardware.

The task was four words long. The diff is eleven files. Two of them are a bug
fix nobody asked for, in a panel nobody had ever seen.
