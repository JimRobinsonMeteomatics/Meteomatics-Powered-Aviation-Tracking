# Flight Conditions Console

Operator UI showing flight-impacting weather along airline trajectories, built on the Meteomatics
`trajectory-4d` endpoint (lat / lon / altitude / time in one POST).

```bash
cp .env.example .env   # add METEOMATICS_USER / METEOMATICS_PASS
node server.js         # http://localhost:4173  (Node 18+, no dependencies)
```

Without credentials it runs on a **simulated** atmosphere (badge + banner make this obvious).

## Tracking a real flight

Type a flight number in the header (`DL90`, `DAL90`, `BA117`). The server (`lib/tracker.js`) uses free,
key-less public services: **adsbdb.com** (origin/destination), **adsb.lol** (live position) and
**OpenSky** (track flown so far). The flown path plus a great-circle projection to the destination
(at current ground speed and level) is sent to Meteomatics `trajectory-4d`, so you see the weather the
aircraft has flown through and what lies ahead. Clicking another level re-projects the route ahead.
Limits: the route ahead is a projection, not the filed plan; route data is community-sourced and can be
wrong or stale (two services disagreed on the DL90 destination while testing); flights not airborne
cannot be tracked (use "Plan a flight"). Check each service's terms before commercial use.

## How it works

- `lib/route.js` builds a great-circle route (12-40 waypoints, ETA per waypoint, climb/cruise/descent profile).
- `lib/meteomatics.js` sends **one** `trajectory-4d` request covering every waypoint x FL050-FL450 (10-FL steps),
  `reference_topo=amsl`, altitudes in feet. Parameters used: `t_*ft:C`, `wind_speed_*ft:kn`, `wind_dir_*ft:d`,
  `relative_humidity_*ft:p`, `icing_potential_*ft:idx`, `tropopause_height:m`, `cape:Jkg`, `prob_tstorm_1h:p`.
  Parameters the account/model lacks are dropped and listed in the footer.
- `lib/analysis.js` derives headwind, ISA deviation, vertical wind shear (CAT index), RH over ice / contrail
  potential, severity classes, alerts, and a flight-level comparison (incl. flight-time delta).
- Turbulence: no native turbulence parameter resolved on the `mix` model for this account, so CAT is derived
  from shear. If your contract has one, set `MM_TURB_PARAM` (e.g. `turbulence_edr_*ft:edr`) and it is merged in.
- Thresholds live in `THRESHOLDS` in `lib/analysis.js`; tune them to your operating procedures.

Decision support only; not a substitute for SIGMET/SIGWX or dispatch procedures.
