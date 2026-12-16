#!/usr/bin/env node
// Builds the published mirror in ./dist from EPA RadNet's year-to-date CSV files.
//
// For every station in stations.seed.json it downloads
//   https://radnet.epa.gov/cdx-radnet-rest/api/rest/csv/{YEAR}/fixed/{ST}/{CITY}
// one at a time with a pause between requests, then writes:
//   dist/stations.json        station list with coordinates
//   dist/latest.json          newest reading per station, plus a 30-day normal range
//   dist/stations/{id}.json   the last 48 hours of hourly readings
//
// Every run rebuilds the full 48-hour window, so a missed run fixes itself on the next one.
// If a station cannot be downloaded, its last published file is fetched back from the live
// site (PUBLIC_BASE) and reused, marked "stale", so one EPA hiccup does not blank a station.
//
// Env: PUBLIC_BASE (live site URL, for carry-over), DELAY_MS (pause between requests, default 1500),
//      ONLY (comma-separated station ids, for local testing), NOW (ISO time override, for testing).
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'dist');
const SOURCE = 'https://radnet.epa.gov/cdx-radnet-rest/api/rest/csv';
const UA = 'radnet-mirror/1.0 (+https://github.com/FunkeDope/radnet-mirror)';
const DELAY_MS = Number(process.env.DELAY_MS ?? 1500);
const PUBLIC_BASE = (process.env.PUBLIC_BASE || '').replace(/\/$/, '');
const WINDOW_H = 48;
const NORMAL_DAYS = 30;
const HOUR = 3600e3;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// "12/16/2026 04:36:00" (UTC) -> epoch ms
function parseTime(s) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2}):(\d{2})$/.exec(s.trim());
  return m ? Date.UTC(+m[3], +m[1] - 1, +m[2], +m[4], +m[5], +m[6]) : NaN;
}
const num = (s) => {
  if (s == null || s.trim() === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

function parseCsv(text) {
  const lines = text.split(/\r?\n/);
  const header = (lines.shift() || '').split(',').map((h) => h.trim().toUpperCase());
  const iTime = header.indexOf('SAMPLE COLLECTION TIME');
  const iDose = header.findIndex((h) => h.startsWith('DOSE EQUIVALENT RATE'));
  const iStatus = header.indexOf('STATUS');
  const iCpm = [];
  for (let r = 2; r <= 9; r++) iCpm.push(header.findIndex((h) => h.startsWith(`GAMMA COUNT RATE R0${r}`)));
  if (iTime < 0 || iDose < 0) throw new Error(`unexpected CSV header: ${header.join(',')}`);
  const rows = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    const f = line.split(',');
    const t = parseTime(f[iTime] || '');
    if (!Number.isFinite(t)) continue;
    rows.push({
      t,
      dose: num(f[iDose]),
      cpm: iCpm.map((i) => (i < 0 ? null : num(f[i]))),
      status: iStatus < 0 ? null : (f[iStatus] || '').trim() || null,
    });
  }
  return rows.sort((a, b) => a.t - b.t);
}

async function fetchText(url, tries = 3) {
  let lastErr;
  for (let a = 1; a <= tries; a++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(90e3) });
      if (res.status === 404) return null; // no file for that year (e.g. new or retired station)
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } catch (e) {
      lastErr = e;
      if (a < tries) await sleep(5000 * a);
    }
  }
  throw lastErr;
}

const csvUrl = (year, s) => `${SOURCE}/${year}/fixed/${encodeURIComponent(s.state)}/${encodeURIComponent(s.epa_city)}`;

function quantile(sorted, q) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}
const round = (n, d = 1) => (n == null ? null : Math.round(n * 10 ** d) / 10 ** d);
const iso = (t) => new Date(t).toISOString().replace('.000Z', 'Z');

function normalRange(rows, now) {
  const from = now - NORMAL_DAYS * 24 * HOUR;
  const doses = rows.filter((r) => r.t >= from && r.dose != null).map((r) => r.dose).sort((a, b) => a - b);
  if (!doses.length) return null;
  const mean = doses.reduce((a, b) => a + b, 0) / doses.length;
  const sd = Math.sqrt(doses.reduce((a, b) => a + (b - mean) ** 2, 0) / doses.length);
  const first = rows.find((r) => r.t >= from && r.dose != null);
  return {
    days: round((now - Math.max(from, first.t)) / (24 * HOUR), 1),
    n: doses.length,
    min: doses[0],
    p05: round(quantile(doses, 0.05)),
    p50: round(quantile(doses, 0.5)),
    p95: round(quantile(doses, 0.95)),
    max: doses[doses.length - 1],
    mean: round(mean),
    sd: round(sd, 2),
  };
}

async function previous(id) {
  if (!PUBLIC_BASE) return null;
  try {
    const res = await fetch(`${PUBLIC_BASE}/stations/${id}.json`, { signal: AbortSignal.timeout(30e3) });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

function writeJson(rel, obj) {
  const p = path.join(OUT, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(obj) + '\n');
}

async function main() {
  const now = process.env.NOW ? Date.parse(process.env.NOW) : Date.now();
  const generatedAt = iso(now);
  let stations = JSON.parse(fs.readFileSync(path.join(ROOT, 'stations.seed.json'), 'utf8'));
  if (process.env.ONLY) {
    const only = new Set(process.env.ONLY.split(','));
    stations = stations.filter((s) => only.has(s.id));
  }

  const year = new Date(now).getUTCFullYear();
  // Before the 48-hour window (or most of the normal-range window) is covered by this year's
  // file, also read last year's. Only matters in the first days of January.
  const needPrev = new Date(now - 7 * 24 * HOUR).getUTCFullYear() < year;
  const windowFrom = now - WINDOW_H * HOUR;

  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(path.join(OUT, 'stations'), { recursive: true });

  const latest = {};
  const failures = [];
  let first = true;

  for (const s of stations) {
    let rows = null;
    let error = null;
    try {
      rows = [];
      for (const y of needPrev ? [year - 1, year] : [year]) {
        if (!first) await sleep(DELAY_MS);
        first = false;
        const text = await fetchText(csvUrl(y, s));
        if (text) rows.push(...parseCsv(text));
      }
      rows.sort((a, b) => a.t - b.t);
    } catch (e) {
      error = String(e && e.message ? e.message : e);
      rows = null;
    }

    const meta = { id: s.id, name: s.name, state: s.state, lat: s.lat, lon: s.lon };

    if (!rows) {
      failures.push({ id: s.id, error });
      console.error(`FAIL ${s.id}: ${error}`);
      const prev = await previous(s.id);
      if (prev) {
        writeJson(`stations/${s.id}.json`, { ...prev, stale: true, error, generated_at: generatedAt });
        const last = prev.readings && prev.readings[prev.readings.length - 1];
        latest[s.id] = {
          ...meta,
          time: last ? last.time : null,
          age_min: last ? Math.round((now - Date.parse(last.time)) / 60e3) : null,
          dose: last ? last.dose : null,
          status: last ? last.status : null,
          normal: prev.normal || null,
          stale: true,
        };
      } else {
        writeJson(`stations/${s.id}.json`, { generated_at: generatedAt, station: meta, stale: true, error, readings: [] });
        latest[s.id] = { ...meta, time: null, age_min: null, dose: null, status: null, normal: null, stale: true };
      }
      continue;
    }

    const recent = rows.filter((r) => r.t >= windowFrom && r.t <= now + HOUR);
    const readings = recent.map((r) => ({ time: iso(r.t), dose: r.dose, cpm: r.cpm, status: r.status }));
    const normal = normalRange(rows, now);
    const doses = recent.map((r) => r.dose).filter((d) => d != null);
    const lastRow = [...rows].reverse().find((r) => r.dose != null) || null;

    writeJson(`stations/${s.id}.json`, {
      generated_at: generatedAt,
      station: meta,
      source: csvUrl(year, s),
      window_hours: WINDOW_H,
      range_48h: doses.length ? { min: Math.min(...doses), max: Math.max(...doses) } : null,
      normal,
      readings,
    });
    latest[s.id] = {
      ...meta,
      time: lastRow ? iso(lastRow.t) : null,
      age_min: lastRow ? Math.round((now - lastRow.t) / 60e3) : null,
      dose: lastRow ? lastRow.dose : null,
      status: lastRow ? lastRow.status : null,
      normal,
    };
    console.log(`ok   ${s.id.padEnd(28)} ${readings.length} readings, last ${lastRow ? iso(lastRow.t) : '-'} ${lastRow ? lastRow.dose : ''}`);
  }

  writeJson('stations.json', {
    generated_at: generatedAt,
    count: stations.length,
    stations: stations.map((s) => ({
      id: s.id,
      name: s.name,
      state: s.state,
      lat: s.lat,
      lon: s.lon,
      source: csvUrl(year, s),
    })),
  });
  writeJson('latest.json', {
    generated_at: generatedAt,
    units: { dose: 'nSv/h' },
    normal_window_days: NORMAL_DAYS,
    stations: latest,
  });
  writeJson('status.json', {
    generated_at: generatedAt,
    stations: stations.length,
    failed: failures.length,
    failures,
  });
  fs.writeFileSync(path.join(OUT, '.nojekyll'), '');
  fs.copyFileSync(path.join(ROOT, 'site', 'index.html'), path.join(OUT, 'index.html'));

  console.log(`done: ${stations.length - failures.length}/${stations.length} stations fetched`);
  // Fail the run only if most stations failed (EPA down): keep the last good deploy live.
  if (failures.length > stations.length / 2) {
    console.error('More than half the stations failed; not deploying.');
    process.exit(1);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
