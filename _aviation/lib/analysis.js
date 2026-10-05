'use strict';

const { LEVELS } = require('./route');
const { rad } = require('./geo');

// Severity: 0 none, 1 light, 2 moderate, 3 severe. Thresholds are planning aids, not
// certified products - tune them to your airline's operating procedures.
const THRESHOLDS = {
  shearKtPer1000ft: [4, 6, 9],
  edr: [0.1, 0.3, 0.5],
  icing: [0.25, 0.5, 0.75],
  capeJkg: [500, 1500, 2500],
  tstormPct: [25, 50, 75],
};

const sevOf = (v, [a, b, c]) => (v == null ? 0 : v >= c ? 3 : v >= b ? 2 : v >= a ? 1 : 0);
const r1 = (x) => (x == null ? null : Math.round(x * 10) / 10);
const r2 = (x) => (x == null ? null : Math.round(x * 100) / 100);
const lerp = (a, b, f) => (a == null || b == null ? (a ?? b) : a + (b - a) * f);

const isaTempC = (altFt) => (altFt < 36089 ? 15 - 0.0019812 * altFt : -56.5);

// Relative humidity w.r.t. water -> w.r.t. ice (Magnus), the quantity that governs contrails.
function rhIce(rh, t) {
  if (rh == null || t == null) return null;
  const ew = Math.exp((17.62 * t) / (243.12 + t));
  const ei = Math.exp((22.46 * t) / (272.62 + t));
  return rh * (ew / ei);
}

function analyze({ route, raw, tasKt, cruiseFl, startIdx = 0 }) {
  const nW = route.wps.length;
  const nL = LEVELS.length;

  // normalise icing scale (0-1 assumed; fall back to percent if values exceed 1.5)
  let icMax = 0;
  raw.cells.forEach((wc) => wc.forEach((c) => { if (c.ic != null) icMax = Math.max(icMax, c.ic); }));
  const icScale = icMax > 1.5 ? 100 : 1;

  const col = raw.col.map((c) => {
    const tropoFt = c.tropoM == null ? null : c.tropoM * 3.2808;
    const convSev = Math.max(sevOf(c.cape, THRESHOLDS.capeJkg), sevOf(c.tstorm, THRESHOLDS.tstormPct));
    return { tropoFt, cape: c.cape, tstorm: c.tstorm, convSev };
  });

  // per-cell derived values, indexed [level][waypoint]
  const G = {};
  const fields = ['t', 'ws', 'wd', 'hw', 'isa', 'shear', 'ic', 'rhi', 'contrail', 'edr', 'sevCat', 'sevIce', 'sevConv', 'sev'];
  fields.forEach((f) => { G[f] = Array.from({ length: nL }, () => new Array(nW).fill(null)); });

  const comp = (c) => {
    if (c.ws == null || c.wd == null) return null;
    return { u: -c.ws * Math.sin(rad(c.wd)), v: -c.ws * Math.cos(rad(c.wd)) };
  };

  for (let w = 0; w < nW; w++) {
    const track = route.wps[w].trackDeg;
    for (let l = 0; l < nL; l++) {
      const c = raw.cells[w][l];
      const altFt = LEVELS[l] * 100;
      const hw = c.ws == null || c.wd == null ? null : c.ws * Math.cos(rad(c.wd - track));
      const lo = comp(raw.cells[w][Math.max(0, l - 1)]);
      const hi = comp(raw.cells[w][Math.min(nL - 1, l + 1)]);
      const span = (LEVELS[Math.min(nL - 1, l + 1)] - LEVELS[Math.max(0, l - 1)]) / 10; // thousands of ft
      const shear = lo && hi ? Math.hypot(hi.u - lo.u, hi.v - lo.v) / span : null;
      const ic = c.ic == null ? null : Math.min(1, c.ic / icScale);
      const rhi = rhIce(c.rh, c.t);
      const contrail = c.t == null || rhi == null ? null : c.t <= -40 ? Math.min(1, Math.max(0, (rhi - 80) / 40)) : 0;
      const sevCat = Math.max(sevOf(shear, THRESHOLDS.shearKtPer1000ft), sevOf(c.edr, THRESHOLDS.edr));
      const sevIce = sevOf(ic, THRESHOLDS.icing);
      const tf = col[w].tropoFt;
      const sevConv = tf != null && altFt >= 10000 && altFt <= tf + 2000 ? col[w].convSev : 0;
      const vals = {
        t: r1(c.t), ws: r1(c.ws), wd: r1(c.wd), hw: r1(hw),
        isa: c.t == null ? null : r1(c.t - isaTempC(altFt)),
        shear: r1(shear), ic: r2(ic), rhi: r1(rhi), contrail: r2(contrail), edr: r2(c.edr),
        sevCat, sevIce, sevConv, sev: Math.max(sevCat, sevIce, sevConv),
      };
      fields.forEach((f) => { G[f][l][w] = vals[f]; });
    }
  }

  // values at the aircraft's own altitude, interpolated between the bracketing levels
  const path = route.wps.map((p, w) => {
    const x = Math.min(nL - 1, Math.max(0, (p.altFt / 100 - LEVELS[0]) / 10));
    const l0 = Math.floor(x);
    const l1 = Math.min(nL - 1, l0 + 1);
    const f = x - l0;
    const near = f < 0.5 ? l0 : l1;
    const o = { i: w, altFt: p.altFt, fl: Math.round(p.altFt / 100), tMs: p.tMs, lat: p.lat, lon: p.lon, distNm: p.distNm, cruise: p.cruise };
    ['t', 'ws', 'wd', 'hw', 'isa', 'shear', 'ic', 'rhi', 'contrail', 'edr'].forEach((k) => { o[k] = r2(lerp(G[k][l0][w], G[k][l1][w], f)); });
    ['sevCat', 'sevIce', 'sevConv', 'sev'].forEach((k) => { o[k] = G[k][near][w]; });
    return o;
  });

  // flight-level comparison over the cruise portion of the route
  const cand = new Set([cruiseFl]);
  for (let fl = 300; fl <= 420; fl += 20) cand.add(fl);
  const flLevels = [...cand].filter((fl) => LEVELS.includes(fl)).sort((a, b) => a - b);
  // only the part of the route still ahead of the aircraft (all of it for planned flights)
  const cruiseIdx = route.wps.map((p, i) => (p.cruise && i >= startIdx ? i : -1)).filter((i) => i >= 0);
  const idxs = cruiseIdx.length ? cruiseIdx : route.wps.map((_, i) => i).filter((i) => i >= startIdx);

  const timeMin = (l) => {
    let t = 0;
    for (let w = startIdx; w < nW - 1; w++) {
      const hwA = G.hw[l][w], hwB = G.hw[l][w + 1];
      const hw = hwA == null || hwB == null ? 0 : (hwA + hwB) / 2;
      t += ((route.wps[w + 1].distNm - route.wps[w].distNm) / Math.max(150, tasKt - hw)) * 60;
    }
    return t;
  };
  const baseL = LEVELS.indexOf(cruiseFl);
  const baseTime = timeMin(baseL);
  const flTable = flLevels.map((fl) => {
    const l = LEVELS.indexOf(fl);
    const get = (k) => idxs.map((w) => G[k][l][w]).filter((v) => v != null);
    const avg = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : null);
    const max = (a) => (a.length ? Math.max(...a) : null);
    const frac = (a, pred) => (a.length ? a.filter(pred).length / a.length : null);
    return {
      fl, current: fl === cruiseFl,
      avgHw: r1(avg(get('hw'))), avgIsa: r1(avg(get('isa'))), avgWs: r1(avg(get('ws'))),
      maxShear: r1(max(get('shear'))), pctCatMod: r2(frac(get('sevCat'), (s) => s >= 2)),
      maxIce: r2(max(get('ic'))), pctContrail: r2(frac(get('contrail'), (v) => v >= 0.5)),
      worstCat: max(get('sevCat')) ?? 0, worstIce: max(get('sevIce')) ?? 0, worstConv: max(get('sevConv')) ?? 0,
      worst: max(get('sev')) ?? 0,
      timeMin: Math.round(timeMin(l)), deltaMin: Math.round(timeMin(l) - baseTime),
    };
  });

  // alerts: contiguous runs of moderate-or-worse hazard at the aircraft's altitude
  const kinds = [
    ['cat', 'sevCat', 'Clear-air turbulence (shear)'],
    ['ice', 'sevIce', 'Icing'],
    ['conv', 'sevConv', 'Convective activity'],
  ];
  const alerts = [];
  for (const [kind, key, label] of kinds) {
    let w = 0;
    const flown = (i) => i < startIdx;
    while (w < nW) {
      if (path[w][key] >= 2) {
        let e = w;
        while (e + 1 < nW && path[e + 1][key] >= 2 && flown(e + 1) === flown(w)) e++;
        const peak = Math.max(...path.slice(w, e + 1).map((p) => p[key]));
        const mid = path[Math.round((w + e) / 2)];
        const past = flown(e);
        const alt = past ? null : bestAlternative(key, w, e, cruiseFl);
        alerts.push({
          kind, label, sev: peak, fromWp: w, toWp: e, past,
          tFrom: path[w].tMs, tTo: path[e].tMs, lat: mid.lat, lon: mid.lon,
          fl: Math.round(mid.altFt / 100),
          distFrom: Math.round(path[w].distNm), distTo: Math.round(path[e].distNm),
          alt,
        });
        w = e + 1;
      } else w++;
    }
  }
  alerts.sort((a, b) => b.sev - a.sev || a.fromWp - b.fromWp);

  function bestAlternative(key, w0, w1, curFl) {
    let best = null;
    for (const fl of flLevels) {
      if (fl === curFl) continue;
      const l = LEVELS.indexOf(fl);
      const sevs = [];
      for (let w = w0; w <= w1; w++) sevs.push(G[key][l][w]);
      const worst = Math.max(...sevs);
      const hw = G.hw[l].slice(w0, w1 + 1).reduce((s, v) => s + (v || 0), 0) / (w1 - w0 + 1);
      const cand = { fl, worst, hw: r1(hw), deltaMin: flTable.find((r) => r.fl === fl).deltaMin };
      if (!best || cand.worst < best.worst || (cand.worst === best.worst && cand.deltaMin < best.deltaMin)) best = cand;
    }
    return best;
  }

  const cruisePath = idxs.map((i) => path[i]);
  const num = (a) => a.filter((v) => v != null);
  const ahead = path.slice(startIdx);
  const summary = {
    cat: Math.max(0, ...ahead.map((p) => p.sevCat)),
    ice: Math.max(0, ...ahead.map((p) => p.sevIce)),
    conv: Math.max(0, ...ahead.map((p) => p.sevConv)),
    jetKt: Math.max(0, ...num(cruisePath.map((p) => p.ws))),
    avgHw: r1(num(cruisePath.map((p) => p.hw)).reduce((s, v, _, a) => s + v / a.length, 0)),
    pctContrail: r2(cruisePath.filter((p) => (p.contrail ?? 0) >= 0.5).length / Math.max(1, cruisePath.length)),
    maxShear: r1(Math.max(0, ...num(cruisePath.map((p) => p.shear)))),
    worst: Math.max(0, ...ahead.map((p) => p.sev)),
    alertCount: alerts.filter((a) => !a.past).length,
  };

  return {
    levels: LEVELS,
    grid: G,
    col: col.map((c) => ({ tropoFt: c.tropoFt == null ? null : Math.round(c.tropoFt), cape: r1(c.cape), tstorm: r1(c.tstorm), convSev: c.convSev })),
    path, flTable, alerts, summary, startIdx,
    thresholds: THRESHOLDS,
    nativeTurbulence: raw.cells.some((wc) => wc.some((c) => c.edr != null)),
  };
}

module.exports = { analyze, THRESHOLDS };
