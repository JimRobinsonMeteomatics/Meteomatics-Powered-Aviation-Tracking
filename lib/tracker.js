'use strict';

const { distanceNm, bearingDeg, interpolate, destinationPoint } = require('./geo');

// Free, key-less public sources (community data; check their terms for commercial use):
//   adsbdb.com   - callsign -> origin / destination
//   adsb.lol     - live ADS-B position of the aircraft
//   OpenSky      - track flown so far (anonymous access, rate limited)
const HEADERS = { 'User-Agent': 'flight-conditions-console/0.1', Accept: 'application/json' };

// Fallback IATA -> ICAO airline designators if the route service does not recognise the code.
const IATA_TO_ICAO = {
  DL: 'DAL', AA: 'AAL', UA: 'UAL', WN: 'SWA', B6: 'JBU', AS: 'ASA', NK: 'NKS', F9: 'FFT', AC: 'ACA',
  BA: 'BAW', LH: 'DLH', AF: 'AFR', KL: 'KLM', VS: 'VIR', IB: 'IBE', LX: 'SWR', EK: 'UAE', QR: 'QTR',
  TK: 'THY', EI: 'EIN', SK: 'SAS', AY: 'FIN', OS: 'AUA', TP: 'TAP', QF: 'QFA', SQ: 'SIA', CX: 'CPA',
  JL: 'JAL', NH: 'ANA', AM: 'AMX', LA: 'LAN', AV: 'AVA', CM: 'CMP', FX: 'FDX', UPS: 'UPS',
};

class LookupError extends Error {
  constructor(message, extra = {}) { super(message); this.extra = extra; this.status = extra.status || 404; }
}

async function getJson(url, ms = 15000) {
  const r = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(ms) });
  if (!r.ok) { const e = new Error(`${new URL(url).host} HTTP ${r.status}`); e.status = r.status; throw e; }
  return r.json();
}

function normalise(q) {
  return String(q || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function toIcaoCallsign(q) {
  const m = /^([A-Z0-9]{2})(\d{1,4}[A-Z]?)$/.exec(q);
  return m && IATA_TO_ICAO[m[1]] ? IATA_TO_ICAO[m[1]] + m[2] : q;
}

const KT_PER_MS = 1.94384;
const lastHex = new Map(); // ICAO callsign -> icao24, remembered so a flight can still be found in a coverage gap

async function getText(url, ms = 10000) {
  const r = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`${new URL(url).host} HTTP ${r.status}`);
  return r.text();
}

async function adsbdbRoute(key) {
  try {
    const j = await getJson(`https://api.adsbdb.com/v0/callsign/${key}`, 10000);
    const fr = j.response && j.response.flightroute;
    if (fr && fr.origin && fr.destination) return { source: 'adsbdb', fr, origin: airport(fr.origin), dest: airport(fr.destination) };
  } catch { /* none */ }
  return null;
}

async function hexdbAirport(code) {
  for (const kind of /^[A-Z]{4}$/.test(code) ? ['icao'] : ['iata', 'icao']) {
    try {
      const j = JSON.parse(await getText(`https://hexdb.io/api/v1/airport/${kind}/${code}`));
      if (typeof j.latitude === 'number') return { icao: j.icao, iata: j.iata, name: j.airport, lat: j.latitude, lon: j.longitude };
    } catch { /* next */ }
  }
  return null;
}

async function hexdbRoute(key) {
  try {
    const t = (await getText(`https://hexdb.io/callsign-route?callsign=${key}`)).trim();
    const m = /^([A-Z0-9]{3,4})-([A-Z0-9]{3,4})$/.exec(t);
    if (!m) return null;
    const [origin, dest] = await Promise.all([hexdbAirport(m[1]), hexdbAirport(m[2])]);
    return origin && dest ? { source: 'hexdb', origin, dest } : null;
  } catch { return null; }
}

// Route data is community-sourced and the two services can disagree (e.g. DL90 on 2026-10-04: adsbdb said
// EDDL, hexdb said LSZH, FlightAware said ZRH). Report every candidate; the caller can override.
async function routeInfo(q) {
  const keys = [...new Set([q, toIcaoCallsign(q)])];
  const found = [];
  for (const key of keys) {
    const [a, h] = await Promise.all([adsbdbRoute(key), hexdbRoute(toIcaoCallsign(key))]);
    if (a) found.push(a);
    if (h) found.push(h);
    if (found.length) break;
  }
  if (!found.length) return null;
  const adsbdb = found.find((f) => f.source === 'adsbdb');
  const hexdb = found.find((f) => f.source === 'hexdb');
  const disputed = !!(adsbdb && hexdb && adsbdb.dest.icao !== hexdb.dest.icao);
  const chosen = hexdb || adsbdb; // hexdb preferred: it was right in the one disagreement checked against FlightAware
  const fr = adsbdb && adsbdb.fr;
  return {
    origin: chosen.origin, dest: chosen.dest, source: chosen.source, disputed,
    alternatives: found.map((f) => ({ source: f.source, origin: f.origin.icao, dest: f.dest.icao })),
    callsign_icao: fr ? fr.callsign_icao : toIcaoCallsign(q),
    callsign_iata: fr ? fr.callsign_iata : null,
    airline: fr && fr.airline ? fr.airline.name : null,
  };
}

const airport = (a) => ({ icao: a.icao_code, iata: a.iata_code, name: a.municipality ? `${a.municipality} (${a.name})` : a.name, lat: a.latitude, lon: a.longitude });

async function findAirport(code) {
  const c = normalise(code);
  return (await hexdbAirport(c)) || null;
}

function fromOpenSkyState(st) {
  const ground = st[8];
  return {
    hex: st[0], flight: (st[1] || '').trim(), lat: st[6], lon: st[5],
    alt_baro: ground ? 'ground' : Math.round(((st[7] ?? st[13] ?? 0) * 3.28084)),
    gs: st[9] != null ? st[9] * KT_PER_MS : null, track: st[10], r: null, t: null, src: 'opensky',
    ageSec: Math.round(Date.now() / 1000 - (st[3] || st[4] || 0)),
  };
}

/**
 * Find the aircraft. adsb.lol only sees aircraft near volunteer receivers, so oceanic flights drop out;
 * fall back to OpenSky, then to dead reckoning from the last track point if the aircraft was seen earlier.
 */
async function liveAircraft(icao) {
  try {
    const j = await getJson(`https://api.adsb.lol/v2/callsign/${icao}`, 12000);
    const list = (j.ac || []).filter((a) => typeof a.lat === 'number' && typeof a.lon === 'number');
    const ac = list.find((a) => typeof a.alt_baro === 'number') || list[0];
    if (ac) { lastHex.set(icao, ac.hex); return { ...ac, src: 'adsb.lol' }; }
  } catch { /* fall through */ }

  const known = lastHex.get(icao);
  if (known) {
    try {
      const j = await getJson(`https://opensky-network.org/api/states/all?icao24=${known}`, 15000);
      const st = (j.states || [])[0];
      if (st && st[6] != null) return fromOpenSkyState(st);
    } catch { /* fall through */ }
  }
  try {
    const j = await getJson('https://opensky-network.org/api/states/all', 30000);
    const st = (j.states || []).find((s) => (s[1] || '').trim() === icao && s[6] != null);
    if (st) { lastHex.set(icao, st[0]); return fromOpenSkyState(st); }
  } catch { /* fall through */ }
  return null;
}

// Last resort: aircraft seen earlier but not now (typically over the ocean). Project the last two track points forward.
async function deadReckon(icao, nowMs) {
  const hex = lastHex.get(icao);
  if (!hex) return null;
  const path = await pastTrack(hex);
  if (path.length < 2) return null;
  const [t1, la1, lo1, al1] = path[path.length - 2];
  const [t2, la2, lo2, al2] = path[path.length - 1];
  const ageMin = (nowMs / 1000 - t2) / 60;
  if (ageMin > 150 || t2 <= t1) return null;
  const speedKt = Math.min(620, (distanceNm({ lat: la1, lon: lo1 }, { lat: la2, lon: lo2 }) / (t2 - t1)) * 3600);
  const brg = bearingDeg({ lat: la1, lon: lo1 }, { lat: la2, lon: lo2 });
  const p = destinationPoint({ lat: la2, lon: lo2 }, brg, (speedKt * ageMin) / 60);
  return { hex, lat: p.lat, lon: p.lon, alt_baro: Math.round(((al2 ?? 10668) * 3.28084) / 100) * 100, gs: speedKt, track: brg, r: null, t: null, src: 'dead-reckoned', estimatedMin: Math.round(ageMin) };
}

async function pastTrack(hex) {
  try {
    const j = await getJson(`https://opensky-network.org/api/tracks/all?icao24=${hex}&time=0`, 20000);
    return (j.path || []).filter((p) => p[1] != null && p[2] != null);
  } catch { return []; }
}

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/**
 * Thin the observed track while keeping what matters for weather: level changes (step climbs and
 * descents, which a uniform thinning smears out) and position every ~140 nm. Cap at 36 points.
 */
function thinTrack(pts, cap = 36) {
  if (pts.length <= 3) return pts;
  const keep = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const last = keep[keep.length - 1];
    const altMove = Math.abs(pts[i].altFt - last.altFt) >= 1000;
    const far = distanceNm(last, pts[i]) >= 140;
    if (altMove || far) {
      // keep the end of the preceding level segment so a step shows as a step, not a ramp
      const prev = pts[i - 1];
      if (altMove && prev !== last && Math.abs(prev.altFt - last.altFt) < 400 && distanceNm(last, prev) > 20) keep.push(prev);
      keep.push(pts[i]);
    }
  }
  keep.push(pts[pts.length - 1]);
  if (keep.length <= cap) return keep;
  const step = (keep.length - 1) / (cap - 1);
  return Array.from({ length: cap }, (_, i) => keep[Math.round(i * step)]);
}

/**
 * Resolve a flight number to a trajectory: the track flown so far (OpenSky), the current position
 * (adsb.lol) and a great-circle projection to the destination at the current ground speed.
 */
async function lookupFlight(query) {
  const parts = String(query || '').trim().split(/[\s,>→-]+/).filter(Boolean);
  const q = normalise(parts[0]);
  if (q.length < 3) throw new LookupError('Enter a flight number such as DL90 or DAL90 (optionally followed by a destination, e.g. "DL90 ZRH").');

  const info = await routeInfo(q);
  const icao = (info && info.callsign_icao) || toIcaoCallsign(q);

  // optional destination override typed by the operator, e.g. "DL90 ZRH"
  let override = null;
  if (parts[1]) {
    override = await findAirport(parts[1]);
    if (!override) throw new LookupError(`Unknown airport code "${parts[1]}". Use an ICAO (LSZH) or IATA (ZRH) code.`);
  }

  const nowMs = Date.now();
  let ac;
  try { ac = await liveAircraft(icao); } catch (e) { throw new LookupError(`Live position service unavailable (${e.message}).`, { status: 502 }); }
  if (!ac) ac = await deadReckon(icao, nowMs);
  const origin = info && info.origin;
  const dest = override || (info && info.dest);
  if (!ac) {
    throw new LookupError(
      info
        ? `${info.callsign_iata || q} (${origin.icao} → ${dest.icao}) has no position in the free feeds right now. It may be on the ground, or over an ocean beyond receiver coverage. If it has not departed, use "Plan a flight".`
        : `No position or known route for "${query}". Airline codes are two letters (DL90) or three (DAL90).`,
      info ? { notLive: { origin: origin.icao, dest: dest.icao } } : {});
  }
  if (!dest) throw new LookupError(`${icao} was found but no destination is on record for it. Add one, e.g. "${q} ZRH".`);

  const curAltFt = typeof ac.alt_baro === 'number' ? ac.alt_baro : 0;
  if (curAltFt < 3000) throw new LookupError(`${icao} is on or near the ground (${ac.alt_baro}). Try again once it is airborne.`);
  const gs = clamp(ac.gs || 450, 150, 620);

  // ---- past track, thinned to ~16 points
  const raw = await pastTrack(ac.hex);
  let past = raw.map((p) => ({ tMs: p[0] * 1000, lat: p[1], lon: p[2], altFt: Math.max(1500, Math.round(((p[3] ?? 0) * 3.28084) / 100) * 100) }));
  past = past.filter((p) => p.tMs < nowMs - 60 * 1000);
  past = thinTrack(past);

  // ---- current point, then projection to destination
  const here = { tMs: nowMs, lat: ac.lat, lon: ac.lon, altFt: Math.round(curAltFt / 100) * 100 };
  const remaining = distanceNm(here, dest);
  const cruiseFl = curAltFt >= 30000 ? clamp(Math.round(curAltFt / 1000) * 10, 250, 450) : 370;
  const cruiseFt = cruiseFl * 100;
  // cruise at the current ground speed, then a slower terminal/descent segment (avg ~300 kt) over the last ~110 nm
  const termNm = Math.min(110, remaining * 0.5);
  const etaHours = (d) => {
    const cruiseNm = remaining - termNm;
    return d <= cruiseNm ? d / gs : cruiseNm / gs + (d - cruiseNm) / Math.min(gs, 300);
  };
  const nF = clamp(Math.round(remaining / 150), 2, 24);
  const ahead = [];
  for (let k = 1; k <= nF; k++) {
    const p = interpolate(here, dest, k / nF);
    ahead.push({ tMs: nowMs + etaHours((k / nF) * remaining) * 3.6e6, lat: p.lat, lon: p.lon, altFt: cruiseFt });
  }

  const pts = [...past, here, ...ahead];
  const nowIdx = past.length;
  let cum = 0;
  pts.forEach((p, i) => {
    if (i) cum += distanceNm(pts[i - 1], p);
    p.i = i; p.distNm = cum;
  });
  pts.forEach((p, i) => {
    p.trackDeg = i < pts.length - 1 ? bearingDeg(p, pts[i + 1]) : bearingDeg(pts[i - 1], p);
    p.observed = i <= nowIdx;
  });

  return applyCruise({
    route: { total: cum, wps: pts },
    cruiseFl, tasKt: clamp(Math.round(gs), 380, 560), startIdx: nowIdx,
    origin: origin || { icao: 'N/A', name: 'Unknown origin', lat: pts[0].lat, lon: pts[0].lon },
    dest,
    id: (info && info.callsign_iata) || q,
    live: {
      callsign: icao, hex: ac.hex, reg: ac.r || null, type: ac.t || null,
      airline: info && info.airline ? info.airline.name : null,
      positionSource: ac.src, estimatedMin: ac.estimatedMin || null,
      routeSource: override ? 'operator' : info ? info.source : null,
      routeDisputed: !override && !!(info && info.disputed),
      routeAlternatives: info ? info.alternatives : [],
      gsKt: Math.round(gs), altFt: here.altFt, headingDeg: Math.round(ac.track ?? 0),
      climbing: curAltFt < 30000, trackPoints: past.length, nowIdx,
      remainingNm: Math.round(remaining), flownNm: Math.round(pts[nowIdx].distNm),
      sources: [override ? 'destination entered by operator' : `route: ${info ? info.source : 'n/a'}`, `position: ${ac.src}`, raw.length ? 'OpenSky (track)' : 'OpenSky track unavailable - flown path not shown'],
    },
  }, cruiseFl);
}

/**
 * Re-project the route ahead at another flight level: the aircraft is assumed to be at `fl` from its
 * current position until a simple descent over the last ~110 nm. The flown part is never changed.
 */
function applyCruise(t, fl) {
  const cruiseFt = fl * 100;
  const wps = t.route.wps.map((p) => ({ ...p }));
  const descNm = Math.min(110, t.live.remainingNm * 0.5);
  wps.forEach((p, i) => {
    if (i > t.startIdx) {
      const toGo = t.route.total - p.distNm;
      const alt = toGo < descNm ? 1500 + (cruiseFt - 1500) * (toGo / descNm) : cruiseFt;
      p.altFt = Math.round(alt / 100) * 100;
    }
    p.cruise = p.altFt >= cruiseFt - 500;
  });
  return { ...t, route: { ...t.route, wps }, cruiseFl: fl };
}

module.exports = { lookupFlight, applyCruise, LookupError };
