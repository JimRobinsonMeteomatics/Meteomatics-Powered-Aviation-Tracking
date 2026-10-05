'use strict';

const { LEVELS } = require('./route');
const demo = require('./demo');

const BASE = process.env.METEOMATICS_BASE || 'https://wx.meteomatics.com';

// Optional native turbulence parameter (name depends on your Meteomatics contract),
// e.g. MM_TURB_PARAM="turbulence_edr_*ft:edr". When unset, CAT is derived from wind shear.
const TURB = process.env.MM_TURB_PARAM || '';

function credentials() {
  const user = process.env.METEOMATICS_USER;
  const pass = process.env.METEOMATICS_PASS;
  return user && pass ? { user, pass } : null;
}

const isLive = () => !!credentials();

const LEVEL_PARAMS = [
  ['t', 't_*ft:C'],
  ['ws', 'wind_speed_*ft:kn'],
  ['wd', 'wind_dir_*ft:d'],
  ['rh', 'relative_humidity_*ft:p'],
  ['ic', 'icing_potential_*ft:idx'],
];
if (TURB) LEVEL_PARAMS.push(['edr', TURB]);
const COLUMN_PARAMS = [
  ['tropoM', 'tropopause_height:m'],
  ['cape', 'cape:Jkg'],
  ['tstorm', 'prob_tstorm_1h:p'],
];

const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');

async function post(params, body, creds) {
  const url = `${BASE}/trajectory-4d/${params.join(',')}/csv?reference_topo=amsl&model=${process.env.MM_MODEL || 'mix'}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { Authorization: 'Basic ' + Buffer.from(`${creds.user}:${creds.pass}`).toString('base64') },
    body,
  });
  const text = await res.text();
  if (!res.ok) {
    const err = new Error(`Meteomatics HTTP ${res.status}: ${text.slice(0, 300)}`);
    err.body = text;
    throw err;
  }
  return text;
}

/**
 * One trajectory-4d request for the full waypoint x flight-level grid.
 * Parameters the account / model does not offer are dropped and reported.
 */
async function fetchGrid(route) {
  const creds = credentials();
  if (!creds) return fetchDemo(route);

  const lines = ['date;lat;lon;altitude'];
  for (const w of route.wps) for (const fl of LEVELS) lines.push(`${iso(w.tMs)};${w.lat.toFixed(4)};${w.lon.toFixed(4)};${fl * 100}`);
  const body = lines.join('\n') + '\n';

  let level = LEVEL_PARAMS.slice();
  let column = COLUMN_PARAMS.slice();
  const unavailable = [];
  let csv;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      csv = await post([...level, ...column].map((p) => p[1]), body, creds);
      break;
    } catch (e) {
      const m = /Parameter (\S+) not available/.exec(e.body || '');
      if (!m) throw e;
      unavailable.push(m[1]);
      level = level.filter((p) => p[1] !== m[1]);
      column = column.filter((p) => p[1] !== m[1]);
    }
  }
  if (!csv) throw new Error('Meteomatics request failed after dropping unavailable parameters');

  const rows = csv.trim().split('\n').map((l) => l.split(';'));
  const head = rows.shift();
  const idx = (name) => head.indexOf(name);
  const val = (r, name) => {
    const i = idx(name);
    if (i < 0) return null;
    const v = parseFloat(r[i]);
    return Number.isFinite(v) && v !== -999 ? v : null;
  };
  const cells = [];
  const col = [];
  let k = 0;
  for (let w = 0; w < route.wps.length; w++) {
    const wc = [];
    for (let l = 0; l < LEVELS.length; l++, k++) {
      const r = rows[k];
      const c = {};
      for (const [key, name] of LEVEL_PARAMS) c[key] = val(r, name);
      wc.push(c);
      if (l === 0) col.push(Object.fromEntries(COLUMN_PARAMS.map(([key, name]) => [key, val(r, name)])));
    }
    cells.push(wc);
  }
  return { mode: 'live', cells, col, unavailable, model: process.env.MM_MODEL || 'mix' };
}

function fetchDemo(route) {
  const cells = route.wps.map((w) => LEVELS.map((fl) => {
    const s = demo.sample(w.lat, w.lon, w.tMs, fl * 100);
    const { col, ...c } = s;
    return c;
  }));
  const col = route.wps.map((w) => demo.column(w.lat, w.lon, w.tMs));
  return { mode: 'demo', cells, col, unavailable: [], model: 'simulated' };
}

module.exports = { fetchGrid, isLive };
