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
| `<day>/hours/HH.json` | Flights in the air during UTC hour HH, with their positions from 15 minutes before to 15 minutes after |
| `<day>/tracks/BBB.json` | The full track of each flight, grouped by callsign into 128 files |
| `latest.json` | The days currently published |

Each flight keeps only its callsign, aircraft type, positions, altitude and times,
plus the departure and arrival airports where it took off and landed.
Aircraft hex codes and registrations are not included.

Flights that were already in the air at 00:00 UTC are joined with the previous day's track,
so they keep their real departure airport. Two days are published at a time
(the page shows the same time yesterday, or two days ago early in the UTC morning before the new day is out).

Receivers are on land, so flights over the oceans go quiet. Where a flight's departure or arrival airport is known
and it went quiet at cruise altitude, its position is **estimated** along the great circle toward (or from) that airport
at its last measured speed, stopping 150 km short of the airport (`estimate.mjs`). Estimated points carry a fifth value `1`
(`[seconds, lat×1000, lon×1000, altitude/100, 1]`); the page labels them as estimated and does not draw them as part of the recorded track.

The job is `.github/workflows/daily.yml` (04:40 UTC). It does not commit data to this repository;
the files are deployed straight to GitHub Pages.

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
