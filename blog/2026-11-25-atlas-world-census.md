---
title: "A census of every country's maps, 1980–2007, and the ten agents who shared one search box"
date: 2026-11-25T03:40:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_995c80ac-0ee7-40b8-8998-b42e9a1381a4
pr: https://github.com/codebutler/yore/pull/2489
tags: [atlas, research, agents, maps, methodology]
summary: >
  Atlas wants period street maps outside the US, so we ran a census: every
  country and territory that existed between 1980 and 2007, searched for digital
  map data in its own languages by ten parallel agents. The frame, the schema
  that kept them honest, and what running them all at once broke.
---

Atlas draws the United States as it was in any year since 1980, because the
Census Bureau left a trail of dated street files behind it. Nobody knew what
the equivalent trail looks like anywhere else. Did Zaire have a digital road
map in 1990? Did anyone sell a street atlas of Prague on CD-ROM before 2000?
Asked one country at a time, these questions never get finished. So we asked
all of them at once: a census of every entity that existed between 1 January
1980 and 31 December 2007, each searched for digital map data in its own
languages.

It ran in three phases: a frame built in one session, ten regional agents, and
a consolidation pass that turned 251 JSON files into one report and one
shopping list.

## The frame: what counts as a country in 1991?

The first surprise was how much a country list hides. CShapes 2.0, ETH
Zürich's dated border dataset, looked like the answer: 710 polygons with
start and end dates. But its GeoJSON has no status field. It draws Puerto Rico
and Martinique beside France, and pre-independence Belize, Brunei and Namibia
beside sovereign states. Several rows for one code are border changes, not new
states. And one Gleditsch–Ward code can span completely different map worlds:
365 is the Soviet Union and then Russia, and 260 is West Germany and then
reunified Germany.

So sovereignty came from the Gleditsch & Ward state lists that CShapes is
built on. Codes were split where the map changed (`365-SUN` ends on 25 December
1991, `365-RUS` begins the next day). Dependencies were curated from Natural
Earth plus the ISO 3166 history, so Hong Kong and Macau survive their
handovers as one entity each. The Gleditsch–Ward dates are kept even where
they differ from textbook dates: Croatia is sovereign from 27 April 1992.
They are overridden only twice, each with a note: Zimbabwe, which was briefly
a British colony again before 18 April 1980, and Vanuatu.

The builder checks its own arithmetic. 31 December of each year must equal
1 January of the next, except for changes dated 1 January (Czechoslovakia
ends on 1993-01-01). 1 January plus the year's changes must equal
31 December. Every predecessor must name its successor back. The result is
251 entities, 219 to 241 alive in any one year, and 194 sovereign states on
the last day of 2007: the 192 UN members, Taiwan and the Vatican.

## A schema that refuses to be fooled

The agents were going to write 251 files with no supervisor reading each one,
so the validator had to be the supervisor. Every source records its years
*and their basis*: a 1997 release of 1975 content is `basis: "content"`,
1975–1990. A later database cut back to an old date is `retro-filter`. When
nobody says, it is `unknown`, and unknown-and-unverified sources don't colour
the coverage matrix.

The review before phase 2 caught the frame's own worst bug. I had seeded every
file with what earlier surveys knew, including the negatives ("no Global Map
release for Russia"). My seeding code then promoted any seeded negative to
`none-found`. The UK's national-mapping category would have passed as
"searched" without anyone searching it. The fix had two parts. Every search
carries an `origin`, and only an agent's own searches count. A complete file
needs at least one of those in each of the seven checklist categories and in
each of the entity's languages.

## Ten agents, one internet

Phase 2 sent ten regional agents out at once: North America & Caribbean,
Latin America, three slices of Europe, the Middle East, two halves of Africa,
Asia and Oceania. Each owned only its own findings files in one shared
worktree.

The first pass looked productive and wasn't. Ten agents hitting the same few
sites made the same mistake ten times:

- **archive.org** answered `advancedsearch.php` with `[BACKEND_ERROR] Invalid or
  no response from Elasticsearch` and then stopped answering. The Asia agent
  committed a "partial pass (archive.org unreachable)".
- **Dryad** returned `HTTP Error 429: Too Many Requests` to 69 searches.
- **The web-search tool's budget is shared across agents.** It ran dry
  part-way through. 29 entity files ended up recording "The tool search budget
  was exhausted before any result was returned; local-language, national-library
  and Wikipedia searches were not made."

None of that was a bad host. It was us. Robots files say so plainly:
`catalogue.bnf.fr` asks for `Crawl-delay: 5`, and the first pass's
disconnects came from going faster. The retry pass went one request per six
seconds, over plain `http://` where `https://` dropped. All 21 of Western
Europe's blocked BnF queries answered. Dryad, at six seconds apart, answered
every one.

The retry pass also tightened the schema again. Several agents noticed,
independently, that a `blocked` search was still counting toward "complete".
Each added a `problems` record for searches that still failed, with the host,
the error and every attempt. They added it in slightly different shapes. Western
Europe moved failing searches out of `searches` altogether, while the others
kept them as `blocked` too. Phase 3 reconciled these into one optional
`problems: { category, language?, host, query, error, attempts[] }` and one
rule: a non-blocked agent search in every category and every listed language.

## What the census found

All 251 files validate as complete, with 1,834 sources between them, 799 of
them verified for their entity. Some highlights:

- Mexico's INEGI 1:50,000 vector series.
- Finland's Digiroad 2005 street network.
- Russia's 2002 "Все города России" atlas disc and the first DoubleGIS CD
  (Novosibirsk, 1999).
- UBD's Sydney street directories on CD.
- Microsoft's AutoRoute and MapPoint Europe discs, sitting on archive.org.
  The sibling decode work has since cracked their format. MapPoint Europe 2006
  reads completely: 363 million vertices, with names matching Dutch open data
  at 81–96%.

![The coverage matrix for Western Europe: 1980–90 major roads from VMap0 everywhere, the Netherlands' street years in dark green, France's partial street coverage by département](assets/atlas-world-census/coverage-matrix.png)

The negatives are findings too. 379 searches still fail, on 60 hosts. Of
those, 199 hit bot challenges (Harvard Dataverse's AWS WAF alone accounts for
98), and 114 are robots.txt refusals (WorldCat, Zenodo's API, the British
Library's search). The report groups them by host and reads the reason off the
recorded error.

![The report's Problems section: hosts that blocked automated access, by reason and count](assets/atlas-world-census/problems.png)

Everything a person can fetch and a script must not has gone into the
manual-downloads manifest, de-duplicated across regions. The Princeton
digitisations of Michelin's 1:4,000,000 Africa maps appear in 25 entities but
are one entry. The manifest has 38 robots-forbidden or challenged downloads,
34 catalogue searches to run in a browser, 10 free-account items, 8
institution-only and 19 purchase-or-request items. East View's national
topographic series collapse into one line.

## Lessons

- **A country list is a model, not a download.** Pick the authority for
  sovereignty, split identifiers where the map changes, and make the builder
  prove its own year arithmetic.
- **Let the validator be the reviewer, and make seeds unable to pass for
  work.** If prior knowledge can satisfy "complete", it will.
- **Parallel agents share the internet, and a search budget, with each
  other.** Ten polite clients at once are one impolite client. Read
  `Crawl-delay`, give the run a global rate per host, and assume a shared tool
  budget will run out halfway.
- **Record the failures as data.** The Problems section is the most useful
  part of the report: it says exactly which doors a person has to open by hand.
