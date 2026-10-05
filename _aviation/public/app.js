'use strict';

const $ = (s) => document.querySelector(s);
const SEV_NAME = ['None', 'Light', 'Moderate', 'Severe'];
const SEV_COL = ['#102331', '#d9c93f', '#f08a3c', '#e0364f'];
const FL_MIN = 50, FL_MAX = 450;

const state = { cfg: null, flights: [], sel: null, tab: 'sev', hover: null, wp: 0 };

/* ---------- formatting ---------- */
const pad = (n) => String(n).padStart(2, '0');
const hhmm = (ms) => { const d = new Date(ms); return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}Z`; };
const dayhhmm = (ms) => { const d = new Date(ms); return `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)} ${hhmm(ms)}`; };
const fmt = (v, d = 0) => (v == null ? '–' : Number(v).toFixed(d));
const fl3 = (fl) => 'FL' + String(Math.round(fl)).padStart(3, '0');
const pos = (lat, lon) => `${Math.abs(lat).toFixed(1)}${lat >= 0 ? 'N' : 'S'} ${Math.abs(lon).toFixed(1)}${lon >= 0 ? 'E' : 'W'}`;
const dur = (min) => `${Math.floor(min / 60)}h${pad(Math.round(min % 60))}`;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/* ---------- colour ramps ---------- */
function ramp(stops) {
  const rgb = stops.map(([v, h]) => [v, parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]);
  return (x) => {
    if (x <= rgb[0][0]) return rgb[0].slice(1);
    for (let i = 1; i < rgb.length; i++) {
      if (x <= rgb[i][0]) {
        const a = rgb[i - 1], b = rgb[i], f = (x - a[0]) / (b[0] - a[0] || 1);
        return [a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f, a[3] + (b[3] - a[3]) * f];
      }
    }
    return rgb[rgb.length - 1].slice(1);
  };
}
const css = (c) => `rgb(${c[0] | 0},${c[1] | 0},${c[2] | 0})`;

const TABS = [
  { key: 'sev', label: 'Hazard summary', field: 'sev', unit: '', lo: 0, hi: 3, discrete: true },
  { key: 'cat', label: 'Turbulence (shear)', field: 'shear', unit: 'kt / 1000 ft', lo: 0, hi: 12,
    color: ramp([[0, '#102331'], [3.9, '#1d6a73'], [4, '#d9c93f'], [5.9, '#e8b83a'], [6, '#f08a3c'], [8.9, '#f0703a'], [9, '#e0364f'], [12, '#a8164a']]) },
  { key: 'ice', label: 'Icing', field: 'ic', unit: 'potential', lo: 0, hi: 1,
    color: ramp([[0, '#102331'], [0.24, '#1d4f78'], [0.25, '#6fb5e8'], [0.49, '#8fc9f2'], [0.5, '#c28ae8'], [0.74, '#b45fe0'], [0.75, '#ff4fa8'], [1, '#ff2e7e']]) },
  { key: 'wind', label: 'Wind speed', field: 'ws', unit: 'kt', lo: 0, hi: 160,
    color: ramp([[0, '#0e2a3f'], [40, '#145a78'], [70, '#1f9e9a'], [100, '#e0c34a'], [130, '#f08a3c'], [160, '#e0453a']]) },
  { key: 'hw', label: 'Head / tailwind', field: 'hw', unit: 'kt  (blue = tailwind)', lo: -120, hi: 120,
    color: ramp([[-120, '#3b82f6'], [-50, '#1f6f9e'], [0, '#1a2b38'], [50, '#a86a2e'], [120, '#f59e42']]) },
  { key: 'isa', label: 'Temp vs ISA', field: 'isa', unit: '°C', lo: -15, hi: 15,
    color: ramp([[-15, '#4a7fe0'], [0, '#1a2b38'], [15, '#e0644a']]) },
  { key: 'contrail', label: 'Contrail potential', field: 'contrail', unit: '0-1 (T ≤ -40 °C, RH ice)', lo: 0, hi: 1,
    color: ramp([[0, '#102331'], [0.5, '#6a8fb0'], [1, '#f1f5f9']]) },
];

/* ---------- API ---------- */
async function analyse(spec) {
  const r = await fetch('/api/analyze', { method: 'POST', body: JSON.stringify(spec) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}

async function trackApi(query, cruiseFl, fresh) {
  const r = await fetch('/api/track', { method: 'POST', body: JSON.stringify({ query, cruiseFl, fresh }) });
  const j = await r.json();
  if (!r.ok) { const e = new Error(j.error || r.statusText); e.info = j; throw e; }
  return j;
}

/* ---------- boot ---------- */
async function boot() {
  state.cfg = await (await fetch('/api/config')).json();
  const demo = state.cfg.mode === 'demo';
  const b = $('#modeBadge');
  b.textContent = demo ? 'SIMULATED DATA' : 'LIVE · Meteomatics';
  b.className = 'badge ' + (demo ? 'demo' : 'live');
  $('#demoBanner').hidden = !demo;
  setInterval(() => { $('#clock').textContent = new Date().toISOString().slice(0, 19).replace('T', ' ') + ' UTC'; }, 1000);

  initMap();
  buildTabs();
  setupDialog();
  setupTrack();
  state.flights = state.cfg.presets.map((p) => ({ spec: p, data: null, error: null }));
  renderBoard();
  await Promise.all(state.flights.map(async (f) => {
    try { f.data = await analyse(f.spec); } catch (e) { f.error = e.message; }
    renderBoard();
    if (!state.sel && f.data) select(f);
  }));
}

/* ---------- board ---------- */
function renderBoard() {
  const list = $('#flightList');
  list.innerHTML = '';
  state.flights.forEach((f) => {
    const b = document.createElement('button');
    b.className = 'fl' + (f.data ? ' s' + f.data.summary.worst : '');
    b.setAttribute('aria-current', f === state.sel ? 'true' : 'false');
    const s = f.spec;
    if (!f.data) {
      b.innerHTML = `<div class="r1"><span>${esc(f.track || s.id)}</span></div><div class="r2">${s.origin || ''} ${s.dest ? '→ ' + s.dest : ''}</div><div class="loading">${f.error ? 'Error: ' + esc(f.error) : 'Loading trajectory…'}</div>`;
    } else {
      const d = f.data, su = d.summary;
      const pip = (lbl, sev) => `<span class="pip s${sev}" title="${lbl}: ${SEV_NAME[sev]}">${lbl}${sev ? ' ' + SEV_NAME[sev][0] : ''}</span>`;
      const tag = d.live ? '<span class="tag live">LIVE</span>' : '<span class="tag plan">PLAN</span>';
      b.innerHTML = `<div class="r1"><span>${tag}${esc(d.id)}</span><span>${fl3(d.cruiseFl)}</span></div>
        <div class="r2">${d.origin.icao} → ${d.dest.icao} · ${d.live ? 'airborne, ' + Math.round(d.live.remainingNm) + ' nm to go' : 'ETD ' + hhmm(d.etdMs)}</div>
        <div class="pips">${pip('CAT', su.cat)}${pip('ICE', su.ice)}${pip('CNV', su.conv)}<span class="pip" title="Max wind at cruise">JET ${fmt(su.jetKt)}kt</span></div>`;
    }
    b.onclick = () => f.data && select(f);
    list.appendChild(b);
  });
}

function select(f) {
  state.sel = f;
  state.hover = null;
  const d = f.data;
  state.wp = d.live ? d.live.nowIdx : Math.max(0, d.path.findIndex((p) => p.cruise));
  renderBoard();
  renderHead();
  renderMap();
  renderAlerts();
  renderFlTable();
  renderReadout();
  renderLegend();
  drawBase();
  drawOverlay();
  $('#method').textContent = `Source: ${d.meta.mode === 'live' ? 'Meteomatics trajectory-4d (' + d.meta.model + ')' : 'simulated atmosphere (not weather data)'}; fetched ${hhmm(Date.parse(d.meta.generated))}. `
    + `Turbulence is ${d.nativeTurbulence ? 'native EDR plus' : ''} derived from vertical wind shear (light ≥4, moderate ≥6, severe ≥9 kt/1000 ft). Icing uses icing_potential (light ≥0.25, moderate ≥0.5, severe ≥0.75). `
    + `Convective severity uses CAPE and thunderstorm probability for levels up to the tropopause. Decision-support only; follow your dispatch procedures and official SIGMET/SIGWX products.`
    + (d.live ? ` Live flight: ${d.live.sources.join('; ')}. The route ahead is a great-circle projection to the destination at the current ground speed and level, not the filed plan; origin/destination come from community route data and can be out of date.` : '')
    + (d.meta.unavailable.length ? ` Not available on this account/model: ${d.meta.unavailable.join(', ')}.` : '');
}

/* ---------- header ---------- */
function liveWarnings(d) {
  const l = d.live;
  if (!l) return '';
  const out = [];
  if (l.routeDisputed) {
    const dests = [...new Set(l.routeAlternatives.map((a) => a.dest))];
    out.push(`<div class="warn"><strong>Destination disputed.</strong> ${l.routeAlternatives.map((a) => `${esc(a.source)}: ${esc(a.dest)}`).join(' · ')}. Showing ${esc(d.dest.icao)}; verify against the flight plan. ${dests.map((c) => `<button class="refresh" data-dest="${esc(c)}"${c === d.dest.icao ? ' disabled' : ''}>Use ${esc(c)}</button>`).join('')}</div>`);
  } else if (l.routeSource === 'operator') {
    out.push(`<div class="warn info">Destination ${esc(d.dest.icao)} entered by operator (route services say: ${l.routeAlternatives.map((a) => `${esc(a.source)} ${esc(a.dest)}`).join(', ') || 'no data'}).</div>`);
  }
  if (l.estimatedMin) out.push(`<div class="warn"><strong>Estimated position.</strong> No feed has seen this aircraft for about ${l.estimatedMin} min (likely over an ocean beyond receiver coverage). Its position is dead-reckoned from the last two track points.</div>`);
  return out.join('');
}

async function setDestination(code) {
  const f = state.sel;
  if (!f || !f.track) return;
  const call = f.track.split(/\s+/)[0];
  setTrackMsg(`Re-tracking ${call} to ${code}…`);
  try {
    f.data = await trackApi(`${call} ${code}`, null, false);
    f.track = `${call} ${code}`;
    select(f);
    setTrackMsg(`${f.data.id}: ${f.data.origin.icao} → ${f.data.dest.icao} (destination set by you).`);
  } catch (err) { setTrackMsg(err.message, true); }
}
function renderHead() {
  const d = state.sel.data, su = d.summary;
  const last = d.path[d.path.length - 1];
  setTimeout(() => {
    const rb = $('#refreshBtn'); if (rb) rb.onclick = refreshLive;
    document.querySelectorAll('[data-dest]').forEach((b) => { b.onclick = () => setDestination(b.dataset.dest); });
  }, 0);
  const chip = (sev) => `<span class="chip s${sev}">${SEV_NAME[sev]}</span>`;
  const hw = su.avgHw;
  $('#flightHead').innerHTML = `
    <div><div class="title">${esc(d.id)} · ${d.origin.icao} → ${d.dest.icao}</div>
    <div class="sub">${esc(d.origin.name)} to ${esc(d.dest.name)} · ${d.totalNm} nm · ${d.live ? 'departed ' + dayhhmm(d.etdMs) : 'ETD ' + dayhhmm(d.etdMs)} · ETA ${dayhhmm(last.tMs)}${d.live ? '' : ` (planning ${d.tasKt} kt)`}</div>
    ${d.live ? `<div class="sub"><span class="tag live">LIVE</span>${esc([d.live.airline, d.live.reg, d.live.type].filter(Boolean).join(' · '))} · now ${fl3(d.live.altFt / 100)}, ${d.live.gsKt} kt ground speed, ${d.live.flownNm} nm flown, ${d.live.remainingNm} nm to go<button class="refresh" id="refreshBtn">Refresh position</button></div>` : ''}
    ${liveWarnings(d)}</div>
    <div class="kv">
      <div><div class="k">Cruise</div><div class="v">${fl3(d.cruiseFl)}</div></div>
      <div><div class="k">${d.live ? 'Ahead: ' : ''}Turbulence</div><div class="v">${chip(su.cat)}</div></div>
      <div><div class="k">Icing</div><div class="v">${chip(su.ice)}</div></div>
      <div><div class="k">Convective</div><div class="v">${chip(su.conv)}</div></div>
      <div><div class="k">Max wind</div><div class="v">${fmt(su.jetKt)}<small> kt</small></div></div>
      <div><div class="k">Avg ${hw != null && hw < 0 ? 'tailwind' : 'headwind'}</div><div class="v">${fmt(Math.abs(hw))}<small> kt</small></div></div>
      <div><div class="k">Contrail risk</div><div class="v">${fmt(su.pctContrail * 100)}<small> % of cruise</small></div></div>
    </div>`;
}

/* ---------- map ---------- */
let map, routeLayer, hoverMarker;
function initMap() {
  map = L.map('map', { zoomControl: true, attributionControl: true, worldCopyJump: false, scrollWheelZoom: false }).setView([40, -40], 3);
  L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}', { maxZoom: 8, attribution: 'Tiles © Esri' }).addTo(map);
  routeLayer = L.layerGroup().addTo(map);
}
function unwrap(path) {
  let off = 0;
  return path.map((p, i) => {
    if (i) { const d = p.lon + off - (path[i - 1].lon + (path[i - 1]._off || 0)); if (d > 180) off -= 360; else if (d < -180) off += 360; }
    p._off = off; return [p.lat, p.lon + off];
  });
}
function renderMap() {
  const d = state.sel.data;
  routeLayer.clearLayers();
  hoverMarker = null;
  const ll = unwrap(d.path);
  for (let i = 0; i < ll.length - 1; i++) {
    const sv = Math.max(d.path[i].sev, d.path[i + 1].sev), flown = d.live && i < d.live.nowIdx;
    L.polyline([ll[i], ll[i + 1]], { color: sv ? SEV_COL[sv] : '#4cc3d9', weight: flown ? 3 : 5, opacity: flown ? 0.55 : 0.95, dashArray: flown ? '2 5' : null }).addTo(routeLayer);
  }
  d.path.forEach((p, i) => {
    const m = L.circleMarker(ll[i], { radius: d.live && i < d.live.nowIdx ? 3 : 4, color: '#0a1017', weight: 1, fillColor: '#fff', fillOpacity: 0.9 }).addTo(routeLayer);
    m.bindTooltip(`WP ${i} · ${hhmm(p.tMs)} · ${fl3(p.fl)}`);
    m.on('click', () => { state.wp = i; state.hover = null; renderReadout(); drawOverlay(); });
  });
  [[d.origin, ll[0]], [d.dest, ll[ll.length - 1]]].forEach(([a, p]) =>
    L.marker(p, { icon: L.divIcon({ className: '', html: `<div style="color:#dbe7f0;font:600 11px system-ui;text-shadow:0 0 3px #000,0 0 3px #000;white-space:nowrap;transform:translate(8px,-6px)">${a.icao}</div>` }) }).addTo(routeLayer));
  if (d.live) {
    const n = d.live.nowIdx;
    L.marker(ll[n], { icon: L.divIcon({ className: '', iconSize: [24, 24], iconAnchor: [12, 12], html: `<div class="plane-icon" style="transform:rotate(${d.live.headingDeg - 90}deg)">&#9992;</div>` }), keyboard: false, title: `${d.id} now` }).addTo(routeLayer);
  }
  hoverMarker = L.circleMarker(ll[state.wp], { radius: 9, color: '#4cc3d9', weight: 2, fillOpacity: 0 }).addTo(routeLayer);
  hoverMarker._ll = ll;
  map.fitBounds(L.latLngBounds(ll), { padding: [30, 30] });
  setTimeout(() => map.invalidateSize(), 50);
}
function mapFocus(w) { if (hoverMarker) hoverMarker.setLatLng(hoverMarker._ll[w]); }

/* ---------- tabs & legend ---------- */
function buildTabs() {
  const t = $('#tabs');
  t.innerHTML = '';
  TABS.forEach((tab) => {
    const b = document.createElement('button');
    b.textContent = tab.label;
    b.setAttribute('aria-pressed', tab.key === state.tab);
    b.onclick = () => { state.tab = tab.key; [...t.children].forEach((c, i) => c.setAttribute('aria-pressed', TABS[i].key === tab.key)); renderLegend(); drawBase(); drawOverlay(); };
    t.appendChild(b);
  });
}
const curTab = () => TABS.find((t) => t.key === state.tab);

function renderLegend() {
  const tab = curTab();
  const el = $('#legend');
  if (tab.discrete) {
    el.innerHTML = SEV_NAME.map((n, i) => `<span class="sw"><i style="background:${SEV_COL[i]}"></i>${n}</span>`).join('') +
      '<span>Worst of turbulence, icing and convective severity per cell</span>';
    return;
  }
  const stops = [];
  for (let i = 0; i <= 24; i++) stops.push(css(tab.color(tab.lo + ((tab.hi - tab.lo) * i) / 24)));
  el.innerHTML = `<span>${tab.lo}</span><div class="bar" style="background:linear-gradient(90deg,${stops.join(',')})"></div><span>${tab.hi}${tab.hi === 12 ? '+' : ''}</span><span>${esc(tab.unit)}</span>`;
}

/* ---------- cross-section ---------- */
const cv = $('#xs');
const base = document.createElement('canvas');
const M = { l: 50, r: 14, t: 26, b: 52 };
let dpr = 1, W = 0, H = 0;

function sizeCanvas() {
  const r = cv.getBoundingClientRect();
  dpr = window.devicePixelRatio || 1;
  W = Math.max(300, r.width); H = Math.max(200, r.height);
  cv.width = W * dpr; cv.height = H * dpr;
  base.width = cv.width; base.height = cv.height;
}
const px = (wpf, n) => M.l + (wpf / (n - 1)) * (W - M.l - M.r);
const py = (fl) => M.t + (1 - (fl - FL_MIN) / (FL_MAX - FL_MIN)) * (H - M.t - M.b);

function drawBase() {
  if (!state.sel) return;
  sizeCanvas();
  const d = state.sel.data, tab = curTab(), n = d.path.length, G = d.grid[tab.field];
  const ctx = base.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#0d1620';
  ctx.fillRect(0, 0, base.width, base.height);
  const x0 = Math.round(M.l * dpr), x1 = Math.round((W - M.r) * dpr), y0 = Math.round(M.t * dpr), y1 = Math.round((H - M.b) * dpr);
  const img = ctx.getImageData(x0, y0, x1 - x0, y1 - y0);
  const iw = img.width, ih = img.height;
  const nL = d.levels.length;
  for (let j = 0; j < ih; j++) {
    const fl = FL_MAX - ((j + 0.5) / ih) * (FL_MAX - FL_MIN);
    const lf = (fl - d.levels[0]) / 10;
    const l0 = Math.max(0, Math.min(nL - 1, Math.floor(lf))), l1 = Math.min(nL - 1, l0 + 1), fy = Math.min(1, Math.max(0, lf - l0));
    for (let i = 0; i < iw; i++) {
      const wf = ((i + 0.5) / iw) * (n - 1);
      const w0 = Math.min(n - 1, Math.floor(wf)), w1 = Math.min(n - 1, w0 + 1), fx = wf - w0;
      let c, v;
      if (tab.discrete) {
        v = G[fy < 0.5 ? l0 : l1][fx < 0.5 ? w0 : w1];
        c = v == null ? null : hex(SEV_COL[v]);
      } else {
        const a = G[l0][w0], b = G[l0][w1], cc = G[l1][w0], dd = G[l1][w1];
        if (a == null || b == null || cc == null || dd == null) c = null;
        else { v = (a * (1 - fx) + b * fx) * (1 - fy) + (cc * (1 - fx) + dd * fx) * fy; c = tab.color(Math.max(tab.lo, Math.min(tab.hi, v))); }
      }
      const k = (j * iw + i) * 4;
      if (c) { img.data[k] = c[0]; img.data[k + 1] = c[1]; img.data[k + 2] = c[2]; img.data[k + 3] = 255; }
      else { img.data[k] = 13; img.data[k + 1] = 22; img.data[k + 2] = 32; img.data[k + 3] = 255; }
    }
  }
  ctx.putImageData(img, x0, y0);
}
const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

function drawOverlay() {
  if (!state.sel) return;
  const d = state.sel.data, n = d.path.length;
  const ctx = cv.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, cv.width, cv.height);
  ctx.drawImage(base, 0, 0);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.font = '11px system-ui';

  // grid + FL axis
  ctx.strokeStyle = 'rgba(219,231,240,.12)'; ctx.fillStyle = '#8aa1b4'; ctx.lineWidth = 1;
  ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  for (let fl = 100; fl <= 450; fl += 50) {
    const y = py(fl);
    ctx.beginPath(); ctx.moveTo(M.l, y); ctx.lineTo(W - M.r, y); ctx.stroke();
    ctx.fillText(fl3(fl), M.l - 6, y);
  }
  ctx.fillText('FL050', M.l - 6, py(50) - 2);

  // x axis: time / distance / position
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  const ticks = Math.max(3, Math.floor((W - M.l - M.r) / 110));
  for (let k = 0; k <= ticks; k++) {
    const w = Math.round((k / ticks) * (n - 1)), x = px(w, n), p = d.path[w];
    ctx.strokeStyle = 'rgba(219,231,240,.12)';
    ctx.beginPath(); ctx.moveTo(x, M.t); ctx.lineTo(x, H - M.b); ctx.stroke();
    ctx.fillStyle = '#dbe7f0'; ctx.fillText(hhmm(p.tMs), x, H - M.b + 6);
    ctx.fillStyle = '#8aa1b4'; ctx.fillText(`${Math.round(p.distNm)} nm`, x, H - M.b + 20);
    ctx.fillText(pos(p.lat, p.lon), x, H - M.b + 33);
  }

  // flown portion shaded, NOW marker
  if (d.live) {
    const xn = px(d.live.nowIdx, n);
    ctx.fillStyle = 'rgba(5,10,16,.55)'; ctx.fillRect(M.l, M.t, xn - M.l, H - M.t - M.b);
    ctx.strokeStyle = '#4cc3d9'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(xn, M.t); ctx.lineTo(xn, H - M.b); ctx.stroke();
    ctx.fillStyle = '#4cc3d9'; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    ctx.fillText('NOW', xn + 4, M.t + 3);
    ctx.fillStyle = '#8aa1b4'; ctx.textAlign = 'right'; ctx.fillText('flown', xn - 4, M.t + 3);
  }

  // alert bands along the top
  d.alerts.forEach((a) => {
    const xa = px(a.fromWp, n) - 4, xb = px(a.toWp, n) + 4;
    ctx.fillStyle = SEV_COL[a.sev];
    ctx.fillRect(xa, 6, xb - xa, 5);
  });
  ctx.fillStyle = '#8aa1b4'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  if (d.alerts.length) ctx.fillText('alerts', M.l, 20 - 1);

  // tropopause (clipped to the plot; it sits above FL450 in the tropics)
  ctx.save();
  ctx.beginPath(); ctx.rect(M.l, M.t, W - M.l - M.r, H - M.t - M.b); ctx.clip();
  ctx.setLineDash([5, 4]); ctx.strokeStyle = 'rgba(255,255,255,.75)'; ctx.lineWidth = 1.2; ctx.beginPath();
  let started = false;
  d.col.forEach((c, w) => { if (c.tropoFt == null) return; const x = px(w, n), y = py(c.tropoFt / 100); if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y); });
  ctx.stroke(); ctx.setLineDash([]);
  ctx.restore();
  ctx.fillStyle = 'rgba(255,255,255,.85)'; ctx.textAlign = 'right';
  ctx.fillText('tropopause', W - M.r - 4, M.t + 9);

  // aircraft profile
  ctx.strokeStyle = '#000'; ctx.lineWidth = 4.5; ctx.beginPath();
  d.path.forEach((p, w) => { const x = px(w, n), y = py(Math.max(FL_MIN, p.fl)); w ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
  ctx.stroke();
  ctx.strokeStyle = '#4cc3d9'; ctx.lineWidth = 2.5; ctx.beginPath();
  d.path.forEach((p, w) => { const x = px(w, n), y = py(Math.max(FL_MIN, p.fl)); w ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
  ctx.stroke();
  d.path.forEach((p, w) => {
    ctx.fillStyle = p.sev ? SEV_COL[p.sev] : '#fff'; ctx.strokeStyle = '#000'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(px(w, n), py(Math.max(FL_MIN, p.fl)), 3.4, 0, 7); ctx.fill(); ctx.stroke();
  });
  ctx.fillStyle = '#4cc3d9'; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
  ctx.fillText(fl3(d.cruiseFl) + (d.live ? ' (assumed ahead)' : ' (planned)'), d.live ? px(d.live.nowIdx, n) + 44 : M.l + 6, py(d.cruiseFl) - 6);

  // selected waypoint / hover
  const sel = state.hover ? state.hover.w : state.wp;
  const x = px(sel, n);
  ctx.strokeStyle = 'rgba(255,255,255,.7)'; ctx.lineWidth = 1; ctx.setLineDash([3, 3]);
  ctx.beginPath(); ctx.moveTo(x, M.t); ctx.lineTo(x, H - M.b); ctx.stroke();
  if (state.hover) { const y = py(state.hover.fl); ctx.beginPath(); ctx.moveTo(M.l, y); ctx.lineTo(W - M.r, y); ctx.stroke(); }
  ctx.setLineDash([]);
  if (state.hover) {
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.strokeRect(x - 5, py(state.hover.fl) - 5, 10, 10);
  }
  // plot frame
  ctx.strokeStyle = '#1f3244'; ctx.lineWidth = 1; ctx.strokeRect(M.l, M.t, W - M.l - M.r, H - M.t - M.b);
}

cv.addEventListener('mousemove', (e) => {
  if (!state.sel) return;
  const r = cv.getBoundingClientRect(), n = state.sel.data.path.length;
  const x = e.clientX - r.left, y = e.clientY - r.top;
  if (x < M.l || x > W - M.r || y < M.t || y > H - M.b) return;
  const w = Math.round(((x - M.l) / (W - M.l - M.r)) * (n - 1));
  const fl = Math.round((FL_MIN + (1 - (y - M.t) / (H - M.t - M.b)) * (FL_MAX - FL_MIN)) / 10) * 10;
  state.hover = { w, fl: Math.min(FL_MAX, Math.max(FL_MIN, fl)) };
  drawOverlay(); renderReadout(); mapFocus(w);
});
cv.addEventListener('mouseleave', () => { state.hover = null; drawOverlay(); renderReadout(); mapFocus(state.wp); });
cv.addEventListener('click', () => { if (state.hover) { state.wp = state.hover.w; mapFocus(state.wp); } });
window.addEventListener('resize', () => { if (state.sel) { drawBase(); drawOverlay(); } });

/* ---------- readout ---------- */
function renderReadout() {
  if (!state.sel) return;
  const d = state.sel.data;
  const w = state.hover ? state.hover.w : state.wp;
  const p = d.path[w];
  const li = state.hover ? d.levels.indexOf(state.hover.fl) : null;
  const g = (f) => (li == null ? p[{ sev: 'sev' }[f] || f] : d.grid[f][li][w]);
  const c = d.col[w];
  const hw = g('hw');
  const sev = (k) => { const s = li == null ? p[k] : d.grid[k][li][w]; return `<span class="dot s${s}"></span>${SEV_NAME[s]}`; };
  $('#readoutTitle').textContent = state.hover ? `Readout · ${fl3(state.hover.fl)} (cursor)` : 'Readout · at aircraft';
  $('#readout').innerHTML = `<div class="ro">
    <span class="k">Waypoint</span><span class="v">${w} · ${hhmm(p.tMs)} · ${Math.round(p.distNm)} nm</span>
    <span class="k">Position</span><span class="v">${pos(p.lat, p.lon)}</span>
    <span class="k">Level</span><span class="v">${state.hover ? fl3(state.hover.fl) : fl3(p.fl)}</span>
    <span class="sep"></span>
    <span class="k">Temperature</span><span class="v">${fmt(g('t'), 1)} °C (ISA ${g('isa') > 0 ? '+' : ''}${fmt(g('isa'), 1)})</span>
    <span class="k">Wind</span><span class="v">${fmt(g('wd'))}° / ${fmt(g('ws'))} kt</span>
    <span class="k">${hw != null && hw < 0 ? 'Tailwind' : 'Headwind'}</span><span class="v ${hw != null && hw < 0 ? 'tw' : 'hwc'}">${fmt(Math.abs(hw))} kt</span>
    <span class="k">Vertical shear</span><span class="v">${fmt(g('shear'), 1)} kt/1000 ft</span>
    <span class="k">Turbulence</span><span class="v">${sev('sevCat')}</span>
    <span class="k">Icing</span><span class="v">${fmt(g('ic'), 2)} · ${sev('sevIce')}</span>
    <span class="k">RH (ice)</span><span class="v">${fmt(g('rhi'))} %</span>
    <span class="k">Contrail potential</span><span class="v">${fmt(g('contrail'), 2)}</span>
    <span class="sep"></span>
    <span class="k">Tropopause</span><span class="v">${c.tropoFt == null ? '–' : fl3(c.tropoFt / 100)}</span>
    <span class="k">CAPE</span><span class="v">${fmt(c.cape)} J/kg</span>
    <span class="k">Thunderstorm prob.</span><span class="v">${fmt(c.tstorm)} %</span>
    <span class="k">Convective</span><span class="v"><span class="dot s${c.convSev}"></span>${SEV_NAME[c.convSev]}</span>
  </div>`;
}

/* ---------- alerts ---------- */
function renderAlerts() {
  const d = state.sel.data, el = $('#alerts');
  if (!d.alerts.length) { el.innerHTML = '<p class="empty">No moderate or severe hazards along the profile.</p>'; return; }
  el.innerHTML = d.alerts.map((a, i) => {
    const alt = a.alt;
    const sg = a.past ? 'Encountered earlier on this flight (observed track, analysis-time weather).' : alt
      ? (alt.worst < a.sev
        ? `${fl3(alt.fl)} is ${alt.worst === 0 ? 'clear' : SEV_NAME[alt.worst].toLowerCase()} here (${alt.deltaMin <= 0 ? '' : '+'}${alt.deltaMin} min vs plan, avg ${alt.hw < 0 ? 'tailwind' : 'headwind'} ${fmt(Math.abs(alt.hw))} kt).`
        : 'No better level among those compared.')
      : '';
    return `<div class="alert s${a.sev}" data-i="${i}" tabindex="0" role="button">
      <div class="h"><span>${d.live ? `<span class="tag ${a.past ? 'past' : 'ahead'}">${a.past ? 'FLOWN' : 'AHEAD'}</span>` : ''}${esc(a.label)}</span><span class="chip s${a.sev}">${SEV_NAME[a.sev]}</span></div>
      <div class="d">${hhmm(a.tFrom)}–${hhmm(a.tTo)} · ${a.distFrom}–${a.distTo} nm · ${fl3(a.fl)} · near ${pos(a.lat, a.lon)}</div>
      <div class="sg">${sg}</div>
      ${alt && alt.worst < a.sev ? `<button class="use" data-fl="${alt.fl}">Evaluate ${fl3(alt.fl)}</button>` : ''}
    </div>`;
  }).join('');
  el.querySelectorAll('.alert').forEach((n) => {
    const go = () => { const a = d.alerts[+n.dataset.i]; state.wp = Math.round((a.fromWp + a.toWp) / 2); state.hover = null; mapFocus(state.wp); renderReadout(); drawOverlay(); };
    n.onclick = go; n.onkeydown = (e) => { if (e.key === 'Enter') go(); };
  });
  el.querySelectorAll('.use').forEach((b) => { b.onclick = (e) => { e.stopPropagation(); changeFl(+b.dataset.fl); }; });
}

/* ---------- flight level table ---------- */
function renderFlTable() {
  const d = state.sel.data;
  const rows = [...d.flTable].sort((a, b) => b.fl - a.fl);
  const sev = (s) => `<span class="dot s${s}"></span>${SEV_NAME[s]}`;
  $('#flTable').innerHTML = `<table><thead><tr><th>Level</th><th title="Average over cruise; blue = tailwind">Wind kt</th><th title="Flight time vs current level at planning speed">Δ min</th><th>ISA</th><th title="Max vertical shear kt/1000ft">Shear</th><th>Worst</th></tr></thead><tbody>${rows.map((r) => `
    <tr class="pick ${r.current ? 'cur' : ''}" data-fl="${r.fl}" tabindex="0" title="Select ${fl3(r.fl)}">
      <td>${fl3(r.fl)}</td>
      <td class="${r.avgHw < 0 ? 'tw' : 'hwc'}">${r.avgHw < 0 ? 'T' : 'H'} ${fmt(Math.abs(r.avgHw))}</td>
      <td>${r.deltaMin > 0 ? '+' : ''}${r.deltaMin}</td>
      <td>${r.avgIsa > 0 ? '+' : ''}${fmt(r.avgIsa, 1)}</td>
      <td>${fmt(r.maxShear, 1)}</td>
      <td style="text-align:left">${sev(r.worst)}</td></tr>`).join('')}</tbody></table>
    <p class="fine">T = tailwind, H = headwind (cruise average). Worst = highest turbulence/icing/convective severity anywhere on the cruise portion. Click a level to re-evaluate the flight there.</p>`;
  $('#flTable').querySelectorAll('tr.pick').forEach((tr) => {
    tr.onclick = () => changeFl(+tr.dataset.fl);
    tr.onkeydown = (e) => { if (e.key === 'Enter') changeFl(+tr.dataset.fl); };
  });
}

async function changeFl(fl) {
  const f = state.sel;
  if (!f || f.data.cruiseFl === fl) return;
  try {
    if (f.track) f.data = await trackApi(f.track, fl, false);
    else { f.spec = { ...f.spec, cruiseFl: fl }; f.data = await analyse(f.spec); }
    select(f);
  } catch (e) { setTrackMsg(e.message, true); }
}

/* ---------- add flight ---------- */
function setupDialog() {
  const dlg = $('#addDlg'), form = $('#addForm');
  const opts = state.cfg.airports.map((a) => `<option value="${a.icao}">${a.icao} · ${esc(a.name)}</option>`).join('');
  form.origin.innerHTML = opts; form.dest.innerHTML = opts;
  form.origin.value = 'KSAV'; form.dest.value = 'KJFK';
  $('#addBtn').onclick = () => {
    const t = new Date(Math.ceil(Date.now() / 3.6e6) * 3.6e6 + 3.6e6);
    form.etd.value = t.toISOString().slice(0, 16);
    $('#addErr').textContent = '';
    dlg.showModal();
  };
  $('#addGo').onclick = async (e) => {
    e.preventDefault();
    if (!form.reportValidity()) return;
    if (form.origin.value === form.dest.value) { $('#addErr').textContent = 'Origin and destination must differ.'; return; }
    const spec = { id: `CUS${Math.floor(100 + Math.random() * 900)}`, origin: form.origin.value, dest: form.dest.value, cruiseFl: +form.cruiseFl.value, tasKt: +form.tasKt.value, etd: form.etd.value + ':00Z' };
    $('#addGo').disabled = true; $('#addErr').textContent = 'Fetching trajectory…';
    try {
      const data = await analyse(spec);
      const f = { spec, data, error: null };
      state.flights.push(f); dlg.close(); select(f);
    } catch (err) { $('#addErr').textContent = err.message; }
    $('#addGo').disabled = false;
  };
}

boot().catch((e) => { document.body.insertAdjacentHTML('beforeend', `<p style="padding:20px;color:#e0364f">Failed to start: ${esc(e.message)}</p>`); });


/* ---------- track a real flight ---------- */
function setTrackMsg(text, isErr) {
  const m = $('#trackMsg');
  m.textContent = text || '';
  m.className = 'trackmsg' + (isErr ? ' err' : '');
}

function setupTrack() {
  $('#trackForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = $('#trackQ').value.trim();
    if (!q) return;
    const go = $('#trackGo');
    go.disabled = true;
    setTrackMsg(`Looking up ${q.toUpperCase()}…`);
    try {
      const data = await trackApi(q);
      const existing = state.flights.find((f) => f.track && f.data && f.data.live && f.data.live.hex === data.live.hex);
      const f = existing || { spec: {}, track: q, data, error: null };
      f.data = data;
      if (!existing) state.flights.unshift(f);
      select(f);
      setTrackMsg(`${data.id}: ${data.origin.icao} → ${data.dest.icao}, ${data.live.flownNm} nm flown.`);
    } catch (err) {
      setTrackMsg(err.message, true);
      const nl = err.info && err.info.notLive;
      if (nl) {
        const form = $('#addForm');
        if ([...form.origin.options].some((o) => o.value === nl.origin) && [...form.dest.options].some((o) => o.value === nl.dest)) {
          form.origin.value = nl.origin; form.dest.value = nl.dest;
        }
      }
    }
    go.disabled = false;
  });
}

async function refreshLive() {
  const f = state.sel;
  if (!f || !f.track) return;
  setTrackMsg('Refreshing position…');
  try {
    const keep = state.tab;
    f.data = await trackApi(f.track, null, true);
    select(f);
    state.tab = keep;
    setTrackMsg(`${f.data.id} updated ${hhmm(Date.now())}.`);
  } catch (err) { setTrackMsg(err.message, true); }
}
