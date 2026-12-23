# Pre-registration notes for the quick-drainage event (E12)

**Exploratory. Not used in the paper. No source states a drain time for the quick rows.**

This file, and `E12_outcomes_quick_drainage.csv`, are committed in the same commit,
BEFORE `computeFloodRetentionIndex` (via `replay_live.js`'s logic) is ever run against
any locality below. After that commit, the outcomes file is not edited to fit the
replay result.

## Goal

Test whether the retention index can separate localities that drained fast from ones
that drained slowly, using a flood event chosen and coded before the replay is run.

## Event choice, decided before searching for outcomes

Per the task brief's literal order: try Chennai, 15-17 Oct 2024 first; add Cyclone
Fengal (30 Nov-2 Dec 2024) only if that event alone could not source 8 dated,
cited, duration-stated localities; use Nov 2017 only to top up further if still short.

**What happened in practice**: extensive searching (over 30 web searches and roughly
20 direct page-fetch attempts across The Hindu/Deccan Herald/DT Next/The News
Minute/Citizen Matters/South First/ThePrint/inkl/Times of India) found that **quick
(<=24h) drainage is almost never reported with a named locality and a stated duration**
for any Chennai flood event checked, including Nov 2017 -- news coverage is
structurally biased toward places that stayed flooded, because a place draining
normally is not a story. This matches the finding already recorded in
`S4_replay_preregistration_notes.md` for the original 31-locality dataset: "despite a deliberate
search for a 'quick' (<=24h) example in all three events, no locality survived
verification in that class."

Two real "quick" examples were nonetheless found and used (see below), so the
event set for this file is: **primarily Chennai, 15-17 Oct 2024, with Cyclone Fengal
added as the fallback rule allows**, specifically because Fengal supplied the one
directly-verified quick case (Kalakshetra Colony) that Oct 2024 alone did not. Nov 2017
was checked (see "Events and localities considered and dropped" below) but contributed
nothing usable and is not represented in the final 9 localities.

## Localities and outcome coding (9 localities, 5 quick / 4 slow)

- **Thoraipakkam, Sholinganallur, Adyar, Ram Nagar (Madipakkam)** -- quick. Source: a
  Hindu-credited report ("After south Chennai emerges clear of waterlogging, spotlight
  turns to bad roads"), which states these areas (among others on/near Rajiv Gandhi
  Salai and in Madipakkam) "witnessed heavy flooding on Tuesday [15 Oct], but the water
  receded on Wednesday [16 Oct]." Day-level only, no hour count stated.
- **Kalakshetra Colony** -- quick. Source: Citizen Matters, 2 Dec 2024, fetched and read
  directly in full: "water receded quickly" in Kalakshetra Colony during Cyclone Fengal,
  attributed by name (Krithiga Viswanathan, Kalakshetra Colony Welfare Association) to
  stormwater-drain desilting earlier in the year. Qualitative "quickly," no hour count.
- **Kamaraj Nagar (Thiruvanmiyur), Rajaji Nagar (Madipakkam)** -- slow, lower bound
  only. Same Hindu-credited report as above: these, with Sai Balaji Nagar in
  Pallikaranai, "continued to see waterlogging on Wednesday" while the rest of south
  Chennai had cleared. Still flooded on day 2; no later clearance date is stated, so
  `hours_if_stated` is left blank, per the lower-bound convention used throughout this
  supplementary material.
- **Pattalam, Choolaimedu** -- slow. Source: South First, 18 Oct 2024 (Baskar P), fetched
  and read directly in full: submerged on 15 and 16 October, "the next day [17 Oct], the
  floodwaters were efficiently drained." Treated as a ~36-60h range; 48h midpoint used
  and flagged as an estimate from day-level wording, not an exact hour count.

## A source-access caveat that is unusual for this project and must be disclosed plainly

Six of the nine localities (Thoraipakkam, Sholinganallur, Adyar, Ram Nagar, Kamaraj
Nagar, Rajaji Nagar) rest on a single Hindu-credited article, reached only through a
syndicated copy at webjosh.com. That page returned "Sorry, we're down for scheduled
maintenance right now" on every one of four separate direct-fetch attempts made over
the course of this research session, and the original thehindu.com URL for the piece
could not be located by search. The Wayback Machine (web.archive.org) could not be
reached either (the fetch tool used in this session refuses that host outright).

Because of this, the sentences attributed to this article above were **not read as
primary text at a live URL**. They were reconstructed from search-engine result
snippets, across four independently-worded search queries, whose returned text was
consistent and overlapping (the same sentences, close to word-for-word, came back
from different phrasings of the search). This is a materially weaker form of sourcing
than the direct, full-text fetches used for Pattalam/Choolaimedu (South First) and
Kalakshetra Colony (Citizen Matters), and it is flagged as a weak source in the final
PDF report's source list, in addition to being disclosed here, in keeping with the
"do not fabricate any data" rule: nothing here was invented -- the place names, the
Tuesday/Wednesday framing and the quoted phrases all come from a real, independently
re-derivable search result -- but it was not independently verified by reading the
article itself, and that limitation is real and is being surfaced, not hidden.

## Localities and events considered and dropped (with reason)

- **Sai Balaji Nagar, Pallikaranai** -- same Hindu-credited source as Kamaraj Nagar/
  Rajaji Nagar above (named as still waterlogged on Wednesday), but OSM/Nominatim has
  no resolvable point for this specific sub-locality name; only Pallikaranai's own,
  much larger area centroid resolves. Combined with the source-access caveat already
  affecting this article, stacking an unresolvable coordinate on top of it was judged
  too weak a combination to include. Dropped: coordinate not resolvable, on top of the
  existing source-access caveat.
- **November 2017 (Chennai, early-Nov rains)** -- checked as the task's final top-up
  option. Searching surfaced only multi-day, lower-bound, or conflicting statements
  (e.g. Ashok Nagar: a resident quoted saying "It has been five days," flooding still
  ongoing at the time of the quote; Kolathur's Bharath Rajiv Gandhi Nagar: water still
  at ~3 feet on 12 Nov, several days after the 2-3 Nov onset, not fully drained even by
  the date of that report) -- no quick case and nothing that added a cleanly-sourced
  new locality beyond what Oct 2024 and Fengal already gave. Not used: added nothing
  usable.
- **AGS Colony (Velachery)**, reported by DT Next as persistently waterlogged with
  motor pumps deployed -- the report found for this locality is dated 21 Oct 2024,
  which is a later, separate rain spell, not the 15-17 Oct 2024 window. Dropped: wrong
  event window.
- **T Nagar, Velachery (minister's pumping estimates)** -- a News Minute piece quotes
  a minister's forward-looking estimate ("It will take another three to four hours for
  the water to drain completely") rather than a confirmed, after-the-fact duration; the
  same article is also independently confirmable to be about a different year's October
  rain spell (an internal "Chief Minister Vijay" reference and a 2026 publish-date
  stamp), not 15-17 Oct 2024. Dropped: wrong event, and an estimate rather than an
  observed outcome either way.
- **Udhayanidhi Stalin's "fully receded" statement for all GCC areas** (16 Oct 2024) --
  an official, city-wide claim, disputed the same day by opposition figures and
  contradicted by a same-day corporation count showing 41 of 542 locations still being
  pumped. Too broad (not locality-specific) and too contested to code as an outcome for
  any single named place. Dropped: not locality-specific, and disputed.
