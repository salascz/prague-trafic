#!/usr/bin/env python3
"""Build data/stops.json, the stop list for the journey editor's search.

Reads stops.txt from the public PID timetable (https://data.pid.cz/PID_GTFS.zip):
    python3 tools/make-stops.py path/to/stops.txt
Output: [[name, lat, lon, kind], ...], one entry per stop name, at the mean position
of its platforms; kind is "t" for stations with train platforms, "" otherwise.
"""
import csv, json, re, sys
from collections import defaultdict

src = sys.argv[1] if len(sys.argv) > 1 else "stops.txt"
by_name = defaultdict(lambda: {"lat": [], "lon": [], "train": False})
with open(src, encoding="utf-8-sig") as f:
    for row in csv.DictReader(f):
        if row["location_type"] not in ("0", ""):
            continue
        s = by_name[row["stop_name"]]
        s["lat"].append(float(row["stop_lat"]))
        s["lon"].append(float(row["stop_lon"]))
        if re.search(r"Z3\d\d", row["stop_id"]):  # PID train platforms are U…Z301 and up
            s["train"] = True

out = [
    [name, round(sum(s["lat"]) / len(s["lat"]), 4), round(sum(s["lon"]) / len(s["lon"]), 4), "t" if s["train"] else ""]
    for name, s in sorted(by_name.items())
]
with open("data/stops.json", "w", encoding="utf-8") as f:
    json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
print(f"{len(out)} stops, {sum(1 for o in out if o[3])} with trains")
