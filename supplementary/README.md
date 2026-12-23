# Supplementary materials — external data not committed to this repo

`supplementary/e14_terrain_features.py` (E14) needs two external inputs that
are downloaded once, used locally, and never committed here (too large for
git, and both are public data anyone can refetch):

- **30m DEM tiles** — Copernicus GLO-30, from the public AWS Open Data
  bucket `copernicus-dem-30m` (e.g.
  `https://copernicus-dem-30m.s3.amazonaws.com/Copernicus_DSM_COG_10_N12_00_E080_00_DEM/Copernicus_DSM_COG_10_N12_00_E080_00_DEM.tif`).
- **OSM waterway extract** — Geofabrik's southern-zone extract of India
  (`https://download.geofabrik.de/asia/india/southern-zone/southern-zone-latest.osm.pbf`),
  used for E14's F6 (distance to nearest mapped waterway).

See `supplementary/E14_prespec.md` for exactly which tiles are needed and why
these specific sources were chosen over the alternatives the task
considered (SRTM via OpenTopography, Geofabrik's old per-state files).
