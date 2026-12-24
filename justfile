# Shortcuts; every recipe is a plain command you can also run by hand.

port := "8000"

# List the recipes
default:
    @just --list --unsorted

# Run the app at http://localhost:8000/?demo (Ctrl+C stops it)
serve:
    @echo "Open http://localhost:{{port}}/?demo"
    python3 -m http.server {{port}} --bind 127.0.0.1

# Unit tests (no network)
test:
    npm test

# Redraw docs/screenshots from demo data (needs Google Chrome)
screenshots:
    node tools/screenshots.mjs

# Redraw the app icons
icons:
    python3 tools/make-icons.py

# Rebuild data/stops.json from the current PID timetable (large download)
stops:
    #!/usr/bin/env bash
    set -euo pipefail
    tmp=$(mktemp -d)
    trap 'rm -rf "$tmp"' EXIT
    curl -fL --progress-bar -o "$tmp/gtfs.zip" https://data.pid.cz/PID_GTFS.zip
    unzip -q "$tmp/gtfs.zip" stops.txt -d "$tmp"
    python3 tools/make-stops.py "$tmp/stops.txt"

# LIVE API, uses your Golemio key: print itineraries for the example journeys (add --save for a test fixture)
[confirm("Send about 10 requests to the live Golemio API with your key? (y/N)")]
live-check *args:
    node tools/record-boards.mjs {{args}}
