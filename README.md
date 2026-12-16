# radnet-mirror

An hourly, browser-friendly JSON mirror of the U.S. EPA's
[RadNet](https://www.epa.gov/radnet) near-real-time air monitoring data: gamma dose rate and
gamma count rates from about 140 fixed stations across the United States and Puerto Rico.

EPA publishes these readings only as whole-year CSV files (about 0.9 MB each by December) with no
CORS headers, so a web page cannot read them directly. This repository fetches them on a schedule
with GitHub Actions and publishes small JSON files on GitHub Pages, which serves every file with
`Access-Control-Allow-Origin: *`.

**Base URL:** <https://funkedope.github.io/radnet-mirror/>

| File | Size | Contents |
| --- | --- | --- |
| [`stations.json`](https://funkedope.github.io/radnet-mirror/stations.json) | ~20 KB | Station list with coordinates |
| [`latest.json`](https://funkedope.github.io/radnet-mirror/latest.json) | ~50 KB | Newest reading for every station, with a 30-day normal range |
| `stations/{id}.json` | ~10 KB | The last 48 hours of hourly readings for one station |
| [`status.json`](https://funkedope.github.io/radnet-mirror/status.json) | tiny | Which stations failed to download on the last run |

```js
const res = await fetch('https://funkedope.github.io/radnet-mirror/latest.json');
const { generated_at, stations } = await res.json();
const phl = stations['pa-philadelphia'];
console.log(`${phl.dose} nSv/h at ${phl.time} (normal ${phl.normal.p05}–${phl.normal.p95})`);
```

## Update schedule

- The workflow [`update.yml`](.github/workflows/update.yml) runs every hour at :25 UTC. GitHub
  often starts scheduled runs late and occasionally drops one.
- Every run downloads each station's current-year CSV again and rebuilds the full 48-hour window,
  so a delayed or dropped run leaves no gap once the next run succeeds.
- EPA readings appear roughly 60 to 80 minutes after collection, so the newest reading is
  usually 1 to 2 hours old. Check `time` / `age_min`, and `generated_at` for when the mirror ran.
- GitHub Pages sends `Cache-Control: max-age=600`, so browsers and the CDN may serve a copy up
  to 10 minutes old after a deploy. That is small next to the hourly schedule.
- Requests to EPA are sequential, with a 1.5 second pause between them and a descriptive
  User-Agent. A full run takes about 5 minutes.
- If a station's download fails, its previously published file is reused and marked
  `"stale": true`. If more than half the stations fail (EPA outage), the run fails and the last
  good deployment stays online.
- History is not committed. Each run deploys a fresh Pages artifact, so the repository does not
  grow. Only the last 48 hours are kept; EPA's own CSV files are the archive.
- After each deploy a `verify` job fetches the live `latest.json` with an `Origin` header and
  fails the run if the `Access-Control-Allow-Origin: *` header is missing or the data is stale.
- GitHub disables scheduled workflows in repositories with no activity for 60 days. Each run
  re-enables its own workflow through the API, which resets that timer without a commit.

## Formats

All times are ISO 8601 UTC. Dose rates are **nSv/h** (nanosieverts per hour) as reported by EPA.
Missing values are `null`. Station ids are `{state}-{city}` in lower case, e.g. `pa-philadelphia`,
`ca-los-angeles`, `ny-nyc-eml`.

### `stations.json`

```json
{
  "generated_at": "2026-12-16T06:31:04Z",
  "count": 140,
  "stations": [
    { "id": "pa-philadelphia", "name": "Philadelphia", "state": "PA",
      "lat": 40.0094, "lon": -75.1333,
      "source": "https://radnet.epa.gov/cdx-radnet-rest/api/rest/csv/2026/fixed/PA/PHILADELPHIA" }
  ]
}
```

Coordinates are city-level (the Census place centroid, or a hand-picked city point), not the
monitor's exact position, which EPA does not publish in machine-readable form. They are good for
"nearest station" lookups, not for mapping the monitor itself.

### `latest.json`

```json
{
  "generated_at": "2026-12-16T06:31:04Z",
  "units": { "dose": "nSv/h" },
  "normal_window_days": 30,
  "stations": {
    "pa-philadelphia": {
      "id": "pa-philadelphia", "name": "Philadelphia", "state": "PA", "lat": 40.0094, "lon": -75.1333,
      "time": "2026-12-16T04:36:00Z", "age_min": 115, "dose": 58, "status": "APPROVED",
      "normal": { "days": 30, "n": 716, "min": 41, "p05": 43, "p50": 47, "p95": 55, "max": 61,
                  "mean": 47.6, "sd": 3.9 }
    }
  }
}
```

- `time`, `dose`, `status`: the newest reading with a dose value in this year's file (it may be
  older than 48 hours for a station that is offline; see `age_min`).
- `normal`: statistics of the station's hourly dose readings over the previous 30 days
  (`days` is shorter early in January, when the current year's file is short). `p05` to `p95` is
  a reasonable "normal range" band. Dose rate rises for a few hours during rain or snow as radon
  decay products wash out of the air, so readings above `p95` during precipitation are ordinary.
- `stale: true` appears when the station could not be downloaded on the last run.

### `stations/{id}.json`

```json
{
  "generated_at": "2026-12-16T06:31:04Z",
  "station": { "id": "pa-philadelphia", "name": "Philadelphia", "state": "PA", "lat": 40.0094, "lon": -75.1333 },
  "source": "https://radnet.epa.gov/cdx-radnet-rest/api/rest/csv/2026/fixed/PA/PHILADELPHIA",
  "window_hours": 48,
  "range_48h": { "min": 42, "max": 58 },
  "normal": { "days": 30, "n": 716, "p05": 43, "p50": 47, "p95": 55, "...": "same as latest.json" },
  "readings": [
    { "time": "2026-12-16T04:36:00Z", "dose": 58,
      "cpm": [1955, 1246, 344, 204, 122, 161, 122, 55], "status": "APPROVED" }
  ]
}
```

- `readings` are oldest first, roughly one per hour.
- `cpm` is the eight gamma count rate energy ranges R02 to R09 (counts per minute), in that order.
  R02 is the lowest energy range and R09 the highest. See EPA's RadNet documentation for the
  energy windows.
- `status` is EPA's review status for the reading, e.g. `APPROVED`. Recent readings may carry a
  provisional status and can be revised.

## Source and license

Data: U.S. Environmental Protection Agency, RadNet near-real-time air monitoring, from the
[RadNet CSV File Downloads](https://www.epa.gov/radnet/radnet-csv-file-downloads) endpoint
`https://radnet.epa.gov/cdx-radnet-rest/api/rest/csv/{YEAR}/fixed/{STATE}/{CITY}`.
Works of the U.S. federal government are in the public domain in the United States
(17 U.S.C. § 105). This mirror is not affiliated with or endorsed by EPA. Readings are passed
through unchanged apart from format conversion; for official use, consult EPA directly.

Station coordinates come from the U.S. Census Bureau Gazetteer places file (public domain).

The code in this repository is released into the public domain under [The Unlicense](LICENSE).

## Repository layout

| Path | Purpose |
| --- | --- |
| `scripts/update.js` | The hourly job: downloads CSVs, writes `dist/` (no dependencies, Node 20+) |
| `stations.seed.json` | Station list: id, name, state, coordinates and EPA's city name for the URL |
| `scripts/build-stations.js` | One-off helper that regenerated `stations.seed.json` from EPA's downloads page and the Census Gazetteer |
| `site/index.html` | Landing page copied into the published site |
| `.github/workflows/update.yml` | Hourly schedule, Pages deploy, keepalive |

Run locally (needs network access to radnet.epa.gov):

```sh
ONLY=pa-philadelphia,ca-los-angeles node scripts/update.js   # writes ./dist
```

When EPA adds or retires a station, edit `stations.seed.json` (or rerun `build-stations.js`
against a fresh copy of the downloads page and the Gazetteer file).
