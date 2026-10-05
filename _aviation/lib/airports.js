'use strict';

const AIRPORTS = [
  ['KATL', 'Atlanta', 33.6367, -84.4281],
  ['KSAV', 'Savannah', 32.1276, -81.2021],
  ['KJFK', 'New York JFK', 40.6398, -73.7789],
  ['KORD', "Chicago O'Hare", 41.9786, -87.9048],
  ['KDFW', 'Dallas/Fort Worth', 32.8998, -97.0403],
  ['KDEN', 'Denver', 39.8561, -104.6737],
  ['KLAX', 'Los Angeles', 33.9425, -118.4081],
  ['KSEA', 'Seattle', 47.4502, -122.3088],
  ['KMIA', 'Miami', 25.7959, -80.287],
  ['PHNL', 'Honolulu', 21.3187, -157.9224],
  ['EGLL', 'London Heathrow', 51.47, -0.4543],
  ['LFPG', 'Paris CDG', 49.0097, 2.5479],
  ['EDDF', 'Frankfurt', 50.0379, 8.5622],
  ['EHAM', 'Amsterdam', 52.3105, 4.7683],
  ['LSZH', 'Zurich', 47.4647, 8.5492],
  ['OMDB', 'Dubai', 25.2532, 55.3657],
  ['WSSS', 'Singapore', 1.3644, 103.9915],
  ['RJTT', 'Tokyo Haneda', 35.5494, 139.7798],
  ['YSSY', 'Sydney', -33.9399, 151.1753],
  ['SBGR', 'Sao Paulo', -23.4356, -46.4731],
].map(([icao, name, lat, lon]) => ({ icao, name, lat, lon }));

const byIcao = Object.fromEntries(AIRPORTS.map((a) => [a.icao, a]));

// Demo fleet. Flight numbers are placeholders, not real schedules.
const PRESETS = [
  { id: 'OPS101', origin: 'KATL', dest: 'EGLL', cruiseFl: 380, etdOffsetH: 1 },
  { id: 'OPS214', origin: 'KJFK', dest: 'LFPG', cruiseFl: 370, etdOffsetH: 2 },
  { id: 'OPS330', origin: 'KORD', dest: 'EDDF', cruiseFl: 390, etdOffsetH: 3 },
  { id: 'OPS402', origin: 'KLAX', dest: 'PHNL', cruiseFl: 370, etdOffsetH: 1 },
  { id: 'OPS518', origin: 'KATL', dest: 'KLAX', cruiseFl: 360, etdOffsetH: 2 },
  { id: 'OPS607', origin: 'KMIA', dest: 'SBGR', cruiseFl: 380, etdOffsetH: 4 },
];

module.exports = { AIRPORTS, byIcao, PRESETS };
