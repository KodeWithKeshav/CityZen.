"""
Paper Supplementary E14 -- locality-scale terrain features vs. waterlogging
duration, for the 31 pre-registered historical localities in
supplementary/results/E9_outcomes.csv. See supplementary/E14_prespec.md
(committed before this script ever read hours_if_stated/observed_class)
for the exact feature definitions, directions, composite construction, and
tests this script implements -- nothing here deviates from that document.

Does NOT touch any platform code. All inputs are either the committed
E9_outcomes.csv, a public 30m Copernicus DEM (AWS Open Data), or a public
Geofabrik OSM extract -- none of this depends on Overpass.

Usage: python3 -I supplementary/e14_terrain_features.py <data_dir> <out_csv> <out_summary_csv>
  <data_dir> must contain the 5 Copernicus GLO-30 tiles (dem_N##_00_E###_00.tif)
  and southern-zone.osm.pbf (both downloaded once, not committed -- see
  E14_prespec.md for the exact URLs).
"""
import sys
import os
import json
import numpy as np

# pysheds 0.5 still calls the numpy alias removed in numpy>=2.0; restoring
# it is a compatibility shim for an unmaintained dependency, not a change
# to any computation.
if not hasattr(np, 'in1d'):
    np.in1d = np.isin

import pandas as pd
import rasterio
from rasterio.merge import merge as rio_merge
from rasterio.warp import reproject, Resampling, transform as warp_transform
from rasterio.transform import Affine
from scipy.ndimage import maximum_filter, minimum_filter
from scipy.signal import fftconvolve
from scipy.stats import rankdata, spearmanr
from affine import Affine as AffineT
from pysheds.grid import Grid
from pysheds.sview import Raster, ViewFinder

import osmium
from shapely.geometry import LineString, Point
from shapely.strtree import STRtree
from pyproj import Transformer

METERS_PER_DEGREE_LAT = 111320.0
CELL_M = 30.0
WINDOW_HALF_WIDTH_M = 3000.0  # 6km x 6km analysis window per locality
WINDOW_PAD_PX = int(round(WINDOW_HALF_WIDTH_M / CELL_M))  # 100 px half-width -> 200x200 (+1)
FOCAL_1KM_RADIUS_PX = int(round(1000.0 / CELL_M))  # 33 px
BUFFER_500M_RADIUS_PX = int(round(500.0 / CELL_M))  # 17 px
STREAM_AREA_THRESHOLD_M2 = 500000.0  # 0.5 km^2
TAN_BETA_FLOOR = 1e-3
BOOTSTRAP_SEED = 20261223
N_BOOT = 10000

EVENT_UTM = {
    'Event A: Cyclone Michaung (Chennai, 3-8 Dec 2023)': 'EPSG:32644',
    'Event B: Kerala floods (Aug 2018)': 'EPSG:32643',
    'Event C: Hyderabad urban floods (Oct 2020)': 'EPSG:32644',
}
EVENT_TILES = {
    'Event A: Cyclone Michaung (Chennai, 3-8 Dec 2023)': ['dem_N12_00_E080_00.tif', 'dem_N13_00_E080_00.tif'],
    'Event B: Kerala floods (Aug 2018)': ['dem_N09_00_E076_00.tif', 'dem_N10_00_E076_00.tif'],
    'Event C: Hyderabad urban floods (Oct 2020)': ['dem_N17_00_E078_00.tif'],
}
HYDERABAD_CURRENT_SCIENCE_ONLY = {
    'Begumpet', 'Ameerpet', 'Madhapur', 'Tulasi Nagar', 'Rajiv Gandhi Nagar',
    'Adarsha Nagar', 'Pragathi Nagar', 'Laxmi Nagar', 'Chandra Nagar',
}

FEATURES = ['F1_rel_elev', 'F2_relief_1km', 'F3_depression_depth', 'F4_twi', 'F5_hand', 'F6_dist_waterway']
LOW_IS_MORE_RETENTION = {'F1_rel_elev': True, 'F2_relief_1km': True, 'F3_depression_depth': False,
                          'F4_twi': False, 'F5_hand': True, 'F6_dist_waterway': False}


def cardinal_offsets(lat, lon, offset_m=300.0):
    """Same convention as elevationService.js's buildOffsetPoints."""
    lat_off = offset_m / METERS_PER_DEGREE_LAT
    lon_off = offset_m / (METERS_PER_DEGREE_LAT * np.cos(np.radians(lat)))
    return {
        'center': (lat, lon), 'north': (lat + lat_off, lon), 'south': (lat - lat_off, lon),
        'east': (lat, lon + lon_off), 'west': (lat, lon - lon_off),
    }


def disk_footprint(radius_px):
    y, x = np.ogrid[-radius_px:radius_px + 1, -radius_px:radius_px + 1]
    return (x * x + y * y) <= radius_px * radius_px


def focal_mean(arr, radius_px):
    """NaN-aware circular focal mean: NaN pixels are excluded from each
    window's average rather than propagating (plain fftconvolve would turn
    any window that merely touches one NaN pixel into NaN, which both the
    1km F1/F2 windows and the 500m sampling buffer are wide enough to do
    very often near any real NaN in a DEM-derived raster like HAND)."""
    disk = disk_footprint(radius_px).astype(float)
    valid = (~np.isnan(arr)).astype(float)
    filled = np.where(valid > 0, arr, 0.0)
    numerator = fftconvolve(filled, disk, mode='same')
    denominator = fftconvolve(valid, disk, mode='same')
    with np.errstate(invalid='ignore', divide='ignore'):
        result = numerator / denominator
    result[denominator < 0.5] = np.nan
    return result


def build_event_mosaic(data_dir, tile_files):
    paths = [os.path.join(data_dir, t) for t in tile_files]
    srcs = [rasterio.open(p) for p in paths]
    mosaic, out_transform = rio_merge(srcs)
    crs = srcs[0].crs
    for s in srcs:
        s.close()
    return mosaic[0], out_transform, crs


def crop_wgs84_window(mosaic, transform, lat, lon, half_width_m=4500.0):
    """Crop a generous WGS84-degree box around (lat, lon) before reprojecting."""
    lat_off = half_width_m / METERS_PER_DEGREE_LAT
    lon_off = half_width_m / (METERS_PER_DEGREE_LAT * np.cos(np.radians(lat)))
    row_max, col_min = rasterio.transform.rowcol(transform, lon - lon_off, lat - lat_off)
    row_min, col_max = rasterio.transform.rowcol(transform, lon + lon_off, lat + lat_off)
    row_min, row_max = max(0, row_min), min(mosaic.shape[0] - 1, row_max)
    col_min, col_max = max(0, col_min), min(mosaic.shape[1] - 1, col_max)
    sub = mosaic[row_min:row_max + 1, col_min:col_max + 1]
    sub_transform = transform * Affine.translation(col_min, row_min)
    return sub, sub_transform


def reproject_locality_window(mosaic, transform, src_crs, lat, lon, dst_crs):
    """Reproject a small WGS84 crop around (lat, lon) to a locality-centred UTM grid."""
    sub, sub_transform = crop_wgs84_window(mosaic, transform, lat, lon)
    xs, ys = warp_transform(src_crs, dst_crs, [lon], [lat])
    cx, cy = xs[0], ys[0]
    size = 2 * WINDOW_PAD_PX + 1
    origin_x = cx - WINDOW_PAD_PX * CELL_M
    origin_y = cy + WINDOW_PAD_PX * CELL_M
    dst_transform = Affine(CELL_M, 0, origin_x, 0, -CELL_M, origin_y)
    dst = np.full((size, size), np.nan, dtype=np.float64)
    reproject(
        source=sub.astype(np.float64), destination=dst,
        src_transform=sub_transform, src_crs=src_crs,
        dst_transform=dst_transform, dst_crs=dst_crs,
        resampling=Resampling.bilinear, src_nodata=np.nan, dst_nodata=np.nan,
    )
    return dst, dst_transform, (cx, cy)


def compute_terrain_rasters(dem, cell=CELL_M):
    """F1-F4-F5 rasters over the full locality window, via pysheds."""
    shape = dem.shape
    affine = AffineT(cell, 0, 0, 0, -cell, 0)
    vf = ViewFinder(affine=affine, shape=shape, crs='EPSG:32644', nodata=np.nan)
    dem_r = Raster(np.nan_to_num(dem, nan=np.nanmean(dem)), viewfinder=vf)

    grid = Grid(viewfinder=vf)
    # Full priority-flood fill = fill_pits (single-cell pits) THEN
    # fill_depressions (multi-cell basins) -- pysheds splits what a
    # textbook priority-flood algorithm does in one pass into these two
    # steps; using fill_depressions alone (as pysheds' own tutorials do
    # when depressions, not pits, are the only concern) silently leaves
    # every single-cell pit unfilled, which a real-data check this session
    # showed are common (627 of 40401 cells in one test window) while
    # true multi-cell depressions were zero in every window tested.
    pit_filled = grid.fill_pits(dem_r)
    filled = grid.fill_depressions(pit_filled)
    f3 = np.asarray(filled) - np.asarray(dem_r)

    flooded = grid.resolve_flats(filled)
    fdir = grid.flowdir(flooded)
    acc = np.asarray(grid.accumulation(fdir))

    gy, gx = np.gradient(np.asarray(dem_r), cell)
    tan_beta = np.sqrt(gx ** 2 + gy ** 2)
    tan_beta = np.maximum(tan_beta, TAN_BETA_FLOOR)
    a_specific = (acc + 1.0) * cell
    f4_twi = np.log(a_specific / tan_beta)

    stream_bool = (acc * cell * cell) >= STREAM_AREA_THRESHOLD_M2
    stream_r = Raster(stream_bool, viewfinder=fdir.viewfinder)
    hand = np.asarray(grid.compute_hand(fdir, dem_r, stream_r))

    f1_rel_elev = np.asarray(dem_r) - focal_mean(np.asarray(dem_r), FOCAL_1KM_RADIUS_PX)
    disk1km = disk_footprint(FOCAL_1KM_RADIUS_PX)
    f2_relief = maximum_filter(np.asarray(dem_r), footprint=disk1km) - minimum_filter(np.asarray(dem_r), footprint=disk1km)

    return {'F1_rel_elev': f1_rel_elev, 'F2_relief_1km': f2_relief, 'F3_depression_depth': f3,
            'F4_twi': f4_twi, 'F5_hand': hand, 'n_stream_px': int(stream_bool.sum())}


def point_to_pixel(dst_transform, x, y):
    col, row = ~dst_transform * (x, y)
    return int(round(row)), int(round(col))


def sample_locality_feature(raster_dict, dst_transform, lat, lon, utm_crs, cell=CELL_M):
    """500m-buffer-averaged, then 5-point-averaged value for each F1-F5."""
    offsets = cardinal_offsets(lat, lon)
    buffered = {k: focal_mean(v, BUFFER_500M_RADIUS_PX) for k, v in raster_dict.items() if k not in ('n_stream_px',)}
    point_values = {k: [] for k in buffered}
    for _, (plat, plon) in offsets.items():
        xs, ys = warp_transform('EPSG:4326', utm_crs, [plon], [plat])
        row, col = point_to_pixel(dst_transform, xs[0], ys[0])
        for k, arr in buffered.items():
            if 0 <= row < arr.shape[0] and 0 <= col < arr.shape[1]:
                point_values[k].append(arr[row, col])
    return {k: (float(np.nanmean(v)) if len(v) > 0 else None) for k, v in point_values.items()}


class WaterwayHandler(osmium.SimpleHandler):
    def __init__(self):
        super().__init__()
        self.lines = []  # list of (lon,lat) coordinate lists

    def way(self, w):
        if 'waterway' not in w.tags:
            return
        try:
            coords = [(n.lon, n.lat) for n in w.nodes if n.location.valid()]
        except Exception:
            coords = []
        if len(coords) >= 2:
            self.lines.append(coords)


def extract_waterways(pbf_path, bbox_lonlat):
    """bbox_lonlat = (min_lon, min_lat, max_lon, max_lat); returns list of LineStrings (lon,lat)."""
    handler = WaterwayHandler()
    handler.apply_file(pbf_path, locations=True, idx='flex_mem')
    lines = []
    minx, miny, maxx, maxy = bbox_lonlat
    for coords in handler.lines:
        xs = [c[0] for c in coords]
        ys = [c[1] for c in coords]
        if max(xs) < minx or min(xs) > maxx or max(ys) < miny or min(ys) > maxy:
            continue
        lines.append(LineString(coords))
    return lines


def nearest_waterway_distance_m(lines_utm, x, y):
    if not lines_utm:
        return None
    pt = Point(x, y)
    return min(line.distance(pt) for line in lines_utm)


def rank01(values):
    """Fractional (average-tie) rank scaled to [0,1]; NaN-safe (NaNs excluded, returned as NaN)."""
    values = np.asarray(values, dtype=float)
    mask = ~np.isnan(values)
    out = np.full(values.shape, np.nan)
    if mask.sum() <= 1:
        if mask.sum() == 1:
            out[mask] = 0.5
        return out
    ranks = rankdata(values[mask], method='average')
    out[mask] = (ranks - 1) / (mask.sum() - 1)
    return out


def main():
    data_dir, out_csv, out_summary_csv = sys.argv[1], sys.argv[2], sys.argv[3]
    repo_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    outcomes = pd.read_csv(os.path.join(repo_root, 'supplementary', 'results', 'E9_outcomes.csv'))

    feed_log = []
    rows = []

    pbf_path = os.path.join(data_dir, 'southern-zone.osm.pbf')
    f6_available = os.path.exists(pbf_path)
    if not f6_available:
        feed_log.append('F6: southern-zone.osm.pbf not found in data_dir -- F6 reported as not computed for all localities')

    for event, group in outcomes.groupby('event', sort=False):
        print(f'=== {event} ===')
        utm_crs = EVENT_UTM[event]
        tiles = EVENT_TILES[event]
        missing_tiles = [t for t in tiles if not os.path.exists(os.path.join(data_dir, t))]
        if missing_tiles:
            feed_log.append(f'{event}: missing DEM tiles {missing_tiles} -- F1-F5 not computed for this event\'s localities')
            for _, loc in group.iterrows():
                rows.append({'event': event, 'locality': loc['locality'], 'lat': loc['lat'], 'lon': loc['lon'],
                             'observed_class': loc['outcome_class'], 'hours_if_stated': loc['hours_if_stated'],
                             **{f: None for f in FEATURES}, 'n_stream_px': None})
            continue

        mosaic, transform, src_crs = build_event_mosaic(data_dir, tiles)

        lines_lonlat = []
        if f6_available:
            lat_min, lat_max = group['lat'].min() - 0.1, group['lat'].max() + 0.1
            lon_min, lon_max = group['lon'].min() - 0.1, group['lon'].max() + 0.1
            try:
                lines_lonlat = extract_waterways(pbf_path, (lon_min, lat_min, lon_max, lat_max))
                print(f'  F6: {len(lines_lonlat)} waterway ways near this event')
            except Exception as err:
                feed_log.append(f'{event}: F6 extraction failed ({err}) -- F6 not computed for this event\'s localities')
                lines_lonlat = []
        transformer = Transformer.from_crs('EPSG:4326', utm_crs, always_xy=True)
        lines_utm = []
        for line in lines_lonlat:
            xy = [transformer.transform(lo, la) for lo, la in line.coords]
            lines_utm.append(LineString(xy))

        for _, loc in group.iterrows():
            lat, lon = float(loc['lat']), float(loc['lon'])
            print(f"  {loc['locality']} ...", end=' ')
            try:
                dem_win, dst_transform, (cx, cy) = reproject_locality_window(mosaic, transform, src_crs, lat, lon, utm_crs)
                rasters = compute_terrain_rasters(dem_win)
                vals = sample_locality_feature(rasters, dst_transform, lat, lon, utm_crs)
                n_stream_px = rasters['n_stream_px']
            except Exception as err:
                feed_log.append(f"{event}/{loc['locality']}: F1-F5 computation failed ({err})")
                vals = {f: None for f in ['F1_rel_elev', 'F2_relief_1km', 'F3_depression_depth', 'F4_twi', 'F5_hand']}
                n_stream_px = None

            f6_val = None
            if lines_utm:
                offsets = cardinal_offsets(lat, lon)
                dists = []
                for _, (plat, plon) in offsets.items():
                    x, y = transformer.transform(plon, plat)
                    d = nearest_waterway_distance_m(lines_utm, x, y)
                    if d is not None:
                        dists.append(d)
                if dists:
                    f6_val = float(np.mean(dists))
            vals['F6_dist_waterway'] = f6_val

            print({k: (round(v, 2) if isinstance(v, float) else v) for k, v in vals.items()})
            rows.append({'event': event, 'locality': loc['locality'], 'lat': lat, 'lon': lon,
                         'observed_class': loc['outcome_class'], 'hours_if_stated': loc['hours_if_stated'],
                         **vals, 'n_stream_px': n_stream_px})

    df = pd.DataFrame(rows)

    # E13's 250m-DEM slope, for test (e) -- read-only reference to an already-committed file.
    e13_path = os.path.join(repo_root, 'supplementary', 'results', 'E13_factor_breakdown.csv')
    slope250 = pd.read_csv(e13_path)[['event', 'locality', 'slope_deg']].rename(columns={'slope_deg': 'F_slope_250m_e13'})
    df = df.merge(slope250, on=['event', 'locality'], how='left')

    # Rank-normalise within each event (ranking is set-dependent, recomputed per analysis below).
    def add_ranks_and_composite(frame, feature_cols, suffix=''):
        frame = frame.copy()
        for ev, idx in frame.groupby('event').groups.items():
            sub = frame.loc[idx]
            for f in feature_cols:
                signed = sub[f].astype(float) * (-1.0 if LOW_IS_MORE_RETENTION.get(f, False) else 1.0)
                frame.loc[idx, f + '_rank' + suffix] = rank01(signed.values)
        rank_cols = [f + '_rank' + suffix for f in feature_cols]
        frame['composite' + suffix] = frame[rank_cols].mean(axis=1, skipna=True)
        frame['composite' + suffix + '_n_features'] = frame[rank_cols].notna().sum(axis=1)
        return frame

    df = add_ranks_and_composite(df, FEATURES)
    df.to_csv(out_csv, index=False)
    print(f'\nWrote {out_csv}')

    with open(out_csv + '.feedlog.json', 'w') as f:
        json.dump(feed_log, f, indent=2)
    for line in feed_log:
        print('FEED ISSUE:', line)

    # ---------------- Tests a-e ----------------
    summary = {'feed_log': feed_log}
    rng = np.random.default_rng(BOOTSTRAP_SEED)

    def bootstrap_ci(x, y, n_boot=N_BOOT):
        n = len(x)
        if n < 4:
            return None, None, 0
        boots = []
        idx = np.arange(n)
        for _ in range(n_boot):
            samp = rng.choice(idx, size=n, replace=True)
            xs, ys = x[samp], y[samp]
            if np.std(xs) == 0 or np.std(ys) == 0:
                continue
            r, _ = spearmanr(xs, ys)
            if np.isfinite(r):
                boots.append(r)
        if not boots:
            return None, None, 0
        return float(np.percentile(boots, 2.5)), float(np.percentile(boots, 97.5)), len(boots)

    def test_a(frame, feature_cols):
        out = {'per_event': {}, 'pooled': {}}
        for ev, sub in frame.groupby('event'):
            sub_h = sub[sub['hours_if_stated'].notna()]
            out['per_event'][ev] = {}
            for f in feature_cols + ['composite']:
                pair = sub_h[[f, 'hours_if_stated']].dropna()
                if len(pair) < 4:
                    out['per_event'][ev][f] = {'n': len(pair), 'rho': None, 'ci': None}
                    continue
                x, y = pair[f].values.astype(float), pair['hours_if_stated'].values.astype(float)
                rho, _ = spearmanr(x, y)
                lo, hi, nb = bootstrap_ci(x, y)
                out['per_event'][ev][f] = {'n': int(len(pair)), 'rho': float(rho) if np.isfinite(rho) else None, 'ci': [lo, hi], 'n_boot': nb}
        # pooled, after within-event ranking of hours and feature among hours-stated localities
        pooled_rows = []
        for ev, sub in frame.groupby('event'):
            sub_h = sub[sub['hours_if_stated'].notna()].copy()
            sub_h['hours_rank'] = rank01(sub_h['hours_if_stated'].values)
            pooled_rows.append(sub_h)
        pooled = pd.concat(pooled_rows)
        for f in feature_cols + ['composite']:
            sub2 = pooled[[f, 'hours_if_stated']].copy()
            ranks = []
            for ev, s in pooled.groupby('event'):
                ranks.append(pd.Series(rank01(s[f].values), index=s.index))
            frank = pd.concat(ranks)
            pair = pd.DataFrame({'frank': frank, 'hrank': pooled['hours_rank']}).dropna()
            if len(pair) < 4:
                out['pooled'][f] = {'n': len(pair), 'rho': None, 'ci': None}
                continue
            x, y = pair['frank'].values, pair['hrank'].values
            rho, _ = spearmanr(x, y)
            lo, hi, nb = bootstrap_ci(x, y)
            out['pooled'][f] = {'n': int(len(pair)), 'rho': float(rho) if np.isfinite(rho) else None, 'ci': [lo, hi], 'n_boot': nb}
        return out

    def test_b(frame, feature_cols):
        from sklearn.metrics import roc_auc_score
        out = {}
        y_true = (frame['observed_class'] == 'prolonged').astype(int)
        for f in feature_cols + ['composite']:
            pair = frame[[f]].copy()
            pair['y'] = y_true
            pair = pair.dropna()
            if pair['y'].nunique() < 2 or len(pair) < 4:
                out[f] = {'n': len(pair), 'n_pos': int(pair['y'].sum()), 'auc': None}
                continue
            try:
                auc = roc_auc_score(pair['y'], pair[f])
            except Exception:
                auc = None
            out[f] = {'n': int(len(pair)), 'n_pos': int(pair['y'].sum()), 'n_neg': int((1 - pair['y']).sum()), 'auc': float(auc) if auc is not None else None}
        return out

    full_frame = df
    summary['n_prolonged'] = int((full_frame['observed_class'] == 'prolonged').sum())
    summary['n_slow'] = int((full_frame['observed_class'] == 'slow').sum())

    summary['test_a_full'] = test_a(full_frame, FEATURES)
    summary['test_b_full'] = test_b(full_frame, FEATURES)
    summary['test_c_leave_one_event_out'] = {
        ev: summary['test_a_full']['per_event'][ev]['composite'] for ev in full_frame['event'].unique()
    }
    summary['test_c_note'] = ('Composite is rank-normalised within each event and no weight is fitted anywhere, '
                               'so holding any other event out cannot change a given event\'s own composite or its '
                               'own Spearman rho above -- there is no cross-event parameter to leak.')

    # d. sensitivity: drop the 9 Current-Science-only Hyderabad rows, recompute ranks + composite on the reduced set
    reduced = df[~df['locality'].isin(HYDERABAD_CURRENT_SCIENCE_ONLY)].copy()
    reduced = reduced.drop(columns=[c for c in reduced.columns if c.endswith('_rank') or c.startswith('composite')])
    reduced = add_ranks_and_composite(reduced, FEATURES)
    summary['test_d_sensitivity_n_localities'] = int(len(reduced))
    summary['test_d_a'] = test_a(reduced, FEATURES)
    summary['test_d_b'] = test_b(reduced, FEATURES)
    summary['test_d_c_leave_one_event_out'] = {
        ev: summary['test_d_a']['per_event'][ev]['composite'] for ev in reduced['event'].unique()
    }

    # e. 250m DEM comparison (slope only)
    e13_frame = df[['event', 'locality', 'hours_if_stated', 'observed_class', 'F_slope_250m_e13']].copy()
    e13_frame['F_slope_250m_e13_signed'] = e13_frame['F_slope_250m_e13']  # low slope = more retention, same as F2
    for ev, idx in e13_frame.groupby('event').groups.items():
        sub = e13_frame.loc[idx]
        e13_frame.loc[idx, 'composite'] = rank01(-sub['F_slope_250m_e13'].values)
    summary['test_e_250m_slope_only'] = test_a(e13_frame, [])

    with open(out_summary_csv.replace('.csv', '.json'), 'w') as f:
        json.dump(summary, f, indent=2, default=str)
    pd.json_normalize(summary, sep='__').to_csv(out_summary_csv, index=False)
    print(f'Wrote {out_summary_csv} and {out_summary_csv.replace(".csv", ".json")}')


if __name__ == '__main__':
    main()
