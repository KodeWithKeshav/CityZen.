# Pre-registration notes for E9/E10 (flood retention index replay on real events)

This file is saved and committed BEFORE `computeFloodRetentionIndex` is ever run
against any of the localities below. After this commit, `E9_outcomes.csv` is not
edited to fit the E10 replay results.

## Events chosen

- **Event A**: Cyclone Michaung, Chennai, 3-8 Dec 2023. As-of date for the replay: 2023-12-07.
- **Event B**: Kerala floods, Aug 2018. As-of date for the replay: 2018-08-23.
- **Event C**: Hyderabad urban floods, Oct 2020. As-of date for the replay: 2020-10-20.
  Chosen over Chennai Dec 2015 and Mumbai 2005 because it has a USGS-free, public,
  locality-level record of inundation duration from two independent kinds of source:
  a peer-reviewed geospatial rapid-assessment paper (Current Science, Vol. 120 No. 12,
  25 Jun 2021) and contemporaneous news ground reports, and because it spans varied
  urban terrain (flat, lake-fed Old City colonies vs. the western IT-corridor/Kukatpally
  plateau).

## Localities and outcome coding

31 localities across the 3 events are coded in `E9_outcomes.csv`, each from a dated,
cited source that states how long the specific named place stayed inundated. Where a
source gives a range ("three to five days", "ten to fifteen days") the midpoint or a
clearly flagged conservative bound is used for `hours_if_stated`, and the literal range
is preserved in `one_line_summary_of_what_source_says`. Where a source only establishes
a lower bound (e.g. "still inundated on day X" with no later recession date), the
`outcome_class` is set from that lower bound alone and `hours_if_stated` is left blank
rather than invented.

**Notable finding at pre-registration time**: despite a deliberate search for a "quick"
(<=24h) example in all three events, no locality survived verification in that class.
All 31 coded localities are "slow" or "prolonged". This is recorded here, before the
replay is run, so it cannot be a result of cherry-picking after seeing the index.

## Localities considered and dropped (not coded, with reason)

- **Pandanad village** (Chengannur, Pamba basin, Kerala) -- AIR Worldwide/Verisk survey
  says it "were inundated also" but states no duration for Pandanad specifically. Dropped:
  no stated duration.
- **Mundancavu and Kallissery** (Chengannur town, Kerala) -- same source, same issue:
  "were inundated also" with no duration stated. Dropped: no stated duration.
- **Chalakudy** (Thrissur, Kerala) -- a web search surfaced a secondary-source claim
  ("had been underwater for three days", Scroll.in) but the source blocked automated
  verification (HTTP 403) and the quote could not be confirmed directly from the
  primary text. AIR Worldwide/Verisk's related, verified fact for Chalakudy describes
  the river gauge staying above its Highest Flood Level from 15-17 Aug 2018, which is a
  river-stage duration, not a locality inundation duration, so it was not substituted.
  Dropped: unverifiable quote.
- **Hafiz Baba Nagar / Baba Nagar** (Hyderabad) -- one secondary source (India Water
  Portal) states water arrived "within hours" of a lake-bund breach and "by the following
  day, much of the water had receded" (a candidate "quick" case). Three contemporaneous
  primary reports (TheNewsMinute, 18 and 22 Oct 2020; The Quint, 19 Oct 2020) were
  checked directly and do not confirm a ~24h recession; the most specific recession
  statement found ("a day after the water levels reduced", dated 22 Oct, four days after
  the breach) is consistent with a longer stay. The discrepancy could not be resolved
  from available sources. Dropped: conflicting/unverifiable duration.

## Source caveats carried into the report

- Several Hyderabad colony names in Event C (Rajiv Gandhi Nagar, Adarsha Nagar, Laxmi
  Nagar, Chandra Nagar) are common names that recur in more than one part of the city;
  their coordinates assume the Kukatpally-area colony named in the same source sentence
  as the others, and this is flagged as a location uncertainty, not a duration
  uncertainty.
- Thirumoolapuram's (Kerala) coordinates are approximate -- no independent source gave
  an exact centroid; it is placed near the neighboring, independently-confirmed villages
  of Kuttoor and Vallamkulam on the same river.
