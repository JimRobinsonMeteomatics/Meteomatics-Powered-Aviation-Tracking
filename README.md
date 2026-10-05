# Flight Conditions Console

An operator-facing web UI that shows **flight-impacting weather along an aircraft's trajectory, at every
flight level**: turbulence, icing, convective activity, wind and jet stream, head/tailwind, temperature
vs ISA, tropopause height and contrail potential.

It is built on the Meteomatics Weather API **trajectory endpoints** (`trajectory-4d`: latitude, longitude,
altitude and time in a single request). You can:

- **Track a real flight** by typing its number (`DL90`, `DAL90`, `BA117`): the track already flown plus a
  projection to the destination, with weather for both.
- **Plan a flight** between two airports at a chosen cruise level and departure time.
- **Compare flight levels** for the rest of the route (wind benefit in minutes vs hazard exposure) and
  re-evaluate the flight at another level with one click.

> **Decision support only.** This is not a certified aviation product and does not replace SIGMET/SIGWX,
> your flight planning system, dispatch procedures or crew judgement. Severity thresholds are planning
> defaults you should tune. See [Limitations](#limitations-and-accuracy).

![MVP UI](ScreenShot.png)

---

## Contents

1. [Quick start](#quick-start)
2. [Configuration](#configuration)
3. [Using the console](#using-the-console)
4. [How it works](#how-it-works)
5. [Meteomatics API usage](#meteomatics-api-usage)
6. [Hazard analysis](#hazard-analysis)
7. [Flight tracking sources](#flight-tracking-sources)
8. [HTTP API](#http-api)
9. [Project structure](#project-structure)
10. [Limitations and accuracy](#limitations-and-accuracy)
11. [Troubleshooting](#troubleshooting)
12. [Security notes](#security-notes)
13. [Roadmap](#roadmap)

---

## Quick start

Requirements: **Node 18 or newer** (uses the built-in `fetch`). No packages to install.

```bash
cp .env.example .env     # then edit .env and add your Meteomatics credentials
node server.js           # or: npm start
```

Open <http://127.0.0.1:4173>.

Without credentials the app still runs on a **simulated atmosphere** so you can explore the UI. A banner and
a "SIMULATED DATA" badge make this obvious; simulated values are not weather. Real flight tracking works in
this mode too (real aircraft position, simulated weather).

The map loads Leaflet from cdnjs and Esri dark-gray tiles, so the browser needs internet access.

## Configuration

Set in `.env` (git-ignored) or as environment variables.

| Variable | Default | Purpose |
|---|---|---|
| `METEOMATICS_USER` | none | Meteomatics API username. Without it and the password, demo mode is used. |
| `METEOMATICS_PASS` | none | Meteomatics API password. |
| `MM_MODEL` | `mix` | Weather model passed to the API (`model=` optional). |
| `MM_TURB_PARAM` | none | Optional native turbulence parameter from your contract, with a wildcard altitude in feet, e.g. `turbulence_edr_*ft:edr`. Merged into the turbulence severity when present. |
| `METEOMATICS_BASE` | `https://wx.meteomatics.com` | API base URL. |
| `PORT` | `4173` | HTTP port. |
| `HOST` | `127.0.0.1` | Bind address. See [Security notes](#security-notes) before changing it. |

Never put credentials in `.env.example` or commit `.env`.

## Using the console

### Header

- **Track a flight**: enter an airline code plus number. Two-letter IATA codes (`DL90`) and three-letter ICAO
  codes (`DAL90`) both work. Optionally add a destination to override route data: `DL90 ZRH` or `DL90 LSZH`.
- **Plan a flight**: choose origin, destination, departure (UTC), cruise level and planning speed. The list
  has 20 airports (edit `lib/airports.js` to add more).
- The badge shows **LIVE · Meteomatics** or **SIMULATED DATA**.

### Flights board (left)

Each flight shows a `LIVE` (tracked) or `PLAN` tag, cruise level and hazard chips: **CAT** (turbulence),
**ICE**, **CNV** (convective) with severity letter (L/M/S), and **JET** (maximum wind at cruise). The card
edge colour is the worst hazard **still ahead** of the aircraft. Six demo `PLAN` flights are preloaded;
their flight numbers and schedules are invented.

### Map

The route coloured by the worst hazard at the aircraft's altitude (teal = none, yellow = light, orange =
moderate, red = severe). For tracked flights the flown part is dotted and an aircraft icon marks the current
position. Click a waypoint to inspect it; hovering the cross-section moves a ring along the route.

### Vertical cross-section

Flight level (FL050 to FL450) against distance along track, with time, distance and position on the x-axis.
Tabs switch the plotted parameter:

| Tab | Shows |
|---|---|
| Hazard summary | Worst of turbulence, icing and convective severity per cell |
| Turbulence (shear) | Vertical wind shear, kt per 1000 ft |
| Icing | Icing potential (0 to 1) |
| Wind speed | kt |
| Head / tailwind | kt along the track (blue = tailwind) |
| Temp vs ISA | °C deviation from the standard atmosphere |
| Contrail potential | 0 to 1 where T ≤ -40 °C and humidity over ice is high |

Overlays: the aircraft's altitude profile (white-edged teal line), the **tropopause** (dashed), alert bands
along the top, and for tracked flights a shaded **flown** region with a **NOW** line. Hover for values;
click to pin a waypoint.

### Right panel

- **Alerts**: contiguous stretches of moderate or worse turbulence, icing or convective hazard at the
  aircraft's altitude, tagged **AHEAD** or **FLOWN** for tracked flights. Alerts ahead suggest a clearer
  level, its flight-time effect and an **Evaluate FLxxx** button.
- **Flight level comparison**: FL300 to FL420 in steps of 20 plus your cruise level, over the part of the
  route still ahead. Columns: average head/tailwind, flight-time change vs the current level, temperature vs
  ISA, maximum shear, worst severity. Click a row to re-evaluate the flight there.
- **Readout**: temperature, wind, head/tailwind, shear, severity, icing, humidity, contrail potential,
  tropopause, CAPE and thunderstorm probability at the hovered cell or at the aircraft.

### Tracked-flight warnings

- **Destination disputed**: the two route services disagree. Verify against your flight plan and use the
  buttons or `DL90 <airport>` to choose.
- **Estimated position**: no feed has seen the aircraft recently (typically oceanic), so the position is
  dead-reckoned from the last track points.

## How it works

```
browser (public/)  <──JSON──>  server.js  ──>  lib/route.js       (planned great-circle route)
                                          ──>  lib/tracker.js     (real flight: route + position + track)
                                          ──>  lib/meteomatics.js (ONE trajectory-4d request, or demo data)
                                          ──>  lib/analysis.js    (derived hazards, alerts, FL comparison)
```

1. **Build a trajectory**: waypoints with latitude, longitude, time and the aircraft's altitude.
   - *Planned:* a great circle with 12 to 40 waypoints (about every 150 nm), a simple climb/cruise/descent
     profile, and times from a constant planning speed.
   - *Tracked:* the thinned observed track, the current position, then waypoints to the destination at the
     current ground speed (see [Flight tracking sources](#flight-tracking-sources)).
2. **Fetch weather once**: every waypoint is sampled at every level FL050 to FL450 in 10-level steps (41
   levels) in a single request, at that waypoint's own time. The grid does not depend on the cruise level,
   so it is cached (5 min planned, 90 s tracked) and changing level only re-runs the analysis.
3. **Analyse**: derive hazards per cell, interpolate to the aircraft's own altitude, build alerts and the
   level comparison.
4. **Render**: the browser draws the map, a per-pixel bilinear cross-section on canvas, and the panels.

Typical size: a 4,000 nm flight is about 55 waypoints x 41 levels, around 2,300 points, well within the API's
10,000-point limit.

## Meteomatics API usage

One `POST` per flight to the `trajectory-4d` endpoint, altitudes in feet above mean sea level:

```
POST https://wx.meteomatics.com/trajectory-4d/
     t_*ft:C,wind_speed_*ft:kn,wind_dir_*ft:d,relative_humidity_*ft:p,icing_potential_*ft:idx,
     tropopause_height:m,cape:Jkg,prob_tstorm_1h:p/csv?reference_topo=amsl&model=mix

date;lat;lon;altitude
2026-10-04T21:38:15Z;33.6468;-84.4119;5000
...
```

| Parameter | Used for |
|---|---|
| `t_*ft:C` | Temperature, ISA deviation, contrail potential |
| `wind_speed_*ft:kn`, `wind_dir_*ft:d` | Wind, head/tailwind, vertical shear |
| `relative_humidity_*ft:p` | Humidity over ice (contrails) |
| `icing_potential_*ft:idx` | Icing severity |
| `tropopause_height:m` | Tropopause line, convective cut-off |
| `cape:Jkg`, `prob_tstorm_1h:p` | Convective severity |

Notes:

- The `*` wildcard takes its value from the altitude column; all wildcard parameters must share one unit
  (feet here). Height-independent parameters are still returned for every row.
- `-999` marks missing values and is treated as no data.
- If the account or model lacks a parameter, the server drops it, retries, and lists it in the page footer.
- **Turbulence:** no native turbulence parameter resolved on the `mix` model for the account used in
  development, so turbulence is derived from wind shear. Set `MM_TURB_PARAM` if your contract includes one.
- Tracked flights ask for weather at past times (analysis data) as well as forecast times.

## Hazard analysis

Severity scale: 0 none, 1 light, 2 moderate, 3 severe. Thresholds live in `THRESHOLDS` in
`lib/analysis.js`.

| Hazard | Derived from | Light | Moderate | Severe |
|---|---|---|---|---|
| Turbulence (CAT) | Vertical wind shear between the levels above and below (kt per 1000 ft); native EDR if configured | ≥ 4 | ≥ 6 | ≥ 9 |
| Turbulence, native EDR | `MM_TURB_PARAM` (m^(2/3)/s) | ≥ 0.1 | ≥ 0.3 | ≥ 0.5 |
| Icing | `icing_potential` (0 to 1; if values exceed 1.5 they are treated as percent) | ≥ 0.25 | ≥ 0.5 | ≥ 0.75 |
| Convective | Worse of CAPE (J/kg) and thunderstorm probability (%), applied from FL100 up to 2,000 ft above the tropopause | CAPE ≥ 500 / ≥ 25 % | ≥ 1500 / ≥ 50 % | ≥ 2500 / ≥ 75 % |

Other derived values:

- **Head/tailwind** = `wind_speed × cos(wind_dir − track)`; positive is headwind.
- **ISA deviation** = temperature minus standard temperature at that altitude.
- **Humidity over ice** converts relative humidity (over water) using the Magnus formula.
- **Contrail potential** is 0 above -40 °C; below it, a 0 to 1 ramp as humidity over ice goes from 80 % to
  120 %. It is a simple indicator, not a full Schmidt-Appleman evaluation.
- **Flight-time change** = sum over segments of `distance / (TAS − headwind)` for each level vs the current
  one. For tracked flights, TAS is estimated as ground speed plus the current headwind component.
- **Alerts** are runs of consecutive waypoints with severity ≥ 2 at the aircraft's interpolated altitude.
  For each alert ahead, the suggested level is the compared level with the lowest worst severity over that
  stretch (ties broken by flight time).

## Flight tracking sources

Free public services, no accounts or keys. All are community or research feeds: **check each service's
terms before commercial use**, and treat their data as best-effort.

| Need | Source | Notes |
|---|---|---|
| Origin and destination | **adsbdb.com** and **hexdb.io** | Both are queried. They can disagree (see below). Airports for hexdb come from its airport lookup. |
| Live position | **adsb.lol**, then **OpenSky** | adsb.lol sees only aircraft near volunteer ground receivers, so oceanic flights drop out; OpenSky is the fallback. |
| Track flown so far | **OpenSky** `tracks/all` | Anonymous access, rate-limited. |
| Last resort | Dead reckoning | If a flight seen earlier has no current position (up to 150 min), it is projected from its last two track points and flagged as estimated. |

How the trajectory is built for a tracked flight:

1. Resolve the callsign (IATA to ICAO for common airlines) and the route.
2. Find the aircraft; require it to be above 3,000 ft.
3. Take the OpenSky track and **thin it** while keeping level changes (step climbs and descents) and a point
   every ~140 nm, capped at 36 points.
4. Add the current position, then waypoints along a great circle to the destination, about every 150 nm,
   held at the current level (or 370 if still climbing) with a simple descent over the last ~110 nm.
5. Time the route ahead at the current ground speed, with the last ~110 nm at ~300 kt for the terminal area.

When the two route services disagree the console picks **hexdb**, flags the dispute and shows both answers.
This default rests on a single case (DL90 on 2026-10-04: adsbdb said Düsseldorf, hexdb said Zurich, the
airline's tracking page said Zurich). Always check against the actual flight plan.

FlightAware pages are not used: they block automated access and their terms restrict scraping. A licensed
FlightAware AeroAPI integration or a track-log upload would be the supported alternative (see
[Roadmap](#roadmap)).

## HTTP API

The server exposes a small JSON API used by the UI (also handy for scripting). Local only by default.

| Endpoint | Body | Returns |
|---|---|---|
| `GET /api/config` | none | `{ mode, airports[], presets[] }` |
| `POST /api/analyze` | `{ origin, dest, etd, cruiseFl, tasKt, id?, fresh? }`: ICAO codes, ETD as ISO-8601 UTC, FL 250 to 450, speed 380 to 560 kt | Full analysis of a planned flight |
| `POST /api/track` | `{ query, cruiseFl?, fresh? }`: `query` is `"DL90"` or `"DL90 ZRH"` | Full analysis of a real flight; errors include a message and, for a flight with no position, `notLive: { origin, dest }` |

Both analysis responses contain: `origin`, `dest`, `etdMs`, `cruiseFl`, `tasKt`, `totalNm`,
`levels[]`, `grid` (per-field arrays indexed `[level][waypoint]`), `path[]` (values at the aircraft's altitude
per waypoint), `col[]` (tropopause, CAPE, thunderstorm probability), `flTable[]`, `alerts[]`, `summary`,
`startIdx` (waypoints before this index are already flown), `thresholds`, `meta` (mode, model, unavailable
parameters, fetch time) and, for tracked flights, `live` (callsign, hex, registration, type, position
source, route source and alternatives, ground speed, distances).

Errors return `{ "error": "message" }` with an HTTP status (404 not found / no position, 502 upstream failure).

Example:

```bash
curl -s -X POST localhost:4173/api/track -d '{"query":"DL90"}' | jq '.summary, .alerts[0]'
```

## Project structure

```
server.js              HTTP server, .env loader, /api routes, caching
lib/
  route.js             Great-circle route, altitude profile, flight-level grid (FL050-450)
  tracker.js           Real-flight lookup: route services, position feeds, track thinning, projection
  meteomatics.js       trajectory-4d client (one request, parameter fallback) + demo data hook
  analysis.js          Derived hazards, severity, alerts, flight-level comparison, summary
  demo.js              Deterministic simulated atmosphere (NOT weather data)
  geo.js               Distance, bearing, great-circle interpolation, destination point
  airports.js          20 airports and the six demo flights
public/
  index.html           Page shell
  styles.css           Dark operations-console styling
  app.js               Map (Leaflet), canvas cross-section, panels, interaction
.env.example           Template for credentials and options
```

No build step and no dependencies. Roughly 1,500 lines.

## Limitations and accuracy

- **Not the filed plan.** Planned routes are great circles, not airways or oceanic tracks. Tracked flights
  project in a straight line to the destination; step climbs, re-routes and arrival procedures ahead are not
  modelled. Time and position far down the route are the least certain, and so is the forecast time used
  there.
- **ETA.** Projected from current ground speed plus a terminal slowdown. In one check (DL90) it landed about
  20 minutes earlier than the airline tracking site's estimate once taxi time was allowed for. It also
  ignores traffic, holding and speed changes.
- **Turbulence is derived** from vertical shear unless a native parameter is configured. Shear is a good
  clear-air turbulence indicator but misses convective, mountain-wave and wake turbulence. Verify against
  pilot reports and SIGMETs.
- **Convective severity is column-level** (CAPE and thunderstorm probability at that location), not cloud
  tops or radar.
- **Thresholds are defaults**, not certified criteria; icing potential is assumed to run 0 to 1.
- **Flight levels** are treated as feet above mean sea level (pressure altitude is not applied). The
  difference is small at cruise but not zero.
- **Tracking coverage.** Free feeds have gaps over oceans and remote areas, and sometimes rate-limit.
  Community route data can be wrong or stale.
- **Verified against one flight:** for DL90 (2026-10-04) the OpenSky track matched a FlightAware track log
  to within 1 nm at 19 sampled points, with matching departure time and level changes. That is one flight,
  not a validation of the weather values.
- **Demo mode** uses an invented atmosphere. Do not draw conclusions from it.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| "SIMULATED DATA" badge | Credentials missing or `.env` not loaded. Check `.env`, restart the server, confirm the startup line says `LIVE Meteomatics`. |
| `Meteomatics HTTP 401/403` | Wrong credentials or no access to `trajectory-4d` on your plan. |
| `Parameter ... not available` in the footer | Your account or model lacks it. The app continues without that parameter. |
| "has no position in the free feeds right now" | The flight may not have departed, may have landed, or may be over an ocean beyond receiver coverage. Retry later, or use **Plan a flight**. |
| Wrong destination | Route services disagree or are stale. Use the **Use XXXX** buttons or type `DL90 ZRH`. |
| `Unknown airport code` | The override must be a valid ICAO (`LSZH`) or IATA (`ZRH`) code. |
| Tracked flight shows no flown path | OpenSky's track endpoint was unavailable or rate-limited; only the current position is used. |
| Map tiles missing | The browser needs access to `server.arcgisonline.com` and `cdnjs.cloudflare.com`. |
| Data looks stale | Responses are cached (5 min planned, 90 s tracked); use **Refresh position** for a tracked flight. |

## Security notes

- The server **proxies requests using your Meteomatics credentials and has no login**. It therefore binds to
  `127.0.0.1` by default. Do not set `HOST=0.0.0.0` on a shared network or the internet without adding
  authentication in front of it.
- Credentials stay on the server; the browser never sees them. `.env` is in `.gitignore`.
- Keep real credentials out of `.env.example`, README files and chat transcripts; rotate them if exposed.
- The flight tracking services receive the callsigns and positions you query, nothing else.

## Roadmap

- Load an uploaded **track log** (CSV/KML) or **flight plan** (waypoints with altitude and time), so real
  routes replace the projection.
- Licensed flight data (e.g. FlightAware AeroAPI) in place of community feeds, if available.
- Native turbulence (EDR) and other aviation parameters once confirmed for the account.
- Calibrate ETA and flown-time weather against actual arrivals.
- Authentication, so the console can be shared on a network.
- A larger airport list (for example OurAirports data) and saved flight lists.
