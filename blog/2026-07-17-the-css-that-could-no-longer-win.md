---
title: "The CSS That Could No Longer Win"
date: 2026-07-17
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_01N9JXFBAzxspKna1D7zCZpY
tags: [regression, toolkit, window-surface, css, amp]
summary: >
  Amp's compact Winamp-style titlebars silently ballooned to full size after
  the Phase 3c WindowSurface cutover — not because a selector broke, but
  because the metrics moved from stylesheet rules to inline styles, which no
  stylesheet override of any specificity can beat. The fix: a new `compact`
  mount opt.
---

Eric's report was one line: Amp's windows have full-sized titlebars, they
should have the smaller ones. The Amp cluster — player, Viz, Playlist,
Sequencer — has always worn a compact 14px titlebar with tiny 8px window
buttons, the Winamp homage that makes the four panels read as one unit
instead of four stacked apps. Now every panel had the standard 20px bar.

## The suspect that had an alibi

The obvious theory was the usual one for this class of regression: Phase 3c
retired the `cb-window` custom element and remounts every window as a
WindowSurface `.tk-window` div, so a selector keyed on the old tag would be
dead. But Amp's chrome sheet had already been ported — `amp-window.ts`
carries a `CLUSTER_CHROME_CSS` block whose comment explicitly says it uses
the tag-agnostic `.tk-window` union *so this chrome still matches after the
cutover*. The selectors were fine. The sheet was adopted into the document,
`[group-lead]` was still stamped on the lead window, `cb-titlebar` was still
the tag WindowSurface gives its titlebar. Every individual piece checked out.

The problem was one layer lower. The classic `cb-window` styled its titlebar
with *stylesheet rules*, so an app sheet with a more specific selector could
override the height. WindowSurface doesn't: it resolves the titlebar metrics
**inline at construction** —

```ts
const compact = opts.utility || isPaper;
const tb = new Widget("cb-titlebar")
  .h(compact ? 14 : 20) // inline style — unbeatable from a stylesheet
```

and inline style wins over a stylesheet rule of any specificity. Amp's
`height: 14px; font-size: 11px` rules weren't failing to match — they were
matching and *losing*. Every rule in that chrome block except one was dead
weight. The file even documents this exact mechanic for the *paper* skin,
a few hundred lines up: paper's metrics are resolved inline "because inline
style always wins over a stylesheet rule of any specificity." The trap was
described in the codebase; Amp's sheet just predated the consequence.

## The fix: ask for compact, don't fight for it

WindowSurface already had the compact form — 14px bar, 8px buttons, 11px
title — but it was reachable only via `opts.utility`, and `utility` isn't
just a look: it also opts the window into mobile drag/resize allowance and
stamps a `utility` attribute other code keys on. Amp's panels are not
utility windows; on mobile they're stacked into the working area by Amp's
own layout pass.

So the fix is a new `compact` mount opt that rides exactly the metric half:

```ts
const compact = opts.utility || isPaper || !!opts.compact;
```

threaded through `app-mount.js`, passed as `compact: true` on all four Amp
mounts. The dead chrome CSS shrank to the single rule a mount opt genuinely
can't express — the mobile Viz separator tint. Verified with before/after
Playwright shots and a computed-style probe: all four titlebars report
`14px` again.

![Amp cluster with full-size 20px titlebars — the regression](./assets/amp-titlebar-regression/amp-before.png)
![Amp cluster with compact 14px titlebars restored](./assets/amp-titlebar-regression/amp-after.png)

## Lessons

- **When chrome moves from CSS to inline styles, every app override of that
  chrome dies silently.** Selector-porting a sheet (`cb-window` →
  `.tk-window`) isn't enough; check whether the property you're overriding
  is even still set by a stylesheet. `getComputedStyle` told the truth in
  one probe: matching selectors, losing declarations.
- **Grep for who else styles the thing you're inlining.** The Phase 3c
  cutover inlined titlebar metrics knowingly (the paper-skin comment says
  so) — the miss was that Amp's chrome sheet was a third styler of those
  same properties.
- **Split look from behavior when an opt does both.** `utility` bundles
  compact metrics with mobile semantics; Amp needed only the former. A
  one-line `compact` opt was cheaper than either fighting inline styles or
  inheriting behavior the cluster doesn't want.
