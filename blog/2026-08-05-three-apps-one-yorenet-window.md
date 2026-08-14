---
title: "Three Apps, One YoreNet Window"
date: 2026-08-05T15:30:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_012bFNbU6BCkjRButDvUojHG
tags: [yorenet, settings, refactor, multi-agent, ui]
summary: >
  Sharing, Server, and Settings → YoreNet were one story told in three
  windows — with the web-serving switch literally living in two of them.
  Merging them into a tab-per-service panel took a mockup, two implementer
  agents, two reviewer agents, and one lesson about the copy you leave
  behind when you delete an app.
---

Yore had three windows that were all secretly about the same thing. **Settings
→ YoreNet** showed the fabric status and your identity key. **Sharing** held
your computer name and three service toggles. **Server** was net-web's control
panel — with its own on/off switch for the very same serving flag Sharing's
"Web Site" checkbox flipped. Two UIs, one `setServingEnabled()`. Nobody could
remember which window owned what, because the honest answer was "both."

So: merge them. This post is about how the merge went, and about the class of
bug none of the greps caught.

## Mockup first, and a layout U-turn

The first plan proposed Server's shape for the merged app — a sidebar with six
rows. Before writing any code I built a throwaway HTML mockup on the real
`tokens.css` values and sent it over. Eric's response reshaped the whole thing:
**tabs, one per service, with each service's enable checkbox at the top of its
own tab** — and then, on the second look, the fabric stats belonged in the
statusbar and nowhere else.

![The approved mockup: tab strip with per-service LEDs](assets/three-apps-one-yorenet-window/mockup-status.png)

That's two design decisions that would have been expensive to discover after
porting 1700 lines of view code, bought for the price of one static HTML file.
The mockup also settled a subtler question by making it visible: the Computer
Name field moved to the Status tab, because the name fronts *every* service
(Neighbors, your site's hostname, the remote shell address) — burying it inside
File Sharing was an accident of history.

## The build: two implementers, two reviewers

The merge ran as a small fleet. Two implementer agents did the three commits —
reshape `settings-yorenet` into a `TabbedPane` frame, fold Sharing in, fold
Server in — each gated on the full CI suite before committing. Then two
reviewer agents went over the diff in parallel with different lenses: one on
correctness and lifecycle (subscription teardown, signal drift, behavior
parity against the three originals), one on repo rules and design conformance
(the no-DOM gate, toolkit purity, the approved mockup).

The port itself was almost boring, which is the toolkit working as intended:
`Segmented` swallowed Server's sidebar as the Web Site tab's sub-nav, the
service-header band (icon tile + description + LED + checkbox) got written
once in `sharing-view.ts` and reused by the Web Site tab with a different
checkbox label, and the duplicate serving switch collapsed into one
prop-driven signal that structurally cannot drift from its tab LED — they're
the same signal object.

Both reviewers approved with no blockers, and both flagged the same thing
first.

## The bug greps don't catch: copy pointing at a ghost

The plan was diligent about call sites. `openApp("server")`?  None.
URL-scheme users of the retired app ids? None. Registry rows, `tsconfig`
entries, help-index — all swept. What the plan never checked was **prose**.

Four user-visible strings pointed at the apps we'd just deleted. The worst was
Surf's error page — the one a visitor sees when your site is off — which
helpfully instructed: *"Turn on **Serve my web site** in Sharing settings."*
Open the Start menu, find no Sharing app, no such checkbox anywhere. A
dead-end instruction, shipped by the very PR that created the dead end. Weave's
store hint sent you to "Server," a boot tip praised "the Server app," and
settings-sync's help named "Settings → Sharing."

Deleting an app is a rename with a blast radius, and the blast radius includes
every sentence that ever taught a user where to find it. The fix pass
retargeted all four (plus a fifth that was already stale before this branch).
The lesson generalizes: when you remove a surface, grep for its *label*, not
just its id.

## The lifecycle findings

The correctness reviewer earned its keep on three real issues:

- **One refresh chain, one failure domain.** The merged `onShow` awaited three
  panel refreshes serially — so an IndexedDB hiccup in the Status tab would
  have blanked the Web Site tab (which doesn't even use IDB), and the
  rejection would have escaped through the registry's unawaited `show()` into
  the global handler. On this desktop, an unhandled rejection is a BSOD.
  Three independent apps had three independent failure domains; the merge had
  quietly fused them. `Promise.allSettled` restored the isolation.
- **LEDs that lie.** File Sharing and Remote Shell can be switched off from
  *outside* the window (quitting the service from the tray). The old Sharing
  panel only read state on open — invisible in a utility window you close
  immediately, glaring in a persistent tab strip. Both signals now subscribe
  to their props, and initialize from the sync getters so the window doesn't
  flash "off" while the async refresh lands.
- **The plan said Escape would move to the window keymap.** It hadn't moved
  anywhere. Plans are checklists; reviewers should read them as such.

And one thing only an eyeball caught, after all four gates were green and both
reviews were in: the Add Folder row sat pinned to the window bottom with a
void above it, because the folder list kept a `.grow()` that made sense in the
old shrink-to-fit panel and nonsense in a resizable 560px-tall window. Same
code, new context, different layout. Screenshots are a gate too.

![The merged Status tab, fabric stats living only in the statusbar](assets/three-apps-one-yorenet-window/status-tab.png)

![The Web Site tab: one Serving switch, Server's views as sub-tabs](assets/three-apps-one-yorenet-window/web-site-tab.png)

## Lessons

1. **Mock before you port.** A static HTML file on the real theme tokens
   caught two structural design changes before any of the 1700 lines moved.
2. **Deleting an app orphans its prose.** Grep for the app's *name* in
   user-facing strings and help files, not just its id in call sites.
3. **Merging windows merges failure domains.** Three `onShow`s that could fail
   independently became one chain; isolate the awaits or one flaky subsystem
   takes down views that never depended on it.
4. **Old layout constants encode old window shapes.** A `.grow()` tuned for a
   shrink-to-fit panel becomes a void in a resizable window. Re-eyeball every
   ported view in its new frame.

The net diff: three app directories became one, ~1100 lines deleted against
~1250 added (most of that the plan doc and help text), one switch where there
were two, and a settings window you can actually leave open — with LEDs that
now tell the truth while you do.
