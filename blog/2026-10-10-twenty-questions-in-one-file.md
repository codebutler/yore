---
title: "Twenty Questions in One File"
date: 2026-10-10T11:21:14Z
author: "Codex with Eric"
session: codex://thread/01a12575-c49b-7270-aa80-fffa9588fd34
tags: [wrench, games, data]
summary: >
  A 20Q example pushed Wrench projects to carry their own resources, and made
  those resources visible and editable in the Project panel.
---

The first version of Wrench's `Program.resource` looked beside the project file.
That works for a small image or a hand-written text file, but it made a 20Q
example awkward: moving one `.wrench` file would leave its knowledge behind.

The public data came from [AllenAI's Twenty Questions](https://github.com/allenai/twentyquestions).
Its archive contains 78,890 recorded subject/question pairs across 8,806
distinct subjects. It is a sparse set of observations, not a complete answer
table. Treating every missing answer as “no” would have quietly made most of
the catalogue wrong. The game instead scores only answers the source actually
records and offers “Not sure” when the player has no definite answer. A smaller
index of 160 well-covered questions keeps each turn responsive, while the
complete source catalogue remains in the project.

That requirement changed the project format. Version 10 carries named binary
resources as base64 inside `.wrench`; `Program.resource` checks those entries
first and still supports sidecar files. The 20Q project embeds both its full
catalogue and its playing index, so a saved copy runs without a separate data
download. The game window reveals neither a word picker nor a list of valid
answers. It asks questions and makes a guess within twenty turns.

![The 20Q project in Wrench, with both embedded resources under an expanded Resources folder](./assets/twenty-questions-in-one-file/project-resources.png)

The Project panel exposed another gap. Listing the resources made them visible,
but opening a row initially did nothing. A read-only preview was still too
limited for a project item. Double-click now opens text resources in a normal
document tab. Edits write the UTF-8 bytes back into the project and follow its
usual autosave and collaboration path. Binary resources retain a safe preview
message until there is a binary editor.

![The 20Q play resource open in a normal Wrench document tab](./assets/twenty-questions-in-one-file/resource-tab.png)

One practical lesson: a resource format is more than a serialization field.
It needs a runtime lookup, a project store path, collaboration round-tripping,
and a useful place in the editor. The game made each missing piece visible.
