'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

// minimal .env loader (no dependency)
try {
  for (const line of fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split('\n')) {
    const m = /^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !line.trim().startsWith('#') && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch { /* no .env */ }

const { AIRPORTS, byIcao, PRESETS } = require('./lib/airports');
const { buildRoute } = require('./lib/route');
const { fetchGrid, isLive } = require('./lib/meteomatics');
const { analyze } = require('./lib/analysis');
const { lookupFlight, applyCruise, LookupError } = require('./lib/tracker');

const PORT = Number(process.env.PORT) || 4173;
const PUBLIC = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

const cache = new Map(); // key -> { at, payload }
const TTL = 5 * 60 * 1000;

function send(res, code, body, type = 'application/json') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let s = '';
    req.on('data', (d) => { s += d; if (s.length > 1e5) reject(new Error('body too large')); });
    req.on('end', () => { try { resolve(JSON.parse(s || '{}')); } catch (e) { reject(e); } });
  });
}

async function analyzeFlight(f) {
  const origin = byIcao[f.origin];
  const dest = byIcao[f.dest];
  if (!origin || !dest || origin === dest) throw new Error('Unknown or identical airports');
  const cruiseFl = Math.round(Number(f.cruiseFl) / 10) * 10;
  if (!(cruiseFl >= 250 && cruiseFl <= 450)) throw new Error('Cruise FL must be 250-450');
  const tasKt = Math.min(560, Math.max(380, Number(f.tasKt) || 480));
  const etdMs = Date.parse(f.etd);
  if (!Number.isFinite(etdMs)) throw new Error('Bad ETD');

  // The weather grid does not depend on the cruise level, so cache it per route/time and
  // re-run only the (cheap) analysis when an operator compares other flight levels.
  const key = [f.origin, f.dest, etdMs, tasKt, isLive()].join('|');
  const route = buildRoute({ origin, dest, etdMs, cruiseFl, tasKt });
  let hit = cache.get(key);
  if (!hit || Date.now() - hit.at >= TTL || f.fresh) {
    hit = { at: Date.now(), raw: await fetchGrid(route) };
    cache.set(key, hit);
  }
  const raw = hit.raw;
  const result = analyze({ route, raw, tasKt, cruiseFl });
  const payload = {
    id: f.id || `${f.origin}-${f.dest}`,
    origin, dest, etdMs, cruiseFl, tasKt,
    totalNm: Math.round(route.total),
    meta: { mode: raw.mode, model: raw.model, unavailable: raw.unavailable, generated: new Date(hit.at).toISOString() },
    ...result,
  };
  return payload;
}

// Real flight: resolve the flight number, fetch weather along its flown + projected path.
const trackCache = new Map(); // normalised query -> { at, t, raw }
const TRACK_TTL = 90 * 1000;

async function trackFlight(query, cruiseOverride, fresh) {
  const key = String(query || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  let hit = trackCache.get(key);
  if (!hit || fresh || Date.now() - hit.at > TRACK_TTL) {
    const t0 = await lookupFlight(query);
    hit = { at: Date.now(), t0, raw: await fetchGrid(t0.route) };
    trackCache.set(key, hit);
  }
  const fl = cruiseOverride ? Math.round(Number(cruiseOverride) / 10) * 10 : hit.t0.cruiseFl;
  if (!(fl >= 250 && fl <= 450)) throw new Error('Cruise FL must be 250-450');
  const t = fl === hit.t0.cruiseFl ? hit.t0 : applyCruise(hit.t0, fl);
  const args = { route: t.route, raw: hit.raw, cruiseFl: t.cruiseFl, startIdx: t.startIdx };
  // ground speed already includes wind: back out the current head/tailwind to get a TAS for level comparisons
  let result = analyze({ ...args, tasKt: t.tasKt });
  const hwNow = result.path[t.startIdx].hw;
  const tasKt = Math.min(560, Math.max(380, Math.round(t.tasKt + (hwNow || 0))));
  result = analyze({ ...args, tasKt });
  return {
    id: t.id, origin: t.origin, dest: t.dest, etdMs: t.route.wps[0].tMs, cruiseFl: t.cruiseFl, tasKt,
    totalNm: Math.round(t.route.total), live: t.live,
    meta: { mode: hit.raw.mode, model: hit.raw.model, unavailable: hit.raw.unavailable, generated: new Date(hit.at).toISOString() },
    ...result,
  };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname === '/api/config') {
      const top = new Date(Math.ceil(Date.now() / 3.6e6) * 3.6e6);
      return send(res, 200, {
        mode: isLive() ? 'live' : 'demo',
        airports: AIRPORTS,
        presets: PRESETS.map((p) => ({ ...p, etd: new Date(top.getTime() + p.etdOffsetH * 3.6e6).toISOString() })),
      });
    }
    if (url.pathname === '/api/analyze' && req.method === 'POST') {
      return send(res, 200, await analyzeFlight(await readJson(req)));
    }
    if (url.pathname === '/api/track' && req.method === 'POST') {
      const { query, cruiseFl, fresh } = await readJson(req);
      return send(res, 200, await trackFlight(query, cruiseFl, fresh));
    }
    // static files
    const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const file = path.normalize(path.join(PUBLIC, rel));
    if (!file.startsWith(PUBLIC)) return send(res, 403, 'forbidden', 'text/plain');
    fs.readFile(file, (err, buf) => {
      if (err) return send(res, 404, 'not found', 'text/plain');
      send(res, 200, buf, TYPES[path.extname(file)] || 'application/octet-stream');
    });
  } catch (e) {
    console.error(e.message);
    if (e instanceof LookupError) return send(res, e.status, { error: e.message, ...e.extra });
    send(res, 502, { error: e.message });
  }
});

server.listen(PORT, () => {
  console.log(`Flight conditions console: http://localhost:${PORT}  [${isLive() ? 'LIVE Meteomatics' : 'SIMULATED data - set METEOMATICS_USER / METEOMATICS_PASS'}]`);
});
