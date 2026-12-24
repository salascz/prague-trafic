# Odjezdy: live Prague departures for your journeys

A small web app (PWA) for the iPhone home screen. Open it, and it shows when you have to leave to catch the next connection on your journey, using live PID data and walking time from where you are.

Example: getting off the train at Praha-Smíchov, it shows "Leave in 2:40 · walk 2 min to Smíchovské nádraží A · tram 12 at 8:09 (+1) → Anděl 8:13", plus a map.

| Connection | Map and vehicle | Journeys |
|---|---|---|
| ![Countdown and timeline of the next connection](docs/screenshots/connection.png) | ![Live vehicles on the map with the vehicle panel](docs/screenshots/map.png) | ![Journey editor in Settings](docs/screenshots/journeys.png) |

The screenshots show the built-in demo data and the example journeys.

## How it works

- **Journeys** are lists of ride legs given by PID stop names, for example *Praha-Radotín → Praha-Smíchov* (train), then *Smíchovské nádraží → Anděl* (tram or metro). The app starts with this example pair ("To work" and "Home"); replace it with your own in Settings → Journeys. Your journeys are stored only on your phone.
- **Direction is worked out from the data.** For each leg the app loads departures at the boarding stop and arrivals at the destination ([Golemio PID API](https://api.golemio.cz/pid/docs/openapi/)), and keeps only trips that appear in both. So trains towards Beroun, or trams towards Barrandov, never show up on the way to work, and every ride comes with its arrival time.
- **Legs are chained**: after the train arrives, the app adds the walk to the next platform (from stop positions) and picks the first tram you can still catch.
- **Walking time from your location**: straight-line distance to the boarding platform × 1.3 (streets are not straight), at 4.8 km/h. Both values are adjustable in Settings.
- **Where you are in the journey**: the app starts the journey at the leg whose boarding stop is nearest to you, and picks the journey the same way (near Anděl → *Home*, near Radotín → *To work*). At Smíchov, where both change, location cannot tell the direction: the app keeps the trip in progress (for up to 3 hours, until you arrive), and if it has none, takes the journey whose *usual hours* (Settings → Journeys) include the current time. Tapping a journey always wins. Tap a "Start at" chip to choose a leg by hand; tap it again to go back to automatic.
- **One connection at a time**: the first one you can still catch, as a timeline (walk → ride → transfer → ride). Use *Earlier* / *Next* or the departure chips to see others.
- **Live vehicles**: your train or tram shows "Live · 2.3 km away" on the card (or "running late" when it cannot make its time). Tap it, or any vehicle on the map, for details: model, fleet number, low-floor, air-conditioning, USB, delay, how fresh the position is, next stops with live times, and its route on the map.
- **Going for an earlier one**: *Earlier* also shows up to two connections you would normally just miss ("Only if it's late"), with the live position so you can judge. After a transfer, **Change** lets you pick another tram or train, including one you would have to hurry for ("1 min short"); the rest of the journey re-chains from it.
- **Rides that already left are dropped**: if the vehicle is heading away from your stop within 3 minutes of its departure, the app moves on to the next connection, even if the departure board still lists it. (Further ahead, a vehicle heading away is usually still finishing its previous run; those show as "on its previous run".)
- Data refreshes every 30 s while the app is open, and the countdown ticks every second. Light and dark themes follow the phone's setting.

## Tasks

Open tasks and ideas are in [TODO.md](TODO.md).

## Use it on the iPhone

1. Open the app's GitHub Pages address in **Safari**.
2. Share → **Add to Home Screen**.
3. Open it from the home screen, tap ⚙︎ and paste your Golemio API key (get one free at [api.golemio.cz/api-keys](https://api.golemio.cz/api-keys/)). The key stays in that phone's browser storage; it is not in this repo.
4. Allow location when asked. If you said no: Settings → Privacy & Security → Location Services → Safari Websites → *While Using the App*.

Without a key, the app shows made-up demo data, and so does any address with `?demo` at the end.

### Location in a web app: what works and what doesn't

- Works: your position while the app is open, live walking times, choosing the journey and leg by where you are, and the map.
- Doesn't work: anything in the background, such as a notification when you arrive at the transfer station, a home-screen widget, or a lock-screen countdown. Those need a native iOS app, which is a possible next step. The planner logic in `js/planner.js` would carry over.

## Language

Czech or English: Settings → *Language*. *Automatic* follows the device: English on an English device, Czech on a Czech one, and Czech otherwise. Stop names and line destinations stay as PID writes them; PID's service notices are shown in English when PID provides a translation. Interface text lives in `js/i18n.js`.

## Configure journeys

Settings → *Journeys*. Each journey is a list of legs, one per ride: the stop where you get on, the stop where you get off, and optionally the lines to use. Stop names are picked from a search (diacritics optional; nearby stops first) over the PID stop list in `data/stops.json`. *Add way back* creates the reverse journey. With more journeys than fit, the tabs scroll sideways.

*Edit as text* shows the same journeys as JSON. Each journey has an `id`, a `name` and `legs`. Each leg has:

| field | meaning |
|---|---|
| `from`, `to` | PID stop name, exactly as PID writes it (diacritics included), or a list of names |
| `routes` | optional: only these lines, e.g. `["7"]`; default is any line that goes from `from` to `to` |
| `transferMinutes` | optional: fixed walk before this leg instead of the computed one |
| `walkMinutes` | optional: walk to this leg's stop when location is off or unavailable |

Names that are not PID stops can't be saved.

## Develop

Plain HTML, CSS and JavaScript modules, no build step. Leaflet 1.9.4 is vendored in `vendor/leaflet/`; icons are from [Lucide](https://lucide.dev) (ISC, `vendor/lucide/LICENSE`).

```sh
just                            # list the shortcuts for the commands below
npm test                        # unit tests (Node 20+)
npm run serve                   # http://localhost:8000/?demo
node tools/record-boards.mjs    # live check: print itineraries from the real API now
node tools/record-boards.mjs --save   # also record test/fixtures/live.json for tests
python3 tools/make-icons.py     # redraw the icons
python3 tools/make-stops.py stops.txt   # rebuild data/stops.json from PID_GTFS.zip (`just stops` downloads it)
node tools/screenshots.mjs      # redraw docs/screenshots from demo data (needs Google Chrome)
```

The API returns at most 100 entries per request, so boards are read page by page (`offset`).

Requests are kept low, because each key has a rate limit (not published) and Golemio's terms forbid loading an account needlessly:
- Only the journey on screen is loaded, every 30 s, while the app is visible: one request per stop, plus one per extra page at busy stops (about 4–8 for a two-leg journey), at most 3 at a time. Switching tabs reuses data younger than 30 s.
- Returning to the app, saving Settings or tapping *Live* refreshes only if the data is old (the button: older than 10 s).
- After a 429 answer every request is held for 1 minute (2, 4 … up to 10 on repeats, or longer if the server says so), with a countdown on screen. It resumes on its own, so there's no need to reload.
- A request without an answer in 20 s counts as a lost connection, and the app tries again 30 s later.

The live tools read the key from `GOLEMIO_API_KEY` or `~/.config/prague-trafic/golemio.key`. Never commit a key.

When releasing, bump `VERSION` in `sw.js` so installed apps pick up the new files.

## Data

Departure data © [Golemio / Operátor ICT](https://golemio.cz), PID ([ROPID](https://pid.cz)). Map © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors.
