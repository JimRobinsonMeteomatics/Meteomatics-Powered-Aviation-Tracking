'use strict';

const { distanceNm, bearingDeg, interpolate } = require('./geo');

// Standard-level grid sampled for every waypoint (flight levels, hundreds of feet).
const LEVELS = [];
for (let fl = 50; fl <= 450; fl += 10) LEVELS.push(fl);

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/**
 * Great-circle route with a simple climb / cruise / descent altitude profile.
 * Times use a constant planning ground speed (TAS); wind effects are reported
 * separately so operators can compare levels on equal footing.
 */
function buildRoute({ origin, dest, etdMs, cruiseFl, tasKt }) {
  const total = distanceNm(origin, dest);
  const n = clamp(Math.round(total / 150) + 1, 12, 40);
  const climbNm = Math.min(150, total * 0.3);
  const descNm = Math.min(110, total * 0.25);
  const cruiseFt = cruiseFl * 100;

  const pts = [];
  for (let i = 0; i < n; i++) {
    const f = i / (n - 1);
    const p = interpolate(origin, dest, f);
    pts.push({ i, lat: p.lat, lon: p.lon, distNm: f * total });
  }
  pts.forEach((p, i) => {
    const next = pts[Math.min(i + 1, n - 1)];
    const prev = pts[Math.max(i - 1, 0)];
    p.trackDeg = i === n - 1 ? bearingDeg(prev, p) : bearingDeg(p, next);
    p.tMs = etdMs + (p.distNm / tasKt) * 3600 * 1000;
    const toGo = total - p.distNm;
    let alt = cruiseFt;
    if (p.distNm < climbNm) alt = 1500 + (cruiseFt - 1500) * (p.distNm / climbNm);
    if (toGo < descNm) alt = Math.min(alt, 1500 + (cruiseFt - 1500) * (toGo / descNm));
    p.altFt = Math.round(alt / 100) * 100;
    p.cruise = p.altFt >= cruiseFt - 500;
  });
  return { total, wps: pts };
}

module.exports = { buildRoute, LEVELS };
