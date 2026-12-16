#!/usr/bin/env node
// One-off helper: builds stations.seed.json from EPA's "RadNet CSV File Downloads" page
// (https://www.epa.gov/radnet/radnet-csv-file-downloads) and the US Census Gazetteer places file.
// Usage: node scripts/build-stations.js <downloads.html> <Gaz_place_national.txt> > stations.seed.json
// Stations the Gazetteer cannot place are taken from MANUAL below (coordinates checked by hand).
'use strict';
const fs = require('fs');

const [htmlPath, gazPath] = process.argv.slice(2);
const html = fs.readFileSync(htmlPath, 'utf8');
const gaz = fs.readFileSync(gazPath, 'utf8').split('\n').slice(1).map((l) => l.split('\t'));

const MANUAL = {
  'CA/SAN BERNARDINO COUNTY': { name: 'San Bernardino County', lat: 34.1083, lon: -117.2898 },
  'NY/NYC (EML)': { name: 'New York City (EML)', lat: 40.7128, lon: -74.006 },
  'NM/NAVAJO LAKE': { name: 'Navajo Lake', lat: 36.8086, lon: -107.6131 },
  'NJ/EDISON': { name: 'Edison', lat: 40.5187, lon: -74.4121 },
  'AR/FT SMITH': { place: 'Fort Smith' },
  'TX/FT. WORTH': { place: 'Fort Worth' },
  'MN/ST. PAUL': { place: 'St. Paul' },
  'MO/ST. LOUIS': { place: 'St. Louis' },
  'UT/ST. GEORGE': { place: 'St. George' },
  'GA/AUGUSTA': { name: 'Augusta', lat: 33.4735, lon: -82.0105 },
  'HI/HONOLULU': { name: 'Honolulu', lat: 21.3243, lon: -157.8476 },
  'KY/LEXINGTON': { name: 'Lexington', lat: 38.0406, lon: -84.5037 },
  'TN/NASHVILLE': { name: 'Nashville', lat: 36.1627, lon: -86.7816 },
  'ID/BOISE': { place: 'Boise City', name: 'Boise' },
  'IN/INDIANAPOLIS': { name: 'Indianapolis', lat: 39.7684, lon: -86.1581 },
  'CA/SAN FRANCISCO': { name: 'San Francisco', lat: 37.7749, lon: -122.4194 }, // Gazetteer centroid includes the Farallones
  'PR/SAN JUAN': { name: 'San Juan', lat: 18.4046, lon: -66.0637 },
};

const titleCase = (s) => s.toLowerCase().replace(/(^|[\s.(-])([a-z])/g, (m, a, b) => a + b.toUpperCase());
const slug = (s) => s.toLowerCase().replace(/\(.*?\)/g, (m) => m.replace(/[()]/g, '')).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const PLACE_SUFFIX = / (city and borough|city|town|village|CDP|borough|municipality|unified government \(balance\)|zona urbana)$/;

const paths = new Map();
for (const m of html.matchAll(/href="[^"]*cdx-radnet-rest\/api\/rest\/csv\/\d+\/fixed\/([^"/]+)\/([^"]+)"/gi)) {
  const st = decodeURIComponent(m[1]).trim().toUpperCase();
  const city = decodeURIComponent(m[2]).trim().toUpperCase();
  paths.set(`${st}/${city}`, { st, city });
}

function lookup(st, placeName) {
  const want = placeName.toLowerCase();
  const rows = gaz.filter((r) => r[0] === st && r[3] && r[3].trim().replace(PLACE_SUFFIX, '').toLowerCase() === want);
  if (!rows.length) return null;
  rows.sort((a, b) => Number(b[6]) - Number(a[6])); // largest land area first (city over CDP)
  return { lat: Number(rows[0][10]), lon: Number(rows[0][11]) };
}

const out = [];
const missing = [];
for (const [key, { st, city }] of [...paths].sort()) {
  const man = MANUAL[key] || {};
  const name = man.name || man.place || titleCase(city);
  let pos = man.lat != null ? { lat: man.lat, lon: man.lon } : lookup(st, man.place || titleCase(city));
  if (!pos) { missing.push(key); continue; }
  out.push({ id: `${st.toLowerCase()}-${slug(city)}`, name, state: st, lat: +pos.lat.toFixed(4), lon: +pos.lon.toFixed(4), epa_city: city });
}
if (missing.length) console.error('No coordinates for:', missing.join(', '));
console.error(`${out.length} stations`);
process.stdout.write(JSON.stringify(out, null, 1) + '\n');
