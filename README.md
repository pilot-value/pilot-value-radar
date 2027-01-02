# pilot-value-radar

Daily flight data for **PAY RADAR** on [pilot-value.com](https://pilot-value.com/pay-radar.html): yesterday's sky, replayed.

## What is here

Every day a GitHub Actions job takes the previous day's flight traces published by
[adsb.lol](https://www.adsb.lol/) ([globe_history](https://github.com/adsblol)),
keeps the flights whose ICAO airline designator is on PILOT VALUE's airline list,
and writes small JSON files that the page reads:

| Path | Contents |
|---|---|
| `<day>/index.json` | Day, number of flights, source and licence |
| `<day>/hours/HH.json` | Flights in the air during UTC hour HH, with their positions from 3 minutes before to 3 minutes after, and the names of the `fine` tiles that exist for that hour |
| `<day>/tracks/BBB.json` | The full track of each flight, grouped by callsign into 128 files |
| `<day>/fine/HH/ROW_COL.json` | Closely spaced positions below 10,000 ft, in 5° tiles (`ROW` = floor((lat+90)/5), `COL` = floor((lon+180)/5)). One flight is `[id, [first point, then differences…]]`, six numbers a point: seconds, lat×1e5, lon×1e5, altitude/25, ground speed (kt), track (°); −1 = unknown |
| `<day>/stands/IATA.json` | Aircraft that were parked at that airport: `[airline, type, lat×1e5, lon×1e5, heading (−1 = unknown), from, until, arrived as, left as, registration]`, times in seconds from 00:00 UTC (0 = parked since the day before, 86400 = did not leave that day). Latitude and longitude are 0 when the aircraft was at the airport but its ground position was not heard |
| `<day>/clouds/HH.webp` | The world's clouds at HH:00 UTC, a Web Mercator square: red = amount, green = cloud-top height (0–16 km). Made by `clouds.py` from NOAA [GMGSI](https://registry.opendata.aws/noaa-gmgsi/) infrared composites (public domain, about 8 km) |
| `paths.json` | The routes that flights between two airports actually flew, from the days currently published: `p` is `{ "SINLHR": [[lat×10, lon×10, lat×10, lon×10, …], …] }`, up to four per pair, airports at least 700 km apart, received positions only. Made by `paths.mjs`. The page uses them to move a live flight that has left receiver coverage |
| `wind.bin` | Upper-air wind forecast for the next 48 hours, 6-hourly, at 300/250/200 hPa on a 2° grid: 4-byte header length (big-endian), a JSON header, then `Int8` m/s (time → level → u, v; 90°N→90°S, 0°E→358°E) and a land mask (1 byte per cell). From NOAA/NWS GFS (public domain). Made by `wind.mjs`. The page uses it to work out the speed and track of a live flight over the ocean, out of receiver coverage |
| `latest.json` | The days currently published |

Each flight keeps only its callsign, aircraft type, positions, altitude and times,
plus the departure and arrival airports where it took off and landed.
The `tracks` and `stands` files also carry the aircraft registration. Aircraft hex codes are not included.

A trace is cut into flights where the aircraft lands and takes off again, and where its callsign changes.
When an aircraft turns around at an airport that receivers cannot hear, its trace goes quiet on the way down and comes back
on the way up, and the next callsign is only heard a few positions later. Those two flights are cut at the gap, not at the position
where the new callsign was first heard: the outbound track ends before the gap and the return track starts after it.
A gap counts only if the aircraft could have landed in it (it is at least 20 minutes longer than the time needed to fly
between its two ends at cruise speed); a callsign that really changes in the air still cuts the flight where it changed.

Flights that were still in the air at the end of the previous day (heard after 23:30 UTC, no recorded landing) are joined with
the same callsign heard before 00:30 UTC, within one hour and 300 km, so they keep their real departure airport and the earlier
part of their track (positions before 00:00 UTC have negative times). An arrival airport taken from the flight number's route
(see below) does not count as a landing. Only recorded positions are carried over; estimated ones (see below) are worked out again for the new day.

Tracks are thinned (`thin.mjs`) so that the position **played back** between two kept points stays close to every recorded point,
in place, time and altitude. The `fine` tiles stay within about 15 m; the `hours` and `tracks` files within a few hundred metres.
`measure.mjs` counts the difference on a real day (`convert.mjs --measure out.json`).

Two days are published at a time
(the page shows the same time yesterday, or two days ago early in the UTC morning before the new day is out).

Receivers are on land, so flights over the oceans go quiet. Where a flight's departure or arrival airport is known
and it went quiet at cruise altitude, its position is **estimated** along the great circle toward (or from) that airport
at its last measured speed, stopping 150 km short of the airport (`estimate.mjs`). Estimated points carry a fifth value `1`
(`[seconds, lat×1000, lon×1000, altitude/100, 1]`); the page labels them as estimated and does not draw them as part of the recorded track.

The job is `.github/workflows/daily.yml`. It looks every 30 minutes and builds a day once, as soon as adsb.lol has finished
publishing it (about 03:30 UTC). It does not commit data to this repository;
the files are deployed straight to GitHub Pages.

## Checks

- `node test-convert.mjs` runs `convert.mjs` on a small made-up set of traces (no network, no real flights) and checks
  how flights are cut and how they are joined across midnight.
- `node test-paths.mjs` checks how `paths.mjs` picks and thins the routes.
- `node count-splits.mjs` reads one or two of the published `hours` files and counts flights that are cut in mid-air
  and flights joined across midnight, to compare a day before and after it is rebuilt.

## Source and licence

Flight data: **adsb.lol**, made available under the
[Open Database License (ODbL) 1.0](https://opendatacommons.org/licenses/odbl/1-0/).
The files in this repository are a derived database and are published under the same licence (see `LICENSE`).

Airport positions: [mwgg/Airports](https://github.com/mwgg/Airports) (MIT).

Where receivers did not hear a flight take off or land, the airport is taken from the flight number's route in
[VRS standing data](https://github.com/vradarserver/standing-data) (CC0), but only when the recorded track
runs along the great circle between the two airports in that direction. Those airports carry a flag (`e`: 1 = departure, 2 = arrival)
and the page says they come from the route, not from the record.
When a recorded airport is within 20 km of the route's airport (for example a closed airport in the same city), the route's airport is used.
