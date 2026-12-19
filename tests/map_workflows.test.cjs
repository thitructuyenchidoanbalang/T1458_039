/* Digital map checks: public tile attribution and server-side map publication policy. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const server = fs.readFileSync(path.join(root, 'reference/legacy-node/server.js'), 'utf8');
const gas = fs.readFileSync(path.join(root, 'google/V1458_BUSINESS.gs'), 'utf8');
const db = fs.readFileSync(path.join(root, 'google/V1458_DATABASE.gs'), 'utf8');

const mapBlockStart = html.indexOf("<script id=\"v1423-map\">");
const mapBlockEnd = html.indexOf('</script>', mapBlockStart);
assert.ok(mapBlockStart >= 0 && mapBlockEnd > mapBlockStart, 'map module must exist');
const map = html.slice(mapBlockStart, mapBlockEnd);
assert.match(map, /attributionControl:\s*true/, 'Leaflet attribution must be visible');
assert.match(map, /https:\/\/tile\.openstreetmap\.org\/\{z\}\/\{x\}\/\{y\}\.png/, 'use the exact OSMF raster tile endpoint');
assert.match(map, /OpenStreetMap contributors/, 'OSM data attribution must be visible');
assert.match(map, /Sources: Esri, DigitalGlobe, GeoEye, i-cubed, USDA FSA, USGS, AEX, Getmapping, Aerogrid, IGN, IGP, swisstopo, and the GIS User Community\./, 'Esri imagery attribution must match the current official citation');
assert.doesNotMatch(map, /\{s\}\.tile\.openstreetmap\.org/, 'do not use OSM subdomain rotation');
assert.match(map, /navigator\.geolocation\.getCurrentPosition/, 'map editor retains device geolocation');
assert.match(map, /function parseLink\(raw\)/, 'map editor retains Google Maps coordinate parsing');
assert.match(map, /function embedded\(\)/, 'Google Maps embedded layer remains available');
assert.match(map, /Không tải được thư viện bản đồ Leaflet[\s\S]{0,140}Danh sách địa điểm bên cạnh vẫn dùng được/, 'the location list remains usable when the basemap provider is unavailable');
assert.match(db, /[\"']mapPoints[\"']/, 'mapPoints is part of the encrypted Sheets collection schema');
assert.match(gas, /const PUBLIC_READ = \[([^\]]*mapPoints[^\]]*)\]/, 'published map points are included in member-readable snapshot collections');

for (const [label, source] of [['Node reference backend', server], ['Google Apps Script backend', gas]]) {
  assert.match(source, /c === 'mapPoints' && ctx\.role !== 'Bí thư' && cur[\s\S]{0,180}\['Đã công khai', 'Đã xác minh'\][\s\S]{0,120}map_published_secretary_only/, `${label}: protected map deletion must run before colDel`);
  assert.match(source, /c === 'mapPoints' && !BCH\[ctx\.role\][\s\S]{0,250}createdBy[\s\S]{0,200}return o;/, `${label}: redact internal map authorship from ordinary members`);
  assert.match(source, /map_publish_secretary_only/, `${label}: only Secretary may publish map points`);
}
console.log('PASS: Leaflet attribution is visible for OSM and Esri layers');
console.log('PASS: OpenStreetMap tile URL follows the official tile endpoint');
console.log('PASS: Google Maps embedded view and location entry remain available');
console.log('PASS: encrypted Sheets schema and public snapshot include mapPoints; fallback list survives tile errors');
console.log('PASS: server and Apps Script enforce published-map deletion and privacy rules');
