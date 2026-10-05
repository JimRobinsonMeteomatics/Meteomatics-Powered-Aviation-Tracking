'use strict';

// Deterministic SIMULATED atmosphere used when no Meteomatics credentials are set.
// It has a jet stream, a latitude-dependent tropopause and patchy humidity so the
// UI can be exercised end to end. It is NOT weather data.

const smooth = (x) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

function noise(x, y, z) {
  return (
    Math.sin(x * 1.7 + Math.sin(y * 1.3)) +
    Math.sin(y * 2.1 + z * 1.1 + 1.3) +
    Math.sin(x * 0.7 - z * 1.9 + 2.1) * Math.cos(y * 0.9 + 0.4)
  ) / 3;
}

function column(lat, lon, tMs) {
  const th = tMs / 3.6e6;
  const a = Math.abs(lat);
  const tropoFt = 55000 - 25000 * smooth((a - 20) / 40) + 2500 * noise(lat / 9, lon / 14, th / 20);
  const tropical = smooth((32 - a) / 14);
  const cape = Math.max(0, 2300 * tropical * (0.35 + 0.65 * noise(lat / 4 + 2, lon / 5, th / 6)) + 250 * noise(lat / 3, lon / 3, th / 5));
  const tstorm = clamp(cape / 28 + 10 * noise(lat / 2, lon / 2, th / 4), 0, 95);
  return { tropoM: tropoFt / 3.2808, cape: Math.max(0, cape), tstorm };
}

function sample(lat, lon, tMs, altFt) {
  const th = tMs / 3.6e6;
  const fl = altFt / 100;
  const a = Math.abs(lat);
  const sgn = lat >= 0 ? 1 : -1;
  const col = column(lat, lon, tMs);
  const tropoFt = col.tropoM * 3.2808;

  // temperature: lapse to tropopause, near-isothermal above, warm anomaly in the tropics
  const dev = 5 * (1 - a / 50) + 3.2 * noise(lat / 8, lon / 12, th / 18);
  const tSfc = 15 + dev;
  let t = tSfc - 1.98 * (Math.min(altFt, tropoFt) / 1000);
  if (altFt > tropoFt) t += 0.3 * ((altFt - tropoFt) / 1000);
  t = Math.max(t, -82);

  // jet stream wandering with longitude and drifting east with time
  const centre = sgn * (41 + 7 * Math.sin((lon + th * 0.45) / 24));
  const jet = 98 * Math.exp(-(((lat - centre) / 9) ** 2)) * Math.exp(-(((fl - 325) / 105) ** 2));
  const back = 12 + 18 * smooth((a - 15) / 25);
  let ws = back + jet + 9 * noise(lat / 6, lon / 8, fl / 25 + th / 9);
  ws = Math.max(1, ws);
  const trop = smooth((18 - a) / 10);
  let wd = 270 + 28 * noise(lat / 10, lon / 12 + 1, th / 14);
  wd = wd * (1 - trop) + 95 * trop;
  wd = ((wd % 360) + 360) % 360;

  // humidity and icing potential
  const rh = clamp(52 + 48 * noise(lat / 5 + 1, lon / 7, fl / 40 + th / 11), 3, 100);
  const tempFactor = t <= 0 && t >= -22 ? Math.exp(-(((t + 10) / 8) ** 2)) : 0;
  const ic = clamp(((rh - 68) / 32) * tempFactor * 1.15, 0, 1);

  return { t, ws, wd, rh, ic, edr: null, col };
}

module.exports = { sample, column };
